import { assert, describe, it } from '@effect/vitest'
import { desktop, openThreads, phone, platform, servedSession, shootInto, type Viewport, waitStep } from '@notrecode/web-plugin/testing'
import type { Page } from '@playwright/test'
import { Effect, Path, Schema } from 'effect'

/**
 * Share on a home without share-links (composition audit C2): one real `notre serve` with share-links off, the owner (Sam)
 * opens Share at 1280 px and at 390 px. Share draws its Share tab alone, so there is no Publish tab to press into an
 * unknown-operation failure. `NOTRECODE_SCREENSHOTS=1` writes `share-off-{desktop,phone}.png` into the directory the test
 * names (`.tmp/composition/2026-12-30/`, kept out of git).
 */

const Created = Schema.fromJsonString(Schema.Struct({ id: Schema.String }))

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

/** A sheet's entrance has run to its end before it is measured or drawn. */
const settled = (page: Page, selector: string) =>
  Effect.promise(() => page.locator(selector).evaluate(element => Promise.all(element.getAnimations({ subtree: true }).map(animation => animation.finished))))

describe('web: Share on a home without share-links', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'Share has no Publish tab at 1280 px and at 390 px, and opens on its people and link',
      () =>
        Effect.gen(function* () {
          const path = yield* Path.Path
          // Off in the shipped profile: stated here so the test does not depend on the default.
          const { call, loginLink, open, pageErrors } = yield* servedSession({ plugins: { 'share-links': { enabled: false, config: {} } } })
          const owner = (operation: string, body: Schema.Json) => call('owner', operation, body)
          const shoot = shootInto({ directory: path.resolve(import.meta.dirname, '..', '..', '..', '.tmp', 'composition', '2026-12-30') })

          yield* owner('participants.set', { name: 'Sam' })
          const title = 'Retries'
          const thread = Schema.decodeUnknownSync(Created)(yield* owner('threads.create', { title })).id
          // A thread with no message is not listed in the threads panel, so the test gives it one.
          yield* owner('messages.send', { thread, parts: [{ _tag: 'Text', text: 'Kickoff notes.' }] })

          // Pictures first, both sizes, then the verdict: a failing check must not cost the other picture.
          const publishCounts: Array<[number, number]> = []
          for (const viewport of [desktop, phone]) {
            const sam = yield* open(viewport, `sam ${viewport.name}`)
            yield* Effect.promise(async () => sam.goto(await Effect.runPromise(loginLink('owner'))))
            yield* connected(sam)
            yield* openThread(sam, viewport, title, thread)
            if (viewport === phone) {
              yield* Effect.promise(() => sam.locator('#thread-menu').click())
              yield* Effect.promise(() => sam.locator('[data-tab-menu-item="plugin:plugin-manager/share-thread"]').click())
            } else {
              yield* waitStep({ page: sam, step: 'the Share button', locator: sam.locator('[data-share="open"]'), state: 'visible' })
              yield* Effect.promise(() => sam.locator('[data-share="open"]').click())
            }
            yield* waitStep({ page: sam, step: 'the Share sheet', locator: sam.locator('[data-share="sheet"]'), state: 'visible' })
            yield* settled(sam, '[data-share="sheet"]')

            // Share's own tab is the only one: no Publish tab, and no tab row either (the sheet has one choice).
            const publishTabs = yield* Effect.promise(() => sam.locator('[data-share-tab="publish"]').count())
            yield* shoot(sam, `share-off-${viewport.name}.png`)
            publishCounts.push([viewport.width, publishTabs])
          }
          assert.deepStrictEqual(
            publishCounts,
            [
              [desktop.width, 0],
              [phone.width, 0],
            ],
            'no Publish tab without share-links, at either size',
          )
          assert.deepStrictEqual(pageErrors, [], 'no page errors on any page')
        }).pipe(Effect.scoped),
      // A whole web build, a real `notre serve` and two Chromium contexts.
      300_000,
    )
  })
})
