import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { pageCaller } from './paired-page.ts'
import { fill, maoCli, openSession, platform, press, seeAttached, seeText, seeVisible, type Viewport } from './dev-session.ts'

/**
 * DSH's process groups and subagent notices in the real app (owner round 11, r11-img3 and r11-img4), at 1280 and 390 px.
 * A scripted turn runs three real shell commands side by side: once the turn ended and its fold is opened, the three
 * calls read as one "Ran 3 commands" row; open, one line per command; a line opens that call's whole row in its place,
 * scrolled into view and washed. Then the thread delegates one task (`agent.delegate`) to a scripted child: its report
 * reaches the thread as "Subagent run completed <time>", which opens to the child's closing message and Open thread.
 *
 * Screenshots under `apps/web/artifacts/timeline-groups/` with `NOTRECODE_SCREENSHOTS=1`.
 */

// The phone first: the desktop's Open thread leaves the child's thread in the layout the next page starts from.
const viewports: ReadonlyArray<Viewport> = [
  { name: 'phone', width: 390, height: 844, touch: true },
  { name: 'desktop', width: 1280, height: 900 },
]

const commands = ['echo parser', 'echo lexer', 'echo printer']
const closing = 'The parser is done.\n\n## SHOWCASE\n1. Parser handles nested groups\n2. Tests: 12 passed'

/** Each viewport's own conversation, routed by what it says: the coordinator's turn, its child, and its wake-up. */
const script = JSON.stringify(
  viewports.flatMap(viewport => [
    {
      match: `Run the checks on ${viewport.name}`,
      toolCalls: commands.map((command, index) => ({ id: `${viewport.name}-${index}`, name: 'shell_run', params: { command } })),
    },
    { match: `Run the checks on ${viewport.name}`, text: ['All three ran.'] },
    { match: `Task: summarize the parser on ${viewport.name}`, text: [closing] },
    { match: 'Subagent result', text: ['Noted the report.'] },
  ]),
)

const Delegated = Schema.Struct({ children: Schema.Array(Schema.Struct({ threadId: Schema.String, runId: Schema.String })) })

/**
 * A phone keeps a 44 px touch target: the control's box, or its hit area past it (a 24 px process line reaches 44 px
 * through `::after`, owner round 52, DSH's TurnProcessNodeView).
 */
const seeTouchTarget = (page: Page, selector: string) =>
  Effect.gen(function* () {
    const hit = yield* Effect.promise(() =>
      page
        .locator(selector)
        .first()
        .evaluate(element => {
          const after = getComputedStyle(element, '::after')
          const reach = after.content === 'none' || after.content === 'normal' ? 0 : -(Number.parseFloat(after.top) + Number.parseFloat(after.bottom))
          return element.getBoundingClientRect().height + reach
        }),
    )
    assert.isAtLeast(hit, 44, `${selector} keeps a 44 px target on a phone (hit area ${hit})`)
  })

const clickOn = (page: Page, selector: string) => Effect.promise(() => page.locator(selector).first().click())

describe('web: groups of tool calls and subagent notices in the timeline', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'three shell calls read "Ran 3 commands", a line reveals its call, and a subagent report reads "Subagent run completed"',
      () =>
        Effect.gen(function* () {
          const path = yield* Path.Path
          const project = path.resolve(import.meta.dirname, '..')
          const fs = yield* FileSystem.FileSystem
          yield* fs.makeDirectory(path.join(project, 'artifacts', 'timeline-groups'), { recursive: true })
          const { open, paths, pageErrors, home } = yield* openSession(script, { devArgs: ['--project', project, '--core-tools'] })
          // The dev agent may run commands, unasked: the turn is about how its calls read, not about approving them.
          for (const args of [
            ['config', 'set', 'agent-loop.agents', JSON.stringify([{ id: 'default', tools: ['shell.run'] }])],
            ['config', 'set', 'approvals.mode', 'full-access'],
          ])
            yield* maoCli(home, args)
          for (const viewport of viewports) {
            const page = yield* open(viewport)
            const shoot = (when: string) => paths.shoot(page, `timeline-groups/${viewport.name}-${when}.png`)

            yield* fill(page, '#message-draft', `Run the checks on ${viewport.name}`)
            yield* press(page, '#message-draft', 'Enter')
            yield* seeText(page, '#messages', 'All three ran.')
            yield* seeAttached(page, '#run-state[data-state="completed"]')
            yield* clickOn(page, '[data-part="fold"][aria-expanded="false"]')

            // Three settled commands side by side: one quiet row, closed.
            const head = '[data-part="calls-head"]'
            yield* seeText(page, head, 'Ran 3 commands')
            assert.strictEqual(yield* Effect.promise(() => page.locator(head).getAttribute('aria-expanded')), 'false')
            assert.strictEqual(yield* Effect.promise(() => page.locator('[data-part="tool"]').count()), 0, 'no row of its own while the group is closed')
            yield* shoot('01-group')

            // Open, one line per command, in the order they ran.
            yield* clickOn(page, head)
            const lines = page.locator('[data-part="call-line"]')
            yield* Effect.promise(() => lines.nth(2).waitFor())
            assert.deepStrictEqual(yield* Effect.promise(() => page.locator('[data-part="call-text"]').allInnerTexts()), commands)
            if (viewport.touch === true) {
              yield* seeTouchTarget(page, head)
              yield* seeTouchTarget(page, '[data-part="call-line"]')
            }
            yield* shoot('02-lines')

            // The turn's line (GitHub's review-thread line) runs down past the calls it holds, so the lines read as one
            // group; the calls head keeps its own fold control and tab stop.
            const line = yield* Effect.promise(() =>
              page.locator('[data-part="fold-guide"]').evaluate(element => ({
                height: element.getBoundingClientRect().height,
                rows: element.parentElement?.querySelector('[data-part="calls-body"]')?.getBoundingClientRect().height ?? 0,
              })),
            )
            assert.isAtLeast(line.height, line.rows, 'the line runs past the calls it marks')
            yield* shoot('02b-calls-guide')

            // A line opens that call's whole row where it was, scrolled into view: its body shows what the command printed.
            yield* clickOn(page, `[data-call-line="${viewport.name}-1"]`)
            const row = `[data-call="${viewport.name}-1"]`
            yield* seeVisible(page, `${row} [data-part="tool-body"]`, 30_000)
            yield* seeText(page, row, 'lexer')
            assert.strictEqual(yield* Effect.promise(() => lines.count()), 2, 'the revealed call is its row now, the others stay lines')
            assert.isTrue(yield* Effect.promise(() => page.locator(row).isVisible()), 'the revealed row is in view')
            yield* shoot('03-revealed')

            // One task delegated from this thread: the scripted child answers, and its report wakes the thread.
            const threadId = yield* Effect.promise(() => page.locator('[data-thread-panel]').first().getAttribute('data-thread-panel'))
            assert.isString(threadId)
            const request = yield* pageCaller(page)
            const delegated = Schema.decodeUnknownSync(Delegated)(
              (yield* request('agent.delegate', {
                threadId: threadId ?? '',
                tasks: [{ task: `Task: summarize the parser on ${viewport.name}`, title: 'Summarize the parser' }],
              })).body,
            )
            const child = delegated.children[0]
            assert.isDefined(child)
            const notice = '[data-part="subagent-result"]'
            yield* seeVisible(page, notice, 90_000)
            yield* seeText(page, notice, 'Subagent run completed')
            yield* seeText(page, '#messages', 'Noted the report.')
            const transcript = yield* Effect.promise(() => page.locator('#messages').innerText())
            assert.notInclude(transcript, 'Subagent result (1 reported)', 'the notice stands for the report, whose text is left out')
            if (viewport.touch === true) yield* seeTouchTarget(page, notice)
            yield* shoot('04-subagent')

            // Open, the child's closing message as it wrote it, and Open thread shows the child's own thread.
            yield* clickOn(page, notice)
            yield* seeText(page, '[data-part="subagent-result-text"]', 'Parser handles nested groups')
            yield* shoot('05-subagent-open')
            if (viewport.touch !== true) {
              yield* clickOn(page, '[data-part="subagent-result-open"]')
              yield* seeVisible(page, `[data-thread-panel="${child?.threadId ?? ''}"]`, 60_000)
            }
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Boots the dev server and Chromium, then per viewport one turn of three shell calls and one delegated child.
      240_000,
    )
  })
})
