import { assert, describe, it } from '@effect/vitest'
import { ConfigProvider, Effect } from 'effect'
import { asksOtherBoot } from '../src/shared-server/setting.ts'

const under = (env: Readonly<Record<string, string>>) => asksOtherBoot.pipe(Effect.provide(ConfigProvider.layer(ConfigProvider.fromUnknown(env))))

/**
 * Blind council 2026-12-06: `mao tui` attached to the shared daemon under a profile switch, so it drew the daemon's boot
 * instead of the profile asked for. The REPL, the query path and the TUI now read one rule: `--safe`, a profile and an
 * LKG rollback each ask for another boot than the daemon runs, so that terminal stays in-process.
 */
describe('a terminal that asks for another boot than the shared daemon runs', () => {
  it.effect('a profile, --safe or an LKG rollback each ask for another boot', () =>
    Effect.gen(function* () {
      assert.isTrue(yield* under({ NOTRECODE_PROFILE: 'work' }))
      assert.isTrue(yield* under({ NOTRECODE_SAFE: '1' }))
      assert.isTrue(yield* under({ NOTRECODE_LKG_ID: 'abc' }))
    }),
  )

  it.effect('none of them, or only blanks, is the daemon’s own boot', () =>
    Effect.gen(function* () {
      assert.isFalse(yield* under({}))
      assert.isFalse(yield* under({ NOTRECODE_PROFILE: '  ' }))
    }),
  )
})
