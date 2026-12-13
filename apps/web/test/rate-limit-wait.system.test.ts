import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { fill, notreCli, openSession, platform, press, seeText, seeVisible, type Viewport } from '@notrecode/web-testing'

/**
 * A rate limit in the real app (owner round 52, after Claude Code, Codex and t3code): the scripted model refuses twice.
 * The turn does not die with a Retry button: the card above the composer counts down ("Rate limited · retrying in 1 min
 * 30 s · attempt 1 of 2"); Retry now tries at once; the second refusal parks the run as resumable ("paused after 2
 * attempts"); Retry now again and the answer arrives in the same turn.
 *
 * Screenshots under `apps/web/artifacts/r52-timeline/` with `NOTRECODE_SCREENSHOTS=1`.
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

const script = JSON.stringify(
  viewports.flatMap(viewport => [
    { match: `Summarize on ${viewport.name}`, fail: 'rate-limited' },
    { match: `Summarize on ${viewport.name}`, fail: 'rate-limited' },
    { match: `Summarize on ${viewport.name}`, text: ['Back after the rate limit.'] },
  ]),
)

describe('web: a rate limit waits with a countdown instead of failing the turn', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'counts down with Retry now and Stop, parks as resumable after its attempts, and answers once resumed',
      () =>
        Effect.gen(function* () {
          const { open, paths, pageErrors, home } = yield* openSession(script)
          for (const args of [
            ['config', 'set', 'models.retry', JSON.stringify({ retries: 0 })],
            ['config', 'set', 'agent-loop.modelRetry', JSON.stringify({ maxAttempts: 2, baseDelaySeconds: 90 })],
          ])
            yield* notreCli(home, args)
          for (const viewport of viewports) {
            const page = yield* open(viewport)
            const shoot = (when: string) => paths.shoot(page, `r52-timeline/ratelimit-${when}-${viewport.width}.png`)
            yield* fill(page, '#message-draft', `Summarize on ${viewport.name}`)
            yield* press(page, '#message-draft', 'Enter')

            yield* seeVisible(page, '#run-wait', 30_000)
            yield* seeText(page, '#run-wait-line', 'Rate limited · retrying in 1 min')
            yield* seeText(page, '#run-wait-line', 'attempt 1 of 2')
            assert.strictEqual(yield* Effect.promise(() => page.locator('#retry').count()), 0, 'no failure line with Retry')
            assert.strictEqual(yield* Effect.promise(() => page.locator('#messages [data-part="working"]').count()), 0, 'a wait is no work: no Working line')
            if (viewport.touch === true) {
              const box = yield* Effect.promise(() => page.locator('#run-retry-now').boundingBox())
              assert.isAtLeast(box?.height ?? 0, 44, 'Retry now is a 44 px target on a phone')
            }
            yield* shoot('wait')

            yield* Effect.promise(() => page.locator('#run-retry-now').click())
            yield* seeText(page, '#run-wait-line', 'Rate limited · paused after 2 attempts')
            yield* shoot('parked')

            yield* Effect.promise(() => page.locator('#run-retry-now').click())
            yield* seeText(page, '#messages', 'Back after the rate limit.')
            yield* Effect.promise(() => page.locator('#run-wait').waitFor({ state: 'detached', timeout: 30_000 }))
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Boots the dev server and Chromium, then per viewport one scripted turn through a wait, a park and an answer.
      180_000,
    )
  })
})
