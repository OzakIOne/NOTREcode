import type { KernelShape } from '@notrecode/kernel/kernel-service'
import { RecoveryPass, RunLease } from '@notrecode/runtime-contracts/run-recovery'
import { type RunState, terminalRunStates } from '@notrecode/runtime-contracts/run-state'
import { Clock, Deferred, Duration, Effect, Exit, Schema } from 'effect'

/**
 * Boot recovery that keeps watching. `runs.recover` reports the runs another process still leases, with the deadline
 * each lease lapses at; a boot that ran that pass once would leave a run whose owner died stranded until the next
 * restart. So one scoped fiber runs the pass, waits for the earliest reported deadline and reads those leases again,
 * under the same kernel and the same invocation, until none is left to wait for. A live owner renews its lease every few
 * seconds and a pass reads every thread, so only a lease that ended without its run settling costs another pass
 * (2026-12-23: `notre serve` beside `notre daemon` ran about 550 passes an hour).
 */

/**
 * The least time between two passes. A reported deadline that already passed (a clock that did not move, an owner that
 * released its lease as the pass read it) still gets one scan's distance, so the watcher can never spin on the journal.
 */
const leastRecheckMillis = 250

/**
 * Stranded runs one pass resumes at once. A pass rides each run to its end, and a turn handed over by a takeover runs
 * for minutes to hours: at 2, the 13:20 takeover (2026-12-17) left six of its eight turns unattended for 30 min, long
 * enough for their CLIs to be reaped. Most of these drives wait on a CLI, so the bound only keeps a crowded journal
 * from opening every drive at once.
 */
export const recoveryConcurrency = 16

const decodePass = Schema.decodeUnknownEffect(RecoveryPass)
const decodeLease = Schema.decodeUnknownEffect(RunLease)
const settledStates: ReadonlySet<RunState> = new Set(terminalRunStates)

const recoverId = 'runs.recover'

/**
 * The runs plugin's two operations by id, so the runtime is built without that plugin. Both answers are decoded before
 * anything reads them: whichever plugin serves the ids, an answer of another shape is a failed read, never a deadline.
 */
export const RecoveryCalls = {
  recoverId,
  of: (kernel: Pick<KernelShape, 'invokeEncoded'>) => ({
    recover: Effect.flatMap(kernel.invokeEncoded(recoverId, { concurrency: recoveryConcurrency }), decodePass),
    lease: (runId: string) => Effect.flatMap(kernel.invokeEncoded('runs.lease', { runId }), decodeLease),
  }),
}

/** The leases that kept a pass out of a run: each run with the last deadline read for it. */
const leasesOf = (report: RecoveryPass): ReadonlyMap<string, number> => new Map(report.leased.map(lease => [lease.runId, lease.until]))

/** Waits until `deadline` (epoch millis, as the lease wrote it) passes, never less than one scan's distance. */
const waitForDeadline = Effect.fn('recovery lease deadline')(function* (deadline: number) {
  const remaining = deadline - (yield* Clock.currentTimeMillis)
  yield* Effect.sleep(Duration.millis(remaining < leastRecheckMillis ? leastRecheckMillis : remaining))
})

/**
 * Holds boot recovery as one scoped fiber and hands back the report of its first pass, which is what `runtime.recovery`
 * waits for. When the earliest deadline arrives, only the runs whose deadline passed are read again: a renewed lease is
 * waited for again, a run that settled and was released is dropped, and any other run with no live lease gets one more
 * pass, whose report replaces what is watched. The fiber stops once no lease is left or when its scope closes. A lease that cannot
 * be read gets the pass too; a pass that fails ends the watch, because a journal recovery cannot read will not read
 * better a lease later.
 */
export const bootRecovery = Effect.fn('recovery lease watch')(function* (options: {
  /** One `runs.recover` pass, at `recoveryConcurrency`. */
  readonly recover: Effect.Effect<RecoveryPass, unknown>
  /** One `runs.lease` read, under the invocation of `recover`. */
  readonly lease: (runId: string) => Effect.Effect<RunLease, unknown>
}) {
  /** The leases still to wait for once the ones that reached their deadline were read, or null when a pass is due. */
  const reread = Effect.fn('recovery lease reread')(function* (watched: ReadonlyMap<string, number>) {
    const now = yield* Clock.currentTimeMillis
    const due = [...watched].flatMap(([runId, until]) => (until > now ? [] : [runId]))
    const read = yield* Effect.exit(Effect.forEach(due, options.lease, { concurrency: 4 }))
    if (Exit.isFailure(read)) return null
    const left = new Map(watched)
    for (const { runId, state, owner, leaseUntil } of read.value) {
      // A settled run that still names an owner lost it before the work after the settle (its saga, its parent's wake).
      if (settledStates.has(state) && owner === null) left.delete(runId)
      else if (leaseUntil === null || leaseUntil <= now) return null
      else left.set(runId, leaseUntil)
    }

    return left
  })
  const first = yield* Deferred.make<RecoveryPass, unknown>()
  yield* Effect.forkScoped(
    Effect.gen(function* () {
      // The first pass's outcome reaches `runtime.recovery` as it is, failure included: nobody waits on a pass twice.
      const opened = yield* Effect.exit(options.recover)
      yield* Deferred.done(first, opened)
      if (Exit.isFailure(opened)) return
      let watched = leasesOf(opened.value)
      while (watched.size > 0) {
        yield* waitForDeadline(Math.min(...watched.values()))
        watched = (yield* reread(watched)) ?? leasesOf(yield* options.recover)
      }
    }).pipe(
      Effect.catchCause(cause => Effect.logWarning('rechecking the runs another process leases stopped; call runs.recover again or inspect runs.list', cause)),
    ),
  )

  return { first: Deferred.await(first) }
})
