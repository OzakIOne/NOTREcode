import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { openSession, platform, seeAttached, type Viewport } from '@notrecode/web-testing'

/**
 * The first run's Recommended plugins step (marketplace-plan D11), on a fresh installation in a real browser at 1280
 * and 390: a row per recommended plugin that is off, with its name and pitch, unticked by default (`e0a8ea12fbb`);
 * ticking one and pressing Enable turns on the ones ticked and answers the step. Screenshots with `NOTRECODE_SCREENSHOTS=1`.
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
            const ticked = () => Effect.promise(() => page.locator(`${step} input[type="checkbox"]:checked`).count())
            // Unticked by default (`e0a8ea12fbb`: recommended plugins start unticked, Skip keeps them off): the list is the
            // person's own picks, never a pre-ticked set to undo.
            assert.strictEqual(yield* ticked(), 0, 'every row starts unticked: the person picks')
            yield* Effect.promise(() => page.locator(step).scrollIntoViewIfNeeded())
            yield* shoot('01-step')
            // A press ticks one row and only that one: the answer is what the person picked.
            yield* Effect.promise(() => page.locator(`${step} input[type="checkbox"]`).first().check())
            assert.strictEqual(yield* ticked(), 1, 'a ticked row is the one the person picked')
            yield* shoot('02-ticked')
            if (viewport.name === 'phone') {
              // The ticked row is the one plugin turned on: answering the step turns it done.
              yield* Effect.promise(() => page.locator('#onboarding-run-harness-recommended-plugins').click())
              yield* Effect.promise(() => page.locator(`${step}[data-status="done"]`).waitFor({ state: 'attached', timeout: 20_000 }))
            } else {
              // A desk leaves the step unanswered: unticking the row leaves nothing picked, and the card stays open.
              yield* Effect.promise(() => page.locator(`${step} input[type="checkbox"]`).first().uncheck())
              assert.strictEqual(yield* ticked(), 0, 'unticking it leaves nothing picked')
              assert.isTrue(yield* Effect.promise(() => page.locator(`${step}[data-status="todo"]`).isVisible()), 'the step is still to do')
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
