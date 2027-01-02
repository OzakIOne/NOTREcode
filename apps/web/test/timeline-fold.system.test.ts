import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect, FileSystem, Path } from 'effect'
import { fill, openSession, platform, press, seeAttached, seeText, type Viewport } from '@notrecode/web-testing'

/**
 * An expanded turn folds back in one press, in the real app at 1280 and 390 px (VS Code's sticky scroll): a scripted turn
 * works through six steps, each a thought, a line of text and one shell command, then answers. Once its fold is opened,
 * the work is one group whose header sticks to the top of the thread while the steps scroll under it, a Collapse row
 * follows the last step, and pressing it folds the turn back with the answer still in view.
 *
 * Screenshots under `apps/web/artifacts/timeline-fold/` with `NOTRECODE_SCREENSHOTS=1`.
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

const steps = ['the parser', 'the lexer', 'the printer', 'the formatter', 'the linter', 'the bundler']
const answer = 'All six packages build and their tests pass.'

/** Each viewport's own turn, routed by what it says: six steps of work, then the answer. */
const script = JSON.stringify(
  viewports.flatMap(viewport => [
    ...steps.map((step, index) => ({
      match: `Check every package on ${viewport.name}`,
      reasoning: [`Next, ${step}: build it and read what it prints.`],
      text: [`Building ${step}.`],
      toolCalls: [{ id: `${viewport.name}-${index}`, name: 'shell_run', params: { command: `echo built ${step}` } }],
    })),
    { match: `Check every package on ${viewport.name}`, text: [answer] },
  ]),
)

/** Where a selector's first match sits against the thread's scroller: how far below its top edge, in pixels. */
const offsetInThread = (page: Page, selector: string) =>
  Effect.promise(() =>
    page
      .locator(selector)
      .first()
      .evaluate(element => {
        const scroller = element.closest('[id^="thread-scroll"]')
        return element.getBoundingClientRect().top - (scroller?.getBoundingClientRect().top ?? 0)
      }),
  )

describe('web: an expanded turn folds back in one press', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'the open turn keeps its header on top while its work scrolls, and Collapse after the work folds it',
      () =>
        Effect.gen(function* () {
          const path = yield* Path.Path
          const project = path.resolve(import.meta.dirname, '..')
          const fs = yield* FileSystem.FileSystem
          yield* fs.makeDirectory(path.join(project, 'artifacts', 'timeline-fold'), { recursive: true })
          const { open, paths, pageErrors, invoke } = yield* openSession(script, { devArgs: ['--project', project] })
          // The dev agent may run commands, unasked: the turn is about how its work folds, not about approving it.
          yield* invoke('config.set', { key: 'agent-loop.agents', value: [{ id: 'default', tools: ['shell.run'] }] })
          yield* invoke('config.set', { key: 'approvals.mode', value: 'full-access' })
          for (const viewport of viewports) {
            const page = yield* open(viewport)
            const shoot = (when: string) => paths.shoot(page, `timeline-fold/${viewport.name}-${when}.png`)

            yield* fill(page, '#message-draft', `Check every package on ${viewport.name}`)
            yield* press(page, '#message-draft', 'Enter')
            yield* seeText(page, '#messages', answer)
            yield* seeAttached(page, '#run-state[data-state="completed"]')
            yield* Effect.promise(() => page.locator('[data-part="fold"][aria-expanded="false"]').first().click())
            yield* seeAttached(page, '[data-part="fold-group"] [data-part="fold"][aria-expanded="true"]')

            // Scrolled into the middle of the work: the header is held at the top of the thread, the steps pass under it.
            yield* Effect.promise(() =>
              page
                .locator('[data-part="fold-group"]')
                .getByText('Building the formatter.')
                .evaluate(element => element.scrollIntoView({ block: 'center' })),
            )
            // The sticky bar is the turn's header row (`fold-head`): the fold's own header and the thread's Collapse all
            // beside it. The button inside it is as wide as its words, so the bar that covers the rows is the row.
            const header = '[data-part="fold-group"] [data-part="fold-head"]'
            assert.isAtMost(Math.abs(yield* offsetInThread(page, header)), 1, 'the open turn header sticks to the top of the thread')
            // The rows pass under it, never through or beside it: an opaque bar as wide as the turn's work.
            const bar = yield* Effect.promise(() =>
              page
                .locator(header)
                .first()
                .evaluate(element => ({
                  background: getComputedStyle(element).backgroundColor,
                  width: element.getBoundingClientRect().width,
                  group: element.parentElement?.getBoundingClientRect().width ?? 0,
                })),
            )
            assert.notStrictEqual(bar.background, 'rgba(0, 0, 0, 0)', 'the sticky header is opaque')
            assert.isAtLeast(bar.width, bar.group, 'the sticky header spans the turn')
            yield* shoot('01-sticky-header')

            // The end of the work: Collapse follows the last step, and the answer stays outside the group.
            const collapse = '[data-part="fold-collapse"]'
            yield* Effect.promise(() => page.locator(collapse).scrollIntoViewIfNeeded())
            yield* shoot('02-collapse-row')
            if (viewport.touch === true) {
              const height = yield* Effect.promise(() => page.locator(collapse).evaluate(element => element.getBoundingClientRect().height))
              assert.isAtLeast(height, 44, 'Collapse keeps a 44 px target on a phone')
            }

            // One press folds the turn back where the reading ended.
            yield* Effect.promise(() => page.locator(collapse).click())
            yield* seeAttached(page, '[data-part="fold"][aria-expanded="false"]')
            assert.strictEqual(yield* Effect.promise(() => page.locator('[data-part="fold-group"]').count()), 0, 'the work is folded away')
            assert.isTrue(yield* Effect.promise(() => page.getByText(answer).first().isVisible()), 'the answer stays in view')
            yield* shoot('03-folded')

            // The open turn hangs from one quiet line (GitHub's review-thread line, VS Code's indent guide): it runs from
            // the header to the work's end so the rows read as one group, it thickens under the pointer, it takes no tab
            // stop (the header keeps the one control), and pressing it folds the turn back like Collapse does.
            yield* Effect.promise(() => page.locator('[data-part="fold"][aria-expanded="false"]').first().click())
            yield* seeAttached(page, '[data-part="fold-group"]')
            const guide = page.locator('[data-part="fold-guide"]')
            const line = yield* Effect.promise(() =>
              guide.evaluate(element => ({
                tabindex: element.getAttribute('tabindex'),
                hidden: element.getAttribute('aria-hidden'),
                width: element.getBoundingClientRect().width,
                height: element.getBoundingClientRect().height,
                group: element.parentElement?.getBoundingClientRect().height ?? 0,
                drawn: getComputedStyle(element, '::before').width,
              })),
            )
            assert.strictEqual(line.tabindex, '-1', 'the line takes no tab stop: the header keeps the one control')
            assert.strictEqual(line.hidden, 'true', 'a reader hears the header, not the line')
            assert.strictEqual(line.drawn, '1px', 'the drawn line stays 1 px wide')
            assert.isAtLeast(line.height, line.group / 2, 'the line runs most of the group it marks')
            // Owner 2026-12-11: the line ran through the first letter of the agent's words between the calls. Those words
            // start right of it, where the rows' labels do.
            const clearance = yield* Effect.promise(() =>
              page.locator('[data-part="fold-group"]').evaluate(group => {
                const rule = group.querySelector('[data-part="fold-guide"]')?.getBoundingClientRect()
                const words = group.querySelector('[data-turn="agent"]')
                const range = document.createRange()
                if (words !== null) range.selectNodeContents(words)
                const first = range.getClientRects()[0]
                return { rule: rule === undefined ? 0 : rule.left + rule.width / 2, words: first?.left ?? 0 }
              }),
            )
            assert.isAbove(clearance.words, clearance.rule + 4, "the agent's words start clear of the line")
            if (viewport.touch === true) assert.isAtLeast(line.width, 44, 'the line keeps a 44 px hit area on a phone')
            else assert.isAtLeast(line.width, 9, 'the line has a pointer-sized band')
            yield* Effect.promise(() => guide.hover())
            const thick = yield* Effect.promise(() => guide.evaluate(element => getComputedStyle(element, '::before').width))
            // A pointer widens the drawn line without moving it; a finger must not, because a tap fires `:hover` and the
            // wider line would stay (plans/17 WB6), which is why the rule sits under `@media (hover: hover)`.
            if (viewport.touch === true) assert.strictEqual(thick, '1px', `a tap leaves the line 1 px on the phone (${viewport.name})`)
            else assert.strictEqual(thick, '2px', `hover thickens the line without moving it (${viewport.name})`)
            yield* shoot('04-guide')
            yield* Effect.promise(() => guide.click())
            yield* seeAttached(page, '[data-part="fold"][aria-expanded="false"]')
            assert.strictEqual(yield* Effect.promise(() => page.locator('[data-part="fold-group"]').count()), 0, 'pressing the line folds the group')
            yield* shoot('05-folded-from-line')
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Boots the dev server and Chromium, then per viewport one turn of six shell calls.
      240_000,
    )
  })
})
