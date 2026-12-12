import { Config, Deferred, Effect, Option, PubSub, Queue, Ref, Result, Stream } from 'effect'
import { PlacementFailed, type ShardEstimate, type TestResult } from './contracts.ts'
import type { Coordinator, CoordinatorEvent, LeaseExpired, WorkerUnavailable } from './coordinator.ts'
import { PlacementCapabilities } from './placement-capabilities.ts'
import type { Snapshot } from './snapshot.ts'

interface PendingShard {
  readonly index: number
  readonly files: ReadonlyArray<string>
  readonly attempt: number
}

interface SyncedWorker {
  readonly workerId: string
  readonly blobs: number
  readonly bytes: number
}

type ShardRun<E> = Effect.Effect<ReadonlyArray<TestResult>, E>

/**
 * How each shard's execution runs. The default runs it as is; a durable run journals it (`activity('shard:<index>')`), so
 * a shard that committed before a coordinator restart returns its results instead of running again.
 */
export type ShardStep<E, R> = <E1>(index: number, run: ShardRun<E1>) => Effect.Effect<ReadonlyArray<TestResult>, E1 | E, R>

/** The opt-in: the operator says these test commands only write scratch state, so a lost shard may wait for a worker. */
const recoverReadonlyTestsEnv = 'NOTRECODE_FLEET_RECOVER_READONLY_TESTS'
/** How long one recovery episode waits for an eligible worker before failing; the default is the documented 60 s. */
const recoverWaitEnv = 'NOTRECODE_FLEET_RECOVER_WAIT_MS'
const defaultRecoverWaitMs = 60_000
/** How many replacement workers one recovery episode may try before the run fails. */
const maxReplacementRounds = 2

/** Reads one of the operator's variables through the active `ConfigProvider`, never the process global. */
const optionalVariable = (name: string) => Config.option(Config.String(name)).pipe(Effect.orElseSucceed(() => Option.none<string>()))

/** A positive number, or the fallback: an unset or unparsable budget means the documented default, never a zero wait. */
const positiveOr = (raw: string | undefined, fallback: number): number => {
  const parsed = raw === undefined ? Number.NaN : Number(raw)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback
}

const isWorkerLoss = (error: unknown): error is LeaseExpired | WorkerUnavailable =>
  typeof error === 'object' && error !== null && '_tag' in error && (error._tag === 'LeaseExpired' || error._tag === 'WorkerUnavailable')

/**
 * Shards go into one queue that every synced worker pulls from. A shard whose lease expires goes back into the queue and
 * the next free worker takes it; if every worker is lost, whatever is left runs locally.
 *
 * A durable run may instead ask to wait: with `NOTRECODE_FLEET_RECOVER_READONLY_TESTS=1` and a journaling `step`, the run
 * keeps the queue, subscribes to `WorkerJoined`, and hands the pending shards to an eligible worker that joins late
 * (at most two replacements, at most 60 s without one). It then never runs them here: the run fails with a placement
 * failure naming the next step, because only test commands the operator declared read-only/scratch-only may be retried,
 * and a committed shard is replayed from the journal rather than rerun.
 */
export const runSharded = Effect.fn('fleet run-sharded')(function* <E = never, R = never>(input: {
  readonly coordinator: Coordinator
  readonly snapshot: Snapshot
  readonly shards: ReadonlyArray<ShardEstimate>
  readonly runLocally: (paths: ReadonlyArray<string>) => Effect.Effect<ReadonlyArray<TestResult>>
  /** Set by a durable run: leftovers then run locally shard by shard, through the same step. */
  readonly step?: ShardStep<E, R>
  /**
   * Workers connected now that may take shards whose planned worker is gone (a resumed run after a coordinator restart,
   * or a worker that left before the sync). At most one replacement per lost planned worker; leftovers run locally.
   */
  readonly replacements?: Effect.Effect<ReadonlyArray<string>>
  /** The installation's per-file argv template, carried to each worker with the shard; unset runs `node <file>`. */
  readonly testCommand?: ReadonlyArray<string> | undefined
  /**
   * The architecture every shard needs. A hard requirement, so a planned worker that does not attest it is not synced, the
   * shard it would have taken goes to a replacement, and a leftover fails the run instead of running here: a test binary
   * for one architecture does not run on another, and never silently on this machine.
   */
  readonly arch?: string | undefined
}) {
  const coordinator = input.coordinator
  const step: ShardStep<E, R> = input.step ?? ((_, run) => run)
  const workerIds = [...new Set(input.shards.map(shard => shard.workerId))]
  /**
   * A plan can name a machine that does not attest the required architecture: it was made for another fleet, in another
   * invocation, or before the worker rejoined under its id on a different machine. Such a worker is not synced at all, so
   * its shard is a loss the replacement lane handles like any other.
   */
  const live = input.arch === undefined ? [] : yield* coordinator.liveWorkers
  const plannedIds =
    input.arch === undefined
      ? workerIds
      : workerIds.filter(workerId => live.some(worker => worker.id === workerId && PlacementCapabilities.attests(worker.capabilities, { arch: input.arch })))
  const syncResults = yield* Effect.forEach(plannedIds, workerId => Effect.result(coordinator.syncSnapshot(workerId, input.snapshot)), {
    concurrency: 'unbounded',
  })
  const planned = syncResults.filter(Result.isSuccess).map(result => result.success)
  const lost = workerIds.length - planned.length
  const candidates = lost === 0 || input.replacements === undefined ? [] : (yield* input.replacements).filter(workerId => !workerIds.includes(workerId))
  const replaced = yield* Effect.forEach(candidates.slice(0, lost), workerId => Effect.result(coordinator.syncSnapshot(workerId, input.snapshot)), {
    concurrency: 'unbounded',
  })
  const syncs = [...planned, ...replaced.filter(Result.isSuccess).map(result => result.success)]

  // The opt-in lane needs a journaling step (a shard it rescues must commit like any other) and the operator's word that
  // these commands are read-only or scratch-only, which is what makes a retry of an uncommitted shard safe at all.
  const optIn = Option.getOrUndefined(yield* optionalVariable(recoverReadonlyTestsEnv))
  const lane = input.step !== undefined && optIn === '1'
  const waitMs = positiveOr(Option.getOrUndefined(yield* optionalVariable(recoverWaitEnv)), defaultRecoverWaitMs)

  // A worker's materialized snapshot outlives the shard requests that used it: release it when this run ends, on
  // success, failure or cancel, and the worker deletes it once its last in-flight shard finishes. A worker a recovery
  // round synced late is released the same way, exactly once, even when the run then fails.
  const synced = yield* Ref.make<ReadonlyArray<SyncedWorker>>(syncs)
  const remember = (sync: SyncedWorker) => Ref.update(synced, list => (list.some(each => each.workerId === sync.workerId) ? list : [...list, sync]))
  const release = Effect.flatMap(Ref.get(synced), list =>
    Effect.forEach([...new Set(list.map(sync => sync.workerId))], workerId => coordinator.releaseSnapshot(workerId, input.snapshot.id), {
      concurrency: 'unbounded',
      discard: true,
    }),
  )
  return yield* Effect.ensuring(
    Effect.gen(function* () {
      // audit-justified unbounded-queue: holds at most the shards of this run (each retried once at a time), bounded where the list is built
      const queue = yield* Queue.unbounded<PendingShard>()
      Queue.offerAllUnsafe(
        queue,
        input.shards.map((shard, index) => ({ index, files: shard.files, attempt: 1 })),
      )
      const completed = new Map<number, ReadonlyArray<TestResult>>()
      const allDone = yield* Deferred.make<void>()
      if (input.shards.length === 0) Deferred.doneUnsafe(allDone, Effect.void)
      let rescheduled = 0

      const takeAndRun = (workerId: string) =>
        Queue.take(queue).pipe(
          Effect.flatMap(shard =>
            step(
              shard.index,
              coordinator.runShard({
                workerId,
                snapshotId: input.snapshot.id,
                shard: shard.index,
                attempt: shard.attempt,
                files: shard.files,
                command: input.testCommand,
                arch: input.arch,
              }),
            ).pipe(
              Effect.matchEffect({
                onSuccess: results =>
                  Effect.sync(() => {
                    completed.set(shard.index, results)
                    if (completed.size === input.shards.length) Deferred.doneUnsafe(allDone, Effect.void)
                    return true
                  }),
                onFailure: error => {
                  // Anything but a lost worker (a paused or cancelled durable run) ends the run instead of rescheduling.
                  if (!isWorkerLoss(error)) return Effect.fail(error)
                  rescheduled += 1
                  Queue.offerUnsafe(queue, { ...shard, attempt: shard.attempt + 1 })
                  coordinator.record({ _tag: 'ShardRescheduled', fromWorkerId: workerId, shard: shard.index, attempt: shard.attempt + 1 })
                  return Effect.succeed(false)
                },
              }),
            ),
          ),
        )
      const serveUntilLost = (workerId: string) => takeAndRun(workerId).pipe(Effect.repeat({ while: stillLive => stillLive }))
      /** Runs the queue with one round's workers until every shard is done or each of them is lost. */
      const serveRound = (roundWorkers: ReadonlyArray<string>) =>
        Effect.raceFirst(Deferred.await(allDone), Effect.forEach(roundWorkers, serveUntilLost, { concurrency: 'unbounded', discard: true })).pipe(
          Effect.andThen(Deferred.isDone(allDone)),
        )

      /**
       * The replacement for a lost round: an eligible worker that has not already failed in this episode. The join event
       * only wakes the wait — eligibility is sampled again afterwards, because a join is not a claim that the worker is
       * live and able to take work now.
       */
      const awaitCandidate = (failed: ReadonlySet<string>) =>
        Effect.gen(function* () {
          const replacements = input.replacements
          if (replacements === undefined) return Option.none<string>()
          // Subscribed before the first sample, so a join between sampling and waiting is seen instead of missed.
          const joined = yield* PubSub.subscribe(coordinator.events)
          const nextJoin = Stream.fromSubscription(joined).pipe(
            Stream.filter((event): event is Extract<CoordinatorEvent, { _tag: 'WorkerJoined' }> => event._tag === 'WorkerJoined'),
            Stream.runHead,
          )
          const deadline = Date.now() + waitMs
          while (true) {
            const [eligible] = (yield* replacements).filter(workerId => !failed.has(workerId))
            if (eligible !== undefined) return Option.some(eligible)
            const remaining = deadline - Date.now()
            if (remaining <= 0) return Option.none<string>()
            if (Option.isNone(yield* Effect.timeoutOption(nextJoin, remaining))) return Option.none<string>()
          }
        }).pipe(Effect.scoped)

      const pendingShards = () => input.shards.map((_, index) => index).filter(index => !completed.has(index))

      const exhausted = () =>
        new PlacementFailed({
          message: `every synced worker was lost and no eligible replacement joined within ${Math.round(waitMs / 1_000)} s, so shard(s) ${pendingShards().join(', ')} still have to run`,
          hint: `${recoverReadonlyTestsEnv}=1 keeps this run off this machine instead of running a lost shard here. Start a worker that can run the tests (\`mao worker join <url> --token <token>\`), then \`mao runs retry <runId>\` resumes the run at the pending shards without rerunning the committed ones.`,
        })

      const roundWorkers = syncs.map(sync => sync.workerId)
      let done = yield* serveRound(roundWorkers)
      if (!done && lane) {
        const failed = new Set(roundWorkers)
        let rounds = 0
        while (!done) {
          if (rounds >= maxReplacementRounds) return yield* exhausted()
          const candidate = yield* awaitCandidate(failed)
          if (Option.isNone(candidate)) return yield* exhausted()
          const replacement = yield* Effect.result(coordinator.syncSnapshot(candidate.value, input.snapshot))
          if (Result.isFailure(replacement)) {
            // It joined and left before its sync: that is not one of the two rounds, only one fewer candidate.
            failed.add(candidate.value)
            continue
          }
          yield* remember(replacement.success)
          rounds += 1
          done = yield* serveRound([candidate.value])
          if (!done) failed.add(candidate.value)
        }
      }
      const leftovers = yield* Queue.clear(queue)
      const leftoverFiles = leftovers.flatMap(shard => shard.files)
      // A hard architecture never runs here and never elsewhere: the leftovers name the next step instead of quietly
      // executing a binary this machine was not asked to run.
      if (leftoverFiles.length > 0 && input.arch !== undefined)
        return yield* new PlacementFailed({
          message: `shard(s) ${leftovers.map(shard => shard.index).join(', ')} need ${input.arch}, and no ${input.arch} worker is left to run them`,
          hint: `Join a ${input.arch} machine (\`mao worker join <url> --token <token>\`) and retry, or drop arch to let these shards run on any architecture.`,
        })
      const localResults =
        leftovers.length === 0
          ? []
          : input.step === undefined
            ? yield* input.runLocally(leftoverFiles)
            : (yield* Effect.forEach(leftovers, shard => step(shard.index, input.runLocally(shard.files)))).flat()
      return {
        results: [...[...completed.values()].flat(), ...localResults],
        syncs: yield* Ref.get(synced),
        rescheduled,
        ranLocallyAfterLoss: leftoverFiles.length,
      }
    }),
    release,
  )
})
