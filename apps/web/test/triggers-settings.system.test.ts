import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect, Schema } from 'effect'
import { openSession, openSettings, platform, seeAttached, seeText, seeVisible, settingsTab, text, type Viewport } from '@notrecode/web-testing'

/**
 * Settings › Triggers on the real dev process, desktop 1280 and phone 390: two triggers created through
 * `triggers.create`, one of them fired once through `triggers.fire` so it has a history, both rows listed, the fired
 * one's history opened (the fire, its outcome and why), and the other switched off through the confirmation it asks
 * for — `triggers.get` then says one is disabled and the other is untouched.
 *
 * The triggers are made over the process's own transport (`POST /invoke/triggers.create` with the token the page
 * carries), which is the channel `notre wake` and a project trigger file use: Settings › Triggers is the installation's
 * list, so what it shows must be what those created, not rows a fixture seeded. The history exists because the trigger
 * fired — never because a timer was waited on: both sources are far enough away (`every 30m`, `after 1h`) that nothing
 * else fires during the test, and the action is a read (`threads.list`), so one fire costs nothing.
 *
 * `NOTRECODE_SCREENSHOTS=1` writes `apps/web/artifacts/triggers-settings-{desktop,phone}-01-list.png` and `-02-history.png`.
 */

const desktop: Viewport = { name: 'desktop', width: 1280, height: 800 }
const mobile: Viewport = { name: 'phone', width: 390, height: 844, touch: true }

const viewports: ReadonlyArray<Viewport> = [desktop, mobile]

const phone = (viewport: Viewport) => viewport.width < 640

/** The two triggers this test makes, by the name each is drawn and switched by. */
const sweep = 'nightly sweep'
const deploy = 'deploy watch'

/** What the dev entry puts in the page it serves: the address the server bound, and the token that page connects with. */
const meta = (page: Page, name: string) =>
  Effect.map(
    Effect.promise(() => page.locator(`meta[name="${name}"]`).getAttribute('content')),
    value => value ?? '',
  )

/** One operation over the process's own transport, answered as text; a non-200 is the test's own failure. */
const invoke = (options: { readonly server: string; readonly token: string; readonly operation: string; readonly input: unknown }) =>
  Effect.gen(function* () {
    const response = yield* Effect.tryPromise(() =>
      fetch(`${options.server}/invoke/${options.operation}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${options.token}`, 'content-type': 'application/json' },
        body: JSON.stringify(options.input),
      }),
    )
    const body = yield* Effect.tryPromise(() => response.text())
    if (response.status !== 200) return yield* Effect.die(new Error(`${options.operation} answered ${response.status}: ${body}`))

    return body
  })

const Created = Schema.fromJsonString(Schema.Struct({ id: Schema.String }))
const Fired = Schema.fromJsonString(Schema.Struct({ outcome: Schema.String }))
const Got = Schema.fromJsonString(Schema.Struct({ enabled: Schema.Boolean, fires: Schema.Number }))

/**
 * A trigger of this installation, with the read action both rows share: `triggers.create` wants a source that will not
 * fire on its own during the test, and an action that spends nothing when `triggers.fire` runs it once.
 */
const create = (options: { readonly server: string; readonly token: string; readonly name: string; readonly config: unknown }) =>
  Effect.gen(function* () {
    const body = yield* invoke({
      ...options,
      operation: 'triggers.create',
      input: {
        name: options.name,
        source: { type: 'timer', config: options.config },
        action: { _tag: 'Invoke', operation: 'threads.list', input: {} },
      },
    })

    return (yield* Schema.decodeUnknownEffect(Created)(body)).id
  })

/** What a row's switch is called: the one place the row carries the trigger's name. */
const switchLabel = (page: Page, id: string) => Effect.promise(() => page.locator(`[data-trigger-toggle="${id}"]`).getAttribute('aria-label'))

describe('web: Settings › Triggers', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'two triggers are listed, the fired one opens its history, and one is disabled through its confirm at 1280 and 390 px',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors } = yield* openSession('[]')
          const first = yield* open(desktop)
          const server = yield* meta(first, 'notrecode-server')
          const token = yield* meta(first, 'notrecode-token')
          assert.match(server, /^http:\/\/127\.0\.0\.1:\d+$/u)
          assert.notStrictEqual(token, '')

          const fired = yield* create({ server, token, name: sweep, config: { every: '30m' } })
          const other = yield* create({ server, token, name: deploy, config: { after: '1h' } })
          // History comes from a fire, not from waiting: one test event through the same filter and journal.
          const fire = yield* Schema.decodeUnknownEffect(Fired)(
            yield* invoke({ server, token, operation: 'triggers.fire', input: { id: fired, summary: 'a test event' } }),
          )
          assert.strictEqual(fire.outcome, 'fired', 'the test event ran the read action')

          const pages: Array<Page> = [first]
          for (const [index, viewport] of viewports.entries()) {
            const page = pages[index] ?? (yield* open(viewport))
            pages[index] = page
            yield* openSettings(page, viewport)
            yield* settingsTab(page, 'Triggers')
            yield* seeAttached(page, '#triggers-list')
            // Two triggers, each drawn with its own state: the installation's list, not one thread's wakes.
            assert.strictEqual(yield* Effect.promise(() => page.locator('#triggers-list [data-trigger]').count()), 2, 'both triggers are listed')
            for (const [id, name] of [
              [fired, sweep],
              [other, deploy],
            ] as const) {
              yield* seeAttached(page, `[data-trigger="${id}"][data-trigger-enabled="on"]`)
              assert.strictEqual(yield* switchLabel(page, id), `Disable ${name}`, 'the switch names the trigger it switches')
            }
            // The fired row says so, from the trigger's own count: one fire, singular.
            const firedRow = yield* text(page, `[data-trigger="${fired}"]`)
            assert.include(firedRow, 'timer · 1 fire')
            assert.notInclude(firedRow, '1 fires')
            assert.include(yield* text(page, `[data-trigger="${other}"]`), 'timer · 0 fires')

            if (phone(viewport)) {
              // 390 px: the row and its switch are 44 px targets, and the panel fits the phone.
              const width = yield* Effect.promise(() => page.locator('#triggers-panel').evaluate(element => element.getBoundingClientRect().width))
              assert.isAtMost(width, viewport.width)
              const boxes = yield* Effect.promise(() =>
                page
                  .locator('#triggers-list [data-trigger-history], #triggers-list [data-trigger-toggle]')
                  .evaluateAll(elements => elements.map(element => element.getBoundingClientRect().height)),
              )
              assert.lengthOf(boxes, 4, 'two rows, each with its history and its switch')
              for (const height of boxes) assert.isAtLeast(height, 44, 'a control is a 44 px target')
            }

            yield* paths.shoot(page, `triggers-settings-${viewport.name}-01-list.png`)

            // The history is the fired trigger's own: one fire, its outcome, and why it happened.
            yield* Effect.promise(() => page.locator(`#triggers-list [data-trigger-history="${fired}"]`).click())
            yield* seeAttached(page, `[data-history="${fired}"] [data-fire-list]`)
            assert.strictEqual(yield* Effect.promise(() => page.locator('[data-fire-outcome="fired"]').count()), 1, 'one fire is drawn')
            assert.strictEqual(yield* Effect.promise(() => page.locator(`[data-history="${other}"]`).count()), 0, 'the other row stays closed')
            yield* paths.shoot(page, `triggers-settings-${viewport.name}-02-history.png`)
          }

          // One switch, asked first: nothing changes until the confirmation is answered.
          const last = pages.at(-1)
          if (last === undefined) return yield* Effect.die(new Error('no page was opened'))
          yield* Effect.promise(() => last.locator(`#triggers-list [data-trigger-toggle="${other}"]`).click())
          yield* seeAttached(last, '#page-dialog')
          yield* seeText(last, '#page-dialog', `Disable ${deploy}?`)
          assert.strictEqual(
            yield* Effect.promise(() => last.locator(`[data-trigger="${other}"]`).getAttribute('data-trigger-enabled')),
            'on',
            'the row is unchanged while the confirmation is open',
          )
          yield* Effect.promise(() => last.locator('#page-dialog-confirm').click())
          // Bounded: a switch that never lands names the row it left on instead of spending the test's budget.
          yield* seeVisible(last, `[data-trigger="${other}"][data-trigger-enabled="off"]`)
          yield* seeText(last, '#triggers-notice', `Disabled ${deploy}. It keeps its history.`)
          // The fired row is untouched by the other row's switch, and its history is still there.
          yield* seeAttached(last, `[data-trigger="${fired}"][data-trigger-enabled="on"]`)
          yield* seeAttached(last, `[data-history="${fired}"] [data-fire-list]`)

          // What the page shows is what the operations say: one disabled, one still enabled with its fire.
          const disabled = yield* Schema.decodeUnknownEffect(Got)(yield* invoke({ server, token, operation: 'triggers.get', input: { id: other } }))
          const untouched = yield* Schema.decodeUnknownEffect(Got)(yield* invoke({ server, token, operation: 'triggers.get', input: { id: fired } }))
          assert.isFalse(disabled.enabled, 'triggers.get says the switched row is disabled')
          assert.strictEqual(disabled.fires, 0, 'and that it never fired')
          assert.isTrue(untouched.enabled, 'the other trigger is still enabled')
          assert.strictEqual(untouched.fires, 1, 'with the one fire this test made')

          for (const page of new Set(pages)) yield* Effect.promise(() => page.close())
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }),
      // Justified: one dev process (Vite and the runtime), Chromium, two viewports, and two pages of a live list.
      90_000,
    )
  })
})
