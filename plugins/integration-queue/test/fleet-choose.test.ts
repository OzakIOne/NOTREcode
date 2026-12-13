import { assert, describe, it } from '@effect/vitest'
import { Effect, Option } from 'effect'
import { choosePass, ChooseRules } from '../src/landing-choose.ts'

/**
 * Dispatch, lander choice (integration-queue-step2 S8b): `choose_pass` without the `local` last resort, on fake checks.
 */
const input = {
  landers: ['host-a', 'host-b', 'local'],
  never: ['emi'],
  exclude: [],
  affinity: Option.none<string>(),
  allowDrift: false,
  requireIdle: false,
  quiet: false,
}

const checks = (overrides: {
  down?: ReadonlyArray<string>
  drift?: Record<string, string>
  busy?: ReadonlyArray<string>
  canary?: ReadonlyArray<string>
  probe?: Record<string, string>
}) => {
  const asked: Array<string> = []
  const events: Array<string> = []
  return {
    asked,
    events,
    checks: {
      down: (host: string) => Effect.succeed((overrides.down ?? []).includes(host)),
      drift: (host: string) => Option.fromNullishOr(overrides.drift?.[host]),
      busy: (host: string) => Effect.succeed((overrides.busy ?? []).includes(host)),
      canary: (host: string) => Effect.succeed(!(overrides.canary ?? []).includes(host)),
      probe: (host: string) => Effect.sync(() => (asked.push(host), Option.fromNullishOr(overrides.probe?.[host]))),
      skipped: (host: string, why: string) => Effect.sync(() => void events.push(`${host}: ${why}`)),
    },
  }
}

describe('fleet choose', () => {
  it('puts the refusing lander first and never lists local', () => {
    assert.deepStrictEqual(ChooseRules.order(['host-a', 'host-b', 'local'], Option.some('host-b')), ['host-b', 'host-a'])
    assert.deepStrictEqual(ChooseRules.order(['host-a', 'local'], Option.some('local')), ['host-a'])
    assert.deepStrictEqual(ChooseRules.order(['host-a', 'host-b'], Option.some('emi')), ['host-a', 'host-b'])
  })

  it.effect('takes the first candidate that can land and names every skip in order', () =>
    Effect.gen(function* () {
      const fake = checks({ down: ['host-a'] })
      const chosen = yield* choosePass(input, fake.checks)
      assert.deepStrictEqual(chosen, { lander: Option.some('host-b'), skips: ['host-a (down after a failed batch)'] })
      assert.deepStrictEqual(fake.events, ['host-a: down after a failed batch'])
      assert.deepStrictEqual(fake.asked, ['host-b'])
    }),
  )

  it.effect('skips drift unless allowed, a busy second-lane host, a failed canary and a failed probe; local is never asked', () =>
    Effect.gen(function* () {
      const fake = checks({ drift: { 'host-a': 'land-git.sh 1 != main 2' }, canary: ['host-b'] })
      const none = yield* choosePass({ ...input, quiet: true }, fake.checks)
      assert.deepStrictEqual(none, {
        lander: Option.none(),
        skips: ['host-a (land-git.sh 1 != main 2)', 'host-b (canary: its forced probe failed after it left a batch without verdicts)'],
      })
      assert.deepStrictEqual(fake.events, [], 'a quiet pass writes nothing')
      const stale = yield* choosePass({ ...input, allowDrift: true }, checks({ drift: { 'host-a': 'old' } }).checks)
      assert.deepStrictEqual(stale.lander, Option.some('host-a'))
      const lane = yield* choosePass({ ...input, requireIdle: true, exclude: ['host-a'] }, checks({ busy: ['host-b'] }).checks)
      assert.deepStrictEqual(lane.skips, ['host-a (holds the other lane)', 'host-b (busy with a gate)'])
      const probed = yield* choosePass({ ...input, landers: ['emi', 'host-a'] }, checks({ probe: { 'host-a': 'unreachable' } }).checks)
      assert.deepStrictEqual(probed, { lander: Option.none(), skips: ['emi (never-lands)', 'host-a (unreachable)'] })
    }),
  )
})
