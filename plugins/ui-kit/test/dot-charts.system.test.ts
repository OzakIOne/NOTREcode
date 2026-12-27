import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { openSession, openPanel, platform, seeVisible, desktop, phone } from '@notrecode/web-plugin/testing'

describe('UI kit dot charts', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'one accessible summary per chart in both schemes and widths',
      () =>
        Effect.gen(function* () {
          const { open, paths } = yield* openSession('[]', { env: { NOTRECODE_WEB_ENABLE: 'ui-kit' } })
          for (const vp of [desktop, phone]) {
            const page = yield* open(vp)
            yield* openPanel({ page, kind: 'ui-kit' })
            const selector = '[data-kit-item="c:dot-matrix"]'
            yield* seeVisible(page, selector, 20000)
            yield* Effect.promise(() => page.locator(selector).click())
            const report = '[data-kit-example="dot-matrix/together"] [data-kit-stage]'
            yield* seeVisible(page, report + ' [aria-label^="Checks complete"]', 20000)
            const panel = page.locator(report)
            for (const scheme of ['light', 'dark']) {
              yield* Effect.promise(() => page.locator('[data-kit-scheme="' + scheme + '"]').click())
              const images = panel.locator('[role="img"][aria-label]')
              assert.strictEqual(yield* Effect.promise(() => images.count()), 3)
              assert.deepStrictEqual(
                yield* Effect.promise(() => images.evaluateAll(nodes => nodes.map(node => node.querySelectorAll('circle').length))),
                [100, 17, 3],
              )
              assert.isTrue(yield* Effect.promise(() => panel.evaluate(el => el.scrollWidth <= el.clientWidth)))
              yield* Effect.promise(() => panel.scrollIntoViewIfNeeded())
              yield* paths.shoot(page, `dot-report-${scheme}-${vp.width}.png`)
            }
          }
        }),
      // A cold scratch server and two browser contexts share this test.
      90_000,
    )
  })
})
