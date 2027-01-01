import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { fill, platform, press, seeAttached, seeText, type Viewport } from '@notrecode/web-testing'
import { liveTimeout } from '@notrecode/web-testing/live'
import { openLiveSession } from './fixtures/live-app.ts'

/**
 * A run that still does not fit the model after its one automatic compaction fails with the next step it offers:
 * the failed run's control shows "Compact and continue" beside Retry, in the real app.
 *
 * The scripted model refuses the prompt as too long twice: the first refusal compacts the thread (there is nothing
 * before the one turn yet, so no summary is written) and the step runs again, the second refusal fails the run. The
 * control must then name the operation the run carries, and the button must be the person's to press. Pressing it with
 * nothing earlier to summarize says so in the card, through the button (not the operation).
 *
 * Screenshots under `apps/web/artifacts/run-failure-action/` with `NOTRECODE_SCREENSHOTS=1`.
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop-light', width: 1280, height: 800, colorScheme: 'light' },
  { name: 'phone-light', width: 390, height: 844, colorScheme: 'light', touch: true },
]

/** Per viewport: two refusals in a row, so the first gets its automatic compaction and the second fails the run. */
const script = JSON.stringify(viewports.flatMap(() => [{ fail: 'context-length' }, { fail: 'context-length' }]))

describe('a run too long for its model offers Compact and continue beside Retry', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'shows the failed run with its next step',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors } = yield* openLiveSession(script)
          for (const viewport of viewports) {
            const page = yield* open(viewport)
            const shoot = (name: string) => paths.shoot(page, `run-failure-action/${viewport.name}-${name}.png`)

            yield* fill(page, '#message-draft', 'Hello')
            yield* press(page, '#message-draft', 'Enter')
            yield* seeAttached(page, '#run-state[data-state="failed"]')
            yield* seeText(page, '#run-action', 'Compact and continue')
            assert.strictEqual(yield* Effect.promise(() => page.locator('#run-action').count()), 1, 'one next step beside the failed run')
            yield* shoot('failed-with-action')
            // The person presses it again on the same refusal: nothing is left to summarize, and the card says so.
            yield* Effect.promise(() => page.locator('#run-action').click())
            yield* seeText(page, '#run-error', 'Nothing earlier in the thread is left to summarize')
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      liveTimeout,
    )
  })
})
