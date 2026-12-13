import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { openSession, platform, seeAttached, type Viewport } from '@notrecode/web-testing'

/**
 * The first run's Recommended plugins step (marketplace-plan D11), on a fresh installation in a real browser at 1280
 * and 390: a row per recommended plugin that is off, with its name and pitch, ticked by default; unticking one and
 * pressing Turn on enables the rest and answers the step. Screenshots with `NOTRECODE_SCREENSHOTS=1`.
 */
const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

const step = '[data-step="harness/recommended-plugins"]'

describe('web: the recommended plugins step', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'lists the recommended plugins ticked, and Turn on answers the step with the ones left ticked',
      () =>
        Effect.gen(function* () {
          // No model: the card shows while a required step is missing, which is a first run's state.
          const { paths, open, pageErrors } = yield* openSession('[]', { env: { NOTRECODE_SCRIPTED_MODEL: undefined } })
          for (const viewport of viewports) {
            const page = yield* open(viewport)
            const shoot = (name: string) => paths.shoot(page, `onboarding-recommended-${viewport.name}-${name}.png`)
            yield* Effect.promise(() => page.locator('#onboarding-question').waitFor({ state: 'attached', timeout: 20_000 }))
            // One question per screen (Linear's onboarding): the first question left is on screen, the rest under All steps.
            yield* shoot('00-question')
            yield* Effect.promise(() => page.locator('#onboarding-layout').click())
            yield* Effect.promise(() => page.locator('#onboarding-toggle-harness-recommended-plugins').click())
            yield* seeAttached(page, `${step}[data-open="true"]`)
            const rows = yield* Effect.promise(() => page.locator(`${step} input[type="checkbox"]`).count())
            assert.isAtLeast(rows, 1, 'every recommended plugin that is off is a row')
            const ticked = yield* Effect.promise(() => page.locator(`${step} input[type="checkbox"]:checked`).count())
            assert.strictEqual(ticked, rows, 'every row starts ticked')
            yield* Effect.promise(() => page.locator(step).scrollIntoViewIfNeeded())
            yield* shoot('01-step')
            if (viewport.name === 'phone') {
              // Untick all but the first row, then answer: the step turns done with the one plugin on.
              const boxes = page.locator(`${step} input[type="checkbox"]`)
              for (let index = 1; index < rows; index++) yield* Effect.promise(() => boxes.nth(index).uncheck())
              yield* Effect.promise(() => page.locator('#onboarding-run-harness-recommended-plugins').click())
              yield* Effect.promise(() => page.locator(`${step}[data-status="done"]`).waitFor({ state: 'attached', timeout: 20_000 }))
            }
            const overflow = yield* Effect.promise(() => page.evaluate(() => document.documentElement.scrollWidth - globalThis.innerWidth))
            assert.isAtMost(overflow, 0, `the card does not scroll sideways (${overflow} px over)`)
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }),
      180_000,
    )
  })
})
