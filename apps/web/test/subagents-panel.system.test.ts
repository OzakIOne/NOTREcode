import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect, Schema } from 'effect'
import { pairedTools } from './paired-page.ts'
import { openSession, platform, seeVisible, webmcpBrowser, type Viewport } from './dev-session.ts'

/**
 * The Subagents panel on the real dev app, at 390 and 1280 px: a coordinator thread delegates two children through the
 * app's own door (`agent.delegate`), and the panel shows them as rows — the task, the agent, the run state, whether it
 * reported back and the first line of its result — without a single refresh: the rows are read again as each child's run
 * and the coordinator's thread move, which is the settlement the coordinator is woken for.
 *
 * Open shows the child's own thread in a thread tab and starts no turn of its own. Stop (behind a confirm) is proven in
 * `plugins/delegation/test/ui.effect.test.ts`: the scripted model settles a child in milliseconds and this dev
 * installation asks nothing of a delegated child, so no row here stays running long enough to stop.
 *
 * The panel is opened with its `threadId` param through the page's own `page.layout.open` tool (the palette row opens it
 * without a thread and says what does). Screenshots under `apps/web/artifacts/` with `NOTRECODE_SCREENSHOTS=1`.
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'phone', width: 390, height: 844, touch: true },
  { name: 'desktop', width: 1280, height: 900 },
]

/** The model answers, routed by what the child was asked; the coordinator's wake-up turn lands on a plain answer. */
const script = JSON.stringify([
  { match: 'count apples', text: ['apples: 3'] },
  { match: 'count pears', text: ['pears: 5'] },
  { text: ['Noted.'] },
  { text: ['Noted.'] },
])

const Delegated = Schema.Struct({
  children: Schema.Array(Schema.Struct({ threadId: Schema.String, runId: Schema.String, title: Schema.String })),
})
const Created = Schema.Struct({ id: Schema.String })
const decode = <A>(schema: Schema.Codec<A, unknown>, value: unknown) => Schema.decodeUnknownSync(schema)(value)

const row = (runId: string) => `[data-child="${runId}"]`

/** Waits for one child's row to report a state, bounded: a row that never moves names itself. */
const seeState = (page: Page, runId: string, state: string) =>
  Effect.promise(() => page.locator(`${row(runId)}[data-child-state="${state}"]`).waitFor({ state: 'visible', timeout: 90_000 }))

/** A phone lifts every control to the 44 px touch target (`button-classes.ts`, `press.phone`). */
const seeTouchTarget = (page: Page, selector: string) =>
  Effect.gen(function* () {
    const box = yield* Effect.promise(() => page.locator(selector).first().boundingBox())
    assert.isNotNull(box, `${selector} is drawn before it is measured`)
    assert.isAtLeast(box.height, 44, `${selector} keeps a 44 px target on a phone (height ${box.height})`)
    assert.isAtLeast(box.width, 44, `${selector} keeps a 44 px target on a phone (width ${box.width})`)
  })

const clickOn = (page: Page, selector: string) => Effect.promise(() => page.locator(selector).first().click())

describe('Subagents panel', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'a coordinator’s children list live, and Open shows the child’s own thread',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors } = yield* openSession(script, { browserArgs: webmcpBrowser })

          // One coordinator thread and two children, through the app's own door: the panel lists what delegation made.
          const delegated = yield* Effect.gen(function* () {
            const setup = yield* open(viewports[0]!)
            const { request } = yield* pairedTools(setup, viewports[0]!)
            const coordinator = decode(Created, (yield* request('threads.create', { title: 'Subagent panel proof' })).body).id
            const answer = decode(
              Delegated,
              (yield* request('agent.delegate', {
                threadId: coordinator,
                tasks: [
                  { task: 'Task: count apples', title: 'apples' },
                  { task: 'Task: count pears', title: 'pears' },
                ],
              })).body,
            )
            yield* Effect.promise(() => setup.close())
            const [apples, pears] = answer.children
            // One task, one child: the operation answers a child per task it started, in the order it was given them.
            if (apples === undefined || pears === undefined) return yield* Effect.die(new Error('agent.delegate answered fewer children than tasks'))
            return { coordinator, apples, pears }
          })

          for (const viewport of viewports) {
            const page = yield* open(viewport)
            const { call } = yield* pairedTools(page, viewport)
            // The panel opens for its thread through the page's own tool: a kind like any other, its island code
            // fetched only now.
            yield* call('page.layout.open', { kind: 'subagents', params: { threadId: delegated.coordinator } })
            yield* seeVisible(page, '#subagents-panel', 60_000)

            // Nothing in this test refreshes the panel: each row moved while it was open, on the runs' own events.
            for (const child of [delegated.apples, delegated.pears]) {
              yield* seeState(page, child.runId, 'completed')
              yield* seeVisible(page, `${row(child.runId)}[data-child-reported="true"]`, 90_000)
            }
            const rows = yield* Effect.promise(() => page.locator('#subagents-panel [data-child]').count())
            assert.strictEqual(rows, 2, 'both children are rows of the panel')
            const facts = yield* Effect.promise(() => page.locator(row(delegated.pears.runId)).innerText())
            assert.include(facts, 'completed', 'the row says the run state')
            assert.include(facts, 'reported', 'the row says the child reported back')
            assert.include(facts, 'Task: count pears', 'the row carries the task it was given')
            assert.include(facts, 'pears: 5', 'the row carries the first line of its latest result')
            yield* paths.shoot(page, `${viewport.name}-subagents-01-panel.png`)

            if (viewport.touch === true) {
              yield* seeTouchTarget(page, `${row(delegated.apples.runId)} [data-child-open]`)
              yield* Effect.promise(() => page.close())
              continue
            }

            // Open shows that child's own thread in a thread tab, and starts no turn of its own.
            yield* clickOn(page, `${row(delegated.apples.runId)} [data-child-open]`)
            const childPanel = page.locator(`[data-thread-panel="${delegated.apples.threadId}"]`).first()
            yield* Effect.promise(() => childPanel.waitFor({ state: 'attached', timeout: 60_000 }))
            // The panel is attached before its transcript is drawn: its island code loads, then the thread's messages.
            // The answer's own line is the signal, so the read below never races the first paint.
            yield* Effect.promise(() => childPanel.getByText('apples: 3').first().waitFor({ state: 'visible', timeout: 60_000 }))
            const inChild = yield* Effect.promise(() => childPanel.innerText())
            assert.include(inChild, 'apples: 3', 'the child’s own thread shows what it answered')
            yield* paths.shoot(page, `${viewport.name}-subagents-02-open-child.png`)
            yield* Effect.promise(() => page.close())
          }

          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Boots the dev server (Vite + runtime) and Chromium, then two viewports of a delegation and its panel: the first
      // panel open waits for Vite to transform the island chunk on a cold cache.
      240_000,
    )
  })
})
