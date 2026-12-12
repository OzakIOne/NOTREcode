import { assert, describe, it } from '@effect/vitest'
import { Effect, Ref } from 'effect'
import { BootTrace, definePlugin, makeKernel } from '../src/index.ts'

/**
 * A `plugin setup` row has to be its own setup's time. With the setups forked unbounded they overlap on one thread, so a
 * row also holds every other setup's synchronous CPU and its wait on the one SQLite connection — the reason
 * `triggers 258 ms` read like a slow plugin while its own time was 11–27 ms. Under the trace the kernel therefore runs
 * the setups one at a time, which costs nothing a boot can notice (one thread, CPU-bound setups) and makes the table's
 * rows add up to the `plugin setups` row that wraps them.
 */
interface Overlap {
  /** Setups inside their own body right now. */
  readonly inside: number
  /** The highest `inside` ever reached: 1 means the setups never overlapped. */
  readonly highest: number
}

/** Counts how many setups are executing at once; the three yields let a forked neighbour start before this one ends. */
const probe = (id: string, overlap: Ref.Ref<Overlap>) =>
  definePlugin({
    id,
    version: '1',
    setup: Effect.gen(function* () {
      yield* Ref.update(overlap, current => {
        const inside = current.inside + 1
        return { inside, highest: Math.max(current.highest, inside) }
      })
      yield* Effect.yieldNow
      yield* Effect.yieldNow
      yield* Effect.yieldNow
      yield* Ref.update(overlap, current => ({ ...current, inside: current.inside - 1 }))
      return []
    }),
  })

/**
 * Builds one generation from two probing plugins, with the trace armed or not, and reports what they saw. The trace is
 * armed for that one boot only: a case cannot leave the module flag on for the file that runs after it.
 */
const boot = (traced: boolean) =>
  Effect.gen(function* () {
    if (traced) BootTrace.enable()
    else BootTrace.forget()
    const overlap = yield* Ref.make<Overlap>({ inside: 0, highest: 0 })
    yield* Effect.scoped(makeKernel([probe('first', overlap), probe('second', overlap)]))
    const highest = (yield* Ref.get(overlap)).highest
    // Read before the finalizer drops the rows: the report is what that boot recorded, not what came after it.
    return { highest, report: BootTrace.report() }
  }).pipe(Effect.ensuring(Effect.sync(() => BootTrace.forget())))

describe('a boot trace measures each plugin setup’s own time', () => {
  it.live('an untraced boot forks every setup at once and writes no row', () =>
    Effect.gen(function* () {
      const { highest, report } = yield* boot(false)
      assert.strictEqual(highest, 2, 'untraced boots stay concurrent')
      assert.strictEqual(report, '', 'nothing to report without NOTRECODE_BOOT_TRACE=1')
    }),
  )

  it.live('a traced boot runs one setup at a time and prints one row around them all', () =>
    Effect.gen(function* () {
      const { highest, report } = yield* boot(true)
      assert.strictEqual(highest, 1, 'serial under the trace: own time')
      // One row per setup, in plugin order, and the phase's own row so a setup that hangs is still visible.
      assert.match(report, /^ {2}plugin setup +\d+\.\d {2}first$/mu)
      assert.match(report, /^ {2}plugin setup +\d+\.\d {2}second$/mu)
      assert.match(report, /^ {2}plugin setups +\d+\.\d$/mu)
    }),
  )

  /**
   * The trace is a module flag and the kernel's test files share one module graph (`isolate: false`), so a case that
   * armed it hands it back disarmed: the file after this one boots without rows it never asked for, whatever order the
   * worker runs them in.
   */
  it.live('a traced boot leaves the trace disarmed for the next file', () =>
    Effect.gen(function* () {
      yield* boot(true)
      assert.isFalse(BootTrace.enabled(), 'the trace is armed for one boot, then forgotten')
    }),
  )
})
