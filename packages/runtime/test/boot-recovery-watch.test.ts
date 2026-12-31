import { assert, describe, it } from '@effect/vitest'
import type { RecoveryPass, RunLease } from '@notrecode/runtime-contracts/run-recovery'
import { Effect } from 'effect'
import { TestClock } from 'effect/testing'
import { bootRecovery } from '../src/boot-recovery.ts'

const leaseMillis = 15_000

/** Watches one run another process leased at boot, reads `lease` once that lease lapsed, and answers the passes run. */
const passesFor = (lease: Omit<RunLease, 'runId' | 'epoch'>) =>
  Effect.gen(function* () {
    const passes: Array<number> = []
    const recover = Effect.sync((): RecoveryPass => {
      passes.push(passes.length + 1)
      const leased = passes.length === 1 ? [{ runId: 'run-1', owner: 'another-process', until: leaseMillis }] : []
      return { resumed: [], drifted: [], failed: [], leased, parked: [] }
    })
    const watch = yield* bootRecovery({ recover, lease: runId => Effect.succeed({ runId, epoch: 1, ...lease }) })
    yield* watch.first
    yield* TestClock.adjust(leaseMillis)
    const afterLapse = passes.length
    yield* TestClock.adjust('1 hour')

    return { afterLapse, later: passes.length }
  }).pipe(Effect.scoped)

describe('a leased run that settled before its lease was read again', () => {
  /** Its process died between the settle and what follows (the saga, the parent's wake): only a pass does that work. */
  it.effect('gets exactly one pass when its owner never released it', () =>
    Effect.gen(function* () {
      const passes = yield* passesFor({ state: 'completed', owner: 'another-process', leaseUntil: leaseMillis })
      assert.deepStrictEqual(passes, { afterLapse: 2, later: 2 })
    }),
  )

  it.effect('gets none when its owner released it', () =>
    Effect.gen(function* () {
      const passes = yield* passesFor({ state: 'completed', owner: null, leaseUntil: null })
      assert.deepStrictEqual(passes, { afterLapse: 1, later: 1 })
    }),
  )

  it.effect('is waited for while its owner’s lease is live, then gets one', () =>
    Effect.gen(function* () {
      const passes = yield* passesFor({ state: 'failed', owner: 'another-process', leaseUntil: 2 * leaseMillis })
      assert.deepStrictEqual(passes, { afterLapse: 1, later: 2 })
    }),
  )
})
