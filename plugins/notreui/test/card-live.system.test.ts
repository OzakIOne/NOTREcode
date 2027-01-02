import { assert, describe, it } from '@effect/vitest'
import { invokeOperation } from '@notrecode/kernel-test/child'
import { Effect, Path, type Schema } from 'effect'
import { fill, openSession, phone, platform, press, seeText, type Viewport } from '@notrecode/web-plugin/testing'

/**
 * A NOTREui card is one shared panel for everybody in its thread: two windows show the same card, a press in one
 * answers and locks it, and the other shows the answer at once, without a reload. A phone reading the thread follows
 * the same press. Pictures under `plugins/notreui/artifacts/` with `NOTRECODE_SCREENSHOTS=1`. Two windows at once need
 * a dev session: a live session holds one page at a time. It lives with its plugin, which proves itself here and not in
 * the app's tests.
 */

const desktop: Viewport = { name: 'desktop', width: 1280, height: 800 }

const card = 'root = Card("Deploy strategy", [Actions([Button("Canary"), Button("Rolling")])])'
const script = JSON.stringify([{ text: [`Which way should it go out?\n\n<!--notreui\n${card}\n-->`] }, { text: ['Going with Canary.'] }])

const island = '#messages [data-notreui-card-island]'

describe('web: a NOTREui card in two windows', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'a press in one window answers the card in the other at once',
      () =>
        Effect.gen(function* () {
          const path = yield* Path.Path
          const { open, openAt, pageErrors, paths } = yield* openSession(script, {
            artifacts: path.resolve(import.meta.dirname, '..', 'artifacts'),
          })
          const one = yield* open(desktop)
          const server = yield* Effect.promise(() => one.locator('meta[name="notrecode-server"]').getAttribute('content'))
          const token = yield* Effect.promise(() => one.locator('meta[name="notrecode-token"]').getAttribute('content'))
          if (server === null || token === null) return assert.fail('the page carries its transport URL and token')
          const invoke = (operation: string, input: Schema.Json) => invokeOperation({ server, token, operation, input })
          yield* invoke('plugins.enable', { id: 'shared-panels' })

          yield* fill(one, '#message-draft', 'How should we deploy?')
          yield* press(one, '#message-draft', 'Enter')
          yield* seeText(one, island, 'Deploy strategy')
          const thread = new URL(one.url()).searchParams.get('thread') ?? ''
          assert.notStrictEqual(thread, '')

          const two = yield* openAt(desktop, `/?panel=p1&view=thread&thread=${thread}`)
          yield* seeText(two, island, 'Deploy strategy')
          const ready = (page: typeof one) =>
            Effect.promise(() => page.locator(`${island}[aria-busy="false"][data-notreui-locked="false"]`).waitFor({ timeout: 20_000 }))
          // The same thread on a phone: a third window, which follows the press as the second one does.
          const small = yield* openAt(phone, `/?panel=p1&view=thread&thread=${thread}`)
          yield* seeText(small, island, 'Deploy strategy')
          yield* ready(one)
          yield* ready(two)
          yield* ready(small)
          yield* paths.shoot(two, 'live-card-other-before-desktop.png')

          yield* Effect.promise(() => one.locator(island).getByRole('button', { name: 'Canary' }).click())
          const answered = (page: typeof one) => Effect.promise(() => page.locator(`${island} [data-notreui-answered="Canary"]`).waitFor({ timeout: 20_000 }))
          yield* answered(one)
          // The other windows were not reloaded: the answer reached them through the card's shared panel.
          yield* answered(two)
          yield* answered(small)
          assert.strictEqual(yield* Effect.promise(() => two.locator(island).getAttribute('data-notreui-locked')), 'true')
          yield* paths.shoot(one, 'live-card-pressed-desktop.png')
          yield* paths.shoot(two, 'live-card-other-after-desktop.png')
          yield* paths.shoot(small, 'live-card-phone.png')
          assert.deepStrictEqual([...pageErrors], [])
        }),
      // A dev server's boot and two windows on a loaded fleet host.
      180_000,
    )
  })
})
