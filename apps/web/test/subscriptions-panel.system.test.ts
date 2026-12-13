import { assert, describe, it } from '@effect/vitest'
import { invokeOperation } from '@notrecode/kernel-test/child'
import type { Page } from '@playwright/test'
import { Effect, Schema } from 'effect'
import { fill, openSession, pickOption, platform, press, seeText, seeVisible, type Viewport } from '@notrecode/web-testing'

/**
 * Subscriptions… in a thread's ⋯ (owner-approved 2026-12-05): the menu entry thread-notify declares as data opens the
 * Subscriptions panel on that thread, and Hear another thread subscribes it with the events a person chooses, at 1280
 * and 390 px. `NOTRECODE_SCREENSHOTS=1` writes `apps/web/artifacts/{desktop,phone}-subscriptions-0{1,2}-*.png`.
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 860 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

const Created = Schema.Struct({ id: Schema.String })

/** The app's own door, as the page's connection calls it: the second thread is made through an operation, never input. */
const door = (page: Page) =>
  Effect.gen(function* () {
    const server = yield* Effect.promise(() => page.locator('meta[name="notrecode-server"]').getAttribute('content'))
    const token = yield* Effect.promise(() => page.locator('meta[name="notrecode-token"]').getAttribute('content'))

    assert.isNotNull(server, 'the page carries its transport URL')
    assert.isNotNull(token, 'the page carries its token')
    return (operation: string, input: Schema.Json) => invokeOperation({ server, token, operation, input })
  })

const click = (page: Page, selector: string) => Effect.promise(() => page.locator(selector).first().click())

describe("web: Subscriptions… in a thread's ⋯", () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'opens the Subscriptions panel on that thread, which subscribes it to another thread with the chosen events',
      () =>
        Effect.gen(function* () {
          const { open, paths, pageErrors } = yield* openSession(JSON.stringify([{ text: ['Hi.'] }, { text: ['Hi again.'] }]))
          for (const viewport of viewports) {
            const page = yield* open(viewport)
            const call = yield* door(page)
            const heard = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Created))(
              yield* call('threads.create', { title: `Release notes (${viewport.name})` }),
            )
            yield* fill(page, '#message-draft', `Lead thread on ${viewport.name}`)
            yield* press(page, '#message-draft', 'Enter')
            yield* seeText(page, '#messages', 'Hi')

            yield* click(page, '#thread-menu')
            const entry = '[data-tab-menu-item="plugin:page.threadnotify.subscriptions"]'
            yield* seeVisible(page, entry, 15_000)
            assert.strictEqual((yield* Effect.promise(() => page.locator(entry).innerText())).trim(), 'Subscriptions…')
            yield* paths.shoot(page, `${viewport.name}-subscriptions-01-menu.png`)
            yield* click(page, entry)

            yield* seeVisible(page, '#subscriptions-panel', 60_000)
            yield* seeVisible(page, '#subscriptions-target', 30_000)
            yield* pickOption(page, 'subscriptions-target', heard.id)
            yield* click(page, '[data-event-toggle="question"]')
            yield* click(page, '[data-action="subscribe"]')
            const row = `#subscriptions-hears [data-events="turn,goal"]`
            yield* seeVisible(page, row, 30_000)
            assert.strictEqual((yield* Effect.promise(() => page.locator(row).innerText())).trim(), 'turns, goals')
            if (viewport.touch === true)
              for (const control of ['[data-action="subscribe"]', '[data-event-toggle="turn"]']) {
                const box = yield* Effect.promise(() => page.locator(control).first().boundingBox())
                assert.isAtLeast(box?.height ?? 0, 44, `${control} keeps a 44 px target on a phone`)
              }
            yield* paths.shoot(page, `${viewport.name}-subscriptions-02-subscribed.png`)
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Justified: one dev process, Chromium and one scripted turn per viewport.
      240_000,
    )
  })
})
