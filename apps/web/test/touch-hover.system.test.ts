import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { openSession, platform, type Viewport } from '@notrecode/web-testing'

/**
 * A tap on a phone leaves no hover tint (plans/17 WB6): `_hover` is `['@media (hover: hover)', '&:is(:hover, [data-hover])']`
 * in the NOTREcode preset, so a touch screen (`hover: none`) never draws it. Two assertions, because the pointer state a
 * tint needs is the browser's business: the row keeps its resting background with the preset's `[data-hover]` hook set,
 * which draws the hover style on any page whose media query allows it, and again after a real tap.
 */
const phone: Viewport = { name: 'phone-touch', width: 390, height: 844, colorScheme: 'light', touch: true }

describe('touch hover', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'a tapped list row keeps its resting background',
      () =>
        Effect.gen(function* () {
          const { paths, openAt, pageErrors } = yield* openSession(JSON.stringify([]))
          const page = yield* openAt(phone, '/?gallery')
          // The second row is not the current one: at rest it has no background.
          const row = page.locator('a[href="#"]:not([aria-current])').first()
          yield* Effect.promise(() => row.waitFor({ timeout: 0 }))
          /** The row's background once it has settled: a tint would fade in (a 120 ms transition), so read after it. */
          const background = () =>
            Effect.promise(() =>
              row.evaluate(async element => {
                await Promise.all(element.getAnimations().map(animation => animation.finished))
                return getComputedStyle(element).backgroundColor
              }),
            )
          const resting = yield* background()
          // `[data-hover]` is the preset's own way into `_hover`, with no pointer involved: on this page the media query
          // around it is what keeps the row at rest, and on a `(hover: hover)` page the same attribute tints it.
          yield* Effect.promise(() => row.evaluate(element => element.setAttribute('data-hover', '')))
          assert.strictEqual(yield* background(), resting, 'the hover style is behind `(hover: hover)`: a touch screen draws none')
          yield* Effect.promise(() => row.evaluate(element => element.removeAttribute('data-hover')))
          // And the user's own action: a tap leaves the row at rest. Which pointer state the tap leaves behind is the
          // browser's business (macOS Chromium answers `:hover`, Linux Chromium does not), so the background is the claim.
          yield* Effect.promise(() => row.tap())
          assert.strictEqual(yield* background(), resting, 'no hover tint after the tap')
          const canHover = yield* Effect.promise(() => page.evaluate(() => globalThis.matchMedia('(hover: hover)').matches))
          assert.isFalse(canHover, 'the page is a touch screen: no style behind `(hover: hover)` applies to it')
          yield* paths.shoot(page, 'phone-touch-hover-01-tapped.png')
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
          yield* Effect.promise(() => page.close())
        }),
      // Justified: one dev process and Chromium.
      60_000,
    )
  })
})
