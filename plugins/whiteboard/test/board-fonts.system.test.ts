import { assert, describe, it } from '@effect/vitest'
import { desktop, phone, platform, servedSession, shootInto } from '@notrecode/web-plugin/testing'
import type { Page } from '@playwright/test'
import { Effect, Path, Schema } from 'effect'

const Created = Schema.fromJsonString(Schema.Struct({ id: Schema.String }))

/**
 * A board's text is drawn in Excalidraw's hand-drawn fonts. They come from the web app itself (`/excalidraw/fonts/`), never
 * from esm.sh: a board opened by a person sends no request to another company's server, and the page's policy raises no
 * refusal for a font. Pictures under `plugins/whiteboard/artifacts/` with `NOTRECODE_SCREENSHOTS=1`.
 */

const openBoard = (page: Page, link: string) =>
  Effect.gen(function* () {
    yield* Effect.promise(() => page.goto(link))
    // A phone draws the connection dot inside its closed drawer: there, not visible.
    yield* Effect.promise(() => page.locator('#connection[data-status="connected"]').first().waitFor({ state: 'attached', timeout: 60_000 }))
    yield* Effect.promise(() => page.goto(new URL('/?view=whiteboard', link).href))
    yield* Effect.promise(() => page.locator('[data-board-action="open"]').first().waitFor({ timeout: 60_000 }))
    yield* Effect.promise(() => page.locator('[data-board-action="open"]').first().click())
    yield* Effect.promise(() => page.locator('[data-board-canvas] canvas').first().waitFor({ timeout: 60_000 }))
    // The editor asks for its fonts once it draws text; the status leaves `loading` whether a face loaded or failed.
    yield* Effect.promise(() => page.waitForFunction(() => document.fonts.status === 'loaded', undefined, { timeout: 60_000 }))
  })

describe('web: a board draws its text in the fonts the app serves', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'loads the fonts from the app, sends no request to another host and raises no policy refusal, at 1280 and 390 px',
      () =>
        Effect.gen(function* () {
          const path = yield* Path.Path
          const shoot = shootInto({ directory: path.resolve(import.meta.dirname, '..', 'artifacts') })
          const { call, loginLink, open, pageErrors } = yield* servedSession({
            plugins: {
              whiteboard: { enabled: true, config: {} },
              'shared-panels': { enabled: true, config: {} },
            },
          })
          yield* call('owner', 'participants.set', { name: 'Sam' })
          const thread = Schema.decodeUnknownSync(Created)(yield* call('owner', 'threads.create', { title: 'Sign-in' })).id
          // Invented content: a short sign-in flow with a note, so the picture shows text in the editor's own font.
          yield* call('owner', 'whiteboard.create', {
            thread,
            title: 'Sign-in flow',
            shapes: [
              { kind: 'rectangle', id: 'client', text: 'Client app' },
              { kind: 'rectangle', id: 'server', text: 'Auth server' },
              { kind: 'arrow', from: 'client', to: 'server' },
              { kind: 'rectangle', id: 'note', text: 'Sign-in: two steps' },
            ],
          })

          const link = yield* loginLink('owner')
          const origin = new URL(link).origin
          const offOrigin: Array<string> = []
          const policyRefusals: Array<string> = []
          const fontResponses: Array<string> = []
          const watch = (page: Page) => {
            page.on('request', request => {
              const url = new URL(request.url())
              if ((url.protocol === 'http:' || url.protocol === 'https:') && url.origin !== origin) offOrigin.push(request.url())
            })
            page.on('console', message => {
              if (message.type() === 'error' && /Content[- ]Security[- ]Policy|Refused to/iu.test(message.text())) policyRefusals.push(message.text())
            })
            page.on('response', response => {
              const url = new URL(response.url())
              if (url.pathname.startsWith('/excalidraw/fonts/')) fontResponses.push(`${response.status()} ${url.pathname}`)
            })
          }

          const samDesktop = yield* open(desktop, 'sam desktop')
          watch(samDesktop)
          yield* openBoard(samDesktop, link)
          yield* shoot(samDesktop, 'wb-fonts-desktop.png')

          // A login link works once: the phone signs in with its own.
          const phoneLink = yield* loginLink('owner')
          const samPhone = yield* open(phone, 'sam phone')
          watch(samPhone)
          yield* openBoard(samPhone, phoneLink)
          yield* shoot(samPhone, 'wb-fonts-phone.png')

          assert.deepStrictEqual(offOrigin, [], 'a request left the app for another host')
          assert.deepStrictEqual(policyRefusals, [], 'the page policy refused a request')
          assert.isAbove(fontResponses.length, 0, 'the board asked the app for none of its fonts')
          assert.deepStrictEqual(
            fontResponses.filter(line => !line.startsWith('200 ')),
            [],
            'a font the app should serve did not answer 200',
          )
          assert.deepStrictEqual([...pageErrors], [])
        }),
      300_000,
    )
  })
})
