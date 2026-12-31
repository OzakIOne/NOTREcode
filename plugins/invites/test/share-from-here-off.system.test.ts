import { assert, describe, it } from '@effect/vitest'
import { desktop, openThreads, phone, platform, servedSession, shootInto, type Viewport, waitStep } from '@notrecode/web-plugin/testing'
import type { Page } from '@playwright/test'
import { Effect, Path, Schema } from 'effect'

/**
 * "Share from here" on a home without share-links (`^shrfrm7k`): one real `notre serve` with share-links off. Sam opens a
 * message's ⋯ menu at 1280 px and at 390 px; the entry is not offered, because its Publish tab does not exist there.
 * `NOTRECODE_SCREENSHOTS=1` writes `message-off-{desktop,phone}.png` into `.tmp/share-from-here/2026-12-30/`, kept out
 * of git: the before pictures come from the commit before the change, the after pictures from this one.
 */

const Created = Schema.fromJsonString(Schema.Struct({ id: Schema.String }))
const Sent = Schema.fromJsonString(Schema.Struct({ id: Schema.String }))

/** The page is signed in and live. */
const connected = (page: Page) =>
  waitStep({ page, step: 'a connected page', locator: page.locator('#connection[data-status="connected"]'), state: 'attached', timeout: 60_000 })

const openThread = (page: Page, viewport: Viewport, title: string, threadId: string) =>
  Effect.gen(function* () {
    yield* openThreads(page, viewport)
    yield* Effect.promise(async () => {
      const row = page.locator('#threads li[data-thread]', { hasText: title })
      await row.waitFor({ state: 'attached', timeout: 30_000 })
      await row.locator('button').first().click()
    })
    yield* waitStep({ page, step: 'the thread panel', locator: page.locator(`[data-thread-panel="${threadId}"]`), state: 'attached' })
  })

describe('web: Share from here on a home without share-links', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'a message offers no menu, so no Share from here, without share-links, at 1280 px and at 390 px',
      () =>
        Effect.gen(function* () {
          const path = yield* Path.Path
          const { call, loginLink, open, pageErrors } = yield* servedSession({ plugins: { 'share-links': { enabled: false, config: {} } } })
          const owner = (operation: string, body: Schema.Json) => call('owner', operation, body)
          const shoot = shootInto({ directory: path.resolve(import.meta.dirname, '..', '..', '..', '.tmp', 'share-from-here', '2026-12-30') })

          yield* owner('participants.set', { name: 'Sam' })
          const title = 'Retries'
          const thread = Schema.decodeUnknownSync(Created)(yield* owner('threads.create', { title })).id
          const first = Schema.decodeUnknownSync(Sent)(
            yield* owner('messages.send', { thread, parts: [{ _tag: 'Text', text: 'Use a queue for the retries.' }] }),
          )

          // Pictures first, both sizes, then the verdict: a failing check must not cost the other picture.
          const offered: Array<[number, number]> = []
          for (const viewport of [desktop, phone]) {
            const sam = yield* open(viewport, `sam ${viewport.name}`)
            yield* Effect.promise(async () => sam.goto(await Effect.runPromise(loginLink('owner'))))
            yield* connected(sam)
            yield* openThread(sam, viewport, title, thread)
            const message = sam.locator(`[data-message-id="${first.id}"]`)
            yield* waitStep({ page: sam, step: 'the message', locator: message, state: 'visible' })
            // The thread's header has mounted, so the page has its plugins' menu entries: then the message is read.
            yield* waitStep({
              page: sam,
              step: 'the thread header',
              locator: viewport === phone ? sam.locator('#thread-menu') : sam.locator('[data-share="open"]'),
              state: 'visible',
            })
            // The header's late chips (a status chip loads after the first frame) draw before the picture, so both
            // pictures show the same loaded header.
            yield* Effect.promise(() => sam.waitForLoadState('networkidle'))
            yield* Effect.promise(() => message.hover())
            // A message's ⋯ is drawn only while some entry is offered: with share-links off there is none to offer.
            const trigger = yield* Effect.promise(() => message.locator('[data-message-menu]').count())
            yield* shoot(sam, `message-off-${viewport.name}.png`)
            offered.push([viewport.width, trigger])
          }
          assert.deepStrictEqual(
            offered,
            [
              [desktop.width, 0],
              [phone.width, 0],
            ],
            'no message menu (so no Share from here) without share-links, at either size',
          )
          assert.deepStrictEqual(pageErrors, [], 'no page errors on any page')
        }).pipe(Effect.scoped),
      // A whole web build, a real `notre serve` and two Chromium contexts.
      300_000,
    )
  })
})
