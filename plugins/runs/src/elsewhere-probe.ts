import { Participants } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { Clock, Duration, Effect, Option, Ref, Schema } from 'effect'
import { elsewhereActiveStates, ElsewhereListedRuns, type ElsewhereCacheRow, type ElsewhereProbe, type ElsewhereProbeJob } from './contracts.ts'

/**
 * The one input a check sends: the active states of one thread's runs, and one row of them. Fixed here rather than taken
 * from a caller, so a check can never ask a peer for more than "is anything running on this thread", and the same list
 * the answer decodes against, so a query and its decoder cannot drift apart.
 */
const activeRunsInput = { states: elsewhereActiveStates, limit: 1 } as const

/**
 * How one scan is bounded, each overridable so a composition or a test can move them. The defaults are the contract: a
 * status screen answers in five seconds while a host that stopped answering costs two.
 */
export interface ElsewhereProbeBudgets {
  /** Host groups asked at once. Default 4. */
  readonly hosts?: number
  /** How long one host group's jobs may take together, timed from the scan's start. Default 2 seconds. */
  readonly hostWindow?: Duration.Input
  /** How long the whole scan may take, timed from the scan's start. Default 5 seconds. */
  readonly scan?: Duration.Input
}

const refusedHint = 'the peer refused this installation’s grant on this thread: `notre sharing list` names what it still holds'
const unreachableHint = 'the peer did not answer: check it is running `notre serve` and reachable from here'
/** What a row says when the scan stopped before its own check could answer: a cut-off check is never `idle`. */
const pendingHint = 'the check stopped before this place answered: run Check now again'
/** A listing that is not the answer this check's own query asked for: a settled state, or one nothing here has. */
const unexpectedHint = 'the peer listed a run state this check did not ask for: update it, then run Check now again'
const unsignableHint =
  'this installation cannot sign a peer call: the federation plugin is not loaded here, so shares it cached cannot be checked (`notre plugins list`)'

/** The place id a held share answers under, the same one `elsewherePlaces` builds. */
const placeId = (row: ElsewhereCacheRow) => `shared:${row.owner}:${row.resource}`

/**
 * One peer's answer about one thread. The call goes through `peers.call`, so it is signed as the calling participant with
 * the capability it holds there and the peer's own guards decide; nothing here borrows a credential. A refusal, a host
 * that did not answer, a peer read this installation cannot make, a listing outside the query's own contract, and a check
 * the shared deadline cut short are five different answers, and none of them is `idle` or `running`. The timeout belongs
 * to the schedule, so this check never sets one.
 */
const checkShare = Effect.fn('share check')(function* (row: ElsewhereCacheRow): Effect.fn.Return<ElsewhereProbe, never, Kernel> {
  const kernel = yield* Kernel
  const answer = yield* Participants.asPartOf('runs')(
    kernel.invokeEncoded('peers.call', {
      resource: row.resource,
      operation: 'peers.thread.read',
      input: { thread: row.resource, operation: 'runs.list', input: activeRunsInput },
    }),
  ).pipe(Effect.result)
  if (answer._tag === 'Failure') {
    const failure = answer.failure
    if (failure._tag === 'OperationDenied') return { state: 'refused', hint: refusedHint }
    // `ResolutionError` is this installation's own gap: `peers.call` is not served here at all.
    if (failure._tag === 'ResolutionError') return { state: 'unknown', hint: unsignableHint }
    return { state: 'unreachable', hint: unreachableHint }
  }
  // Decoded against the very states the query sent: an empty listing is idle and a listed run is running, while a state
  // this check did not ask for is a listing it cannot read — `unknown`, never a claim about that thread.
  const listed = yield* Schema.decodeUnknownEffect(ElsewhereListedRuns)(answer.success).pipe(Effect.result)

  if (listed._tag === 'Failure') return { state: 'unknown', hint: unexpectedHint }
  return { state: listed.success.length === 0 ? 'idle' : 'running' }
})

/**
 * The share jobs one scan may dial: one per thread this installation holds a live grant on (D16's signed targets), keyed
 * by the row a client draws and grouped by the installation the signed host record names — the owner when no record
 * names one. Two shares on one host share a window and run one at a time, and never in one call.
 */
export const shareProbeJob = (row: ElsewhereCacheRow): ElsewhereProbeJob => ({
  rowId: placeId(row),
  group: `peer:${row.host ?? row.owner}`,
  check: checkShare(row),
})

/** A duration input in whole milliseconds, never below one: `Math.min` on it must still leave a call time to answer. */
const millisOf = (input: Duration.Input) => Math.max(1, Math.round(Duration.toMillis(input)))

/**
 * One bounded host schedule over every job a scan has: shares asked through the signed peer route, and the composition's
 * own runtime jobs (paired servers, enrolled machines).
 *
 * Hosts run at most `hosts` at once; inside one host its jobs run one at a time and share one window. Both clocks start
 * at the explicit `startedAt` the caller read before collecting the jobs, so the scan's five seconds cover exactly the
 * work it schedules. Whatever answered before the cutoff keeps its answer, and every unfinished row says `pending` —
 * never `idle`, and never a truncated list a client could read as complete.
 */
export const scheduleElsewhereProbes = Effect.fn('schedule elsewhere probes')(function* (input: {
  readonly jobs: ReadonlyArray<ElsewhereProbeJob>
  /** The scan's own start, read once before the jobs were collected: both windows count from here. */
  readonly startedAt: number
  readonly budgets?: ElsewhereProbeBudgets | undefined
}): Effect.fn.Return<Readonly<Record<string, ElsewhereProbe>>, never, Kernel> {
  const hosts = Math.max(1, input.budgets?.hosts ?? 4)
  const hostWindow = millisOf(input.budgets?.hostWindow ?? '2 seconds')
  const scanDeadline = input.startedAt + millisOf(input.budgets?.scan ?? '5 seconds')
  const groups = new Map<string, Array<ElsewhereProbeJob>>()
  for (const job of input.jobs) {
    const held = groups.get(job.group)
    if (held === undefined) groups.set(job.group, [job])
    else held.push(job)
  }
  const answered = yield* Ref.make<ReadonlyMap<string, ElsewhereProbe>>(new Map())
  yield* Effect.forEach(
    [...groups.values()],
    jobs =>
      Effect.gen(function* () {
        const hostDeadline = Math.min(input.startedAt + hostWindow, scanDeadline)
        // One host's jobs run one at a time on purpose: two checks against the same host must not overlap or share a
        // window, and a scan serializes a host rather than batching its grants into one call.
        // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop -- serializing one host is the rule
        for (const job of jobs) {
          const remaining = hostDeadline - (yield* Clock.currentTimeMillis)
          if (remaining <= 0) break
          const answer = yield* Effect.timeoutOption(job.check, remaining)
          if (Option.isSome(answer)) yield* Ref.update(answered, seen => new Map(seen).set(job.rowId, answer.value))
        }
      }),
    { concurrency: hosts, discard: true },
  )
  const seen = yield* Ref.get(answered)

  const probes: Record<string, ElsewhereProbe> = {}
  for (const job of input.jobs) probes[job.rowId] = seen.get(job.rowId) ?? { state: 'pending', hint: pendingHint }
  return probes
})
