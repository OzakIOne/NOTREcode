import { agentEvents, agentInterrupt, agentRun, isAgentProgress, turnRunKind, type AgentEvent } from '@maocode/agent-loop/contracts'
import { type KernelShape, type OperationDef, type StreamKind, type UnaryKind } from '@maocode/kernel'
import {
  type PendingApproval,
  type RunEvent,
  type RunState,
  type RunSummary,
  runsApprove,
  runsGet,
  runsList,
  runsReject,
  runsWatch,
  RunStates,
  RunWaits,
} from '@maocode/runs/contracts'
import { type AttachmentInput, type MessagePart, messagesSend } from '@maocode/threads/contracts'
import { Cause, Clock, Deferred, Effect, Fiber, Option, Queue, Ref, Schema, Semaphore, Stream } from 'effect'
import { cliErrors, type CliFailure } from './errors.ts'

/**
 * What a turn reaches operations through: a `Kernel` in this process, or a transport connection to the shared server. It
 * is structural rather than `Pick<KernelShape, …>` because a remote call also fails with `Disconnected`,
 * `Unauthenticated` and `ProtocolError`, which `cliErrors.renderError` already renders as a hint.
 */
export interface ReplCalls {
  readonly invoke: <I, O, E>(operation: OperationDef<I, O, E, UnaryKind>, input: NoInfer<I>) => Effect.Effect<O, unknown, never>
  readonly stream: <I, O, E>(operation: OperationDef<I, O, E, StreamKind>, input: NoInfer<I>) => Stream.Stream<O, unknown>
  readonly invokeEncoded: (operationId: string, input: Schema.Json) => Effect.Effect<unknown, unknown>
  readonly streamEncoded: (operationId: string, input: Schema.Json) => Stream.Stream<unknown, unknown>
}

/**
 * The calls a REPL makes while its runtime is still booting: every one of them starts the boot (`start`, cached, so it
 * runs once) and then waits for the runtime, so the loop that owns them can draw its prompt first and take a keystroke
 * (`commands/repl.ts`). A boot that fails fails the call with the reason the boot gave, so the terminal says what went
 * wrong instead of waiting for a runtime that is not coming.
 *
 * `start` first is what keeps a session that calls before its prompt (`mao "<prompt>"`, `-c`, `--resume <id>`, the picker)
 * off a boot only a prompt would have started: the call would wait on a `Deferred` nothing fills.
 */
export const pendingCalls = (booted: Deferred.Deferred<ReplCalls, CliFailure>, start: Effect.Effect<void>): ReplCalls => {
  const ready = Effect.andThen(start, Deferred.await(booted))
  return {
    invoke: (operation, input) => Effect.flatMap(ready, calls => calls.invoke(operation, input)),
    stream: (operation, input) => Stream.flatMap(Stream.fromEffect(ready), calls => calls.stream(operation, input)),
    invokeEncoded: (operationId, input) => Effect.flatMap(ready, calls => calls.invokeEncoded(operationId, input)),
    streamEncoded: (operationId, input) => Stream.flatMap(Stream.fromEffect(ready), calls => calls.streamEncoded(operationId, input)),
  }
}

/**
 * One event of a turn as the CLI renders it. This is the `stream-json` vocabulary: the wire encoding of `agent.events`
 * plus `runs.watch`, with names close to Claude Code's (`system`, `result`) where they mean the same thing.
 */
export type TurnEvent =
  | { readonly type: 'step_start'; readonly step: number }
  | { readonly type: 'delta'; readonly text: string }
  | { readonly type: 'reasoning_delta'; readonly text: string }
  | { readonly type: 'tool_call'; readonly callId: string; readonly operationId: string; readonly input: Schema.Json | undefined }
  | { readonly type: 'tool_result'; readonly callId: string; readonly isError: boolean }
  | { readonly type: 'approval'; readonly callId: string | null; readonly reason: string }
  | { readonly type: 'compacted'; readonly pruned: number; readonly summarizedThrough: number | null }
  | { readonly type: 'step_finish'; readonly step: number; readonly finishReason: string }
  | { readonly type: 'turn_finish'; readonly stopReason: string }
  | { readonly type: 'steer'; readonly messageId: string; readonly mode: 'next-step' | 'now'; readonly state: 'queued' | 'delivered' | 'applied' }
  | { readonly type: 'run'; readonly state: RunState; readonly reason: string | null }
  | { readonly type: 'run_activity'; readonly name: string; readonly status: string; readonly error: string | null }
  | { readonly type: 'run_compensation'; readonly state: string; readonly steps: number; readonly error: string | null }

export interface Emitted {
  readonly runId: string | null
  readonly event: TurnEvent
}

/**
 * What a parked approval gets: answered now, left parked for someone else (the REPL's `/approve`, another shell), or
 * `elsewhere`: this process keeps driving a live wait (an agent CLI asking mid-turn) while another surface answers it.
 */
type ApprovalAnswer = 'approve' | 'reject' | 'park' | 'elsewhere'

export type Decide<R = never> = (pending: PendingApproval, run: RunSummary) => Effect.Effect<ApprovalAnswer, CliFailure, R>

/** A tool call's input as the stream line carries it: the JSON it is, and nothing when it is not JSON at all. */
const parseToolInput = (value: unknown): Schema.Json | undefined => Option.getOrUndefined(Schema.decodeUnknownOption(Schema.Json)(value))

const fromAgentEvent = (event: AgentEvent): TurnEvent | undefined => {
  switch (event._tag) {
    case 'StepStarted':
      return { type: 'step_start', step: event.step }
    case 'TextDelta':
      return { type: 'delta', text: event.delta }
    case 'ReasoningDelta':
      return { type: 'reasoning_delta', text: event.delta }
    case 'ToolCalled':
      return { type: 'tool_call', callId: event.callId, operationId: event.operationId, input: parseToolInput(event.input) }
    case 'ToolFinished':
      return { type: 'tool_result', callId: event.callId, isError: event.isError }
    case 'ApprovalNeeded':
      return { type: 'approval', callId: event.callId, reason: event.reason }
    case 'Compacted':
      return { type: 'compacted', pruned: event.pruned, summarizedThrough: event.summarizedThrough }
    case 'StepFinished':
      return { type: 'step_finish', step: event.step, finishReason: event.finishReason }
    case 'TurnFinished':
      return { type: 'turn_finish', stopReason: event.stopReason }
    case 'SteerDelivery':
      return { type: 'steer', messageId: event.messageId, mode: event.mode, state: event.state }
  }
}

const fromRunEvent = (entry: RunEvent): TurnEvent | undefined => {
  switch (entry.event._tag) {
    case 'Progress':
      return undefined
    case 'Lifecycle': {
      // An explained wait (a rate limit the run waits out) prints the line every surface draws, and how to end it now.
      const wait = entry.event.state === 'waiting' ? entry.event.pendingWait : null
      const reason = wait?.reason
      if (wait === null || wait === undefined || reason === undefined) return { type: 'run', state: entry.event.state, reason: entry.event.reason }
      const retryNow = reason.retryNow === null ? '' : ` Retry now: mao runs signal --event ${reason.retryNow} --run-id ${entry.runId}`
      return { type: 'run', state: entry.event.state, reason: `${RunWaits.line({ reason, until: wait.until, now: entry.at })}.${retryNow}` }
    }
    case 'Activity':
      return { type: 'run_activity', name: entry.event.name, status: entry.event.status, error: entry.event.error }
    case 'Compensation':
      return { type: 'run_compensation', state: entry.event.state, steps: entry.event.steps, error: entry.event.error }
  }
}

/**
 * Text written to stdout per event, so text mode and the `result` text are the same string by construction: deltas
 * verbatim, one newline closing each step (and the turn) that wrote text.
 */
const makeTranscript = () => {
  let wrote = false
  let all = ''
  let lastStep = ''
  const chunkFor = (event: TurnEvent): string => {
    switch (event.type) {
      case 'step_start':
        lastStep = ''
        return ''
      case 'delta':
        wrote = true
        lastStep += event.text
        return event.text
      case 'tool_call':
      case 'step_finish':
      case 'turn_finish': {
        const closing = wrote ? '\n' : ''
        wrote = false
        return closing
      }
      default:
        return ''
    }
  }
  return {
    /** The stdout chunk for this event; also appended to the transcript. */
    push: (event: TurnEvent) => {
      const chunk = chunkFor(event)
      all += chunk
      return chunk
    },
    text: () => all,
    /** The text of the last step that wrote any: the turn's final answer. */
    finalAnswer: () => lastStep,
  }
}

interface TurnOptions<R> {
  /** A kernel in this process, or the connection a thin REPL holds: the same four call shapes either way. */
  readonly kernel: ReplCalls
  readonly threadId: string
  /**
   * `message`: post it and start the native loop. `answer`: answer the approval a parked run waits for (the REPL's
   * `/approve` and `/reject`) and follow the resumed run the same way. `follow`: a run something else started (a plugin
   * `/` command's answer, `/handoff`), followed like one this turn started.
   */
  readonly start:
    | { readonly _tag: 'message'; readonly parts: ReadonlyArray<MessagePart>; readonly attachments?: ReadonlyArray<AttachmentInput> }
    | { readonly _tag: 'follow'; readonly runId: string }
    | {
        readonly _tag: 'answer'
        readonly runId: string
        readonly answer: 'approve' | 'reject'
        readonly reason: string | undefined
        readonly shown: ShownApproval | undefined
        /** `thread`: the approve also lets that tool run unasked for the rest of the thread (the REPL's `a`). */
        readonly remember?: 'thread' | undefined
      }
  readonly agent: string | undefined
  readonly model: string | undefined
  readonly decide: Decide<R>
  /** Every event in order, with the run it belongs to. */
  readonly emit: (emitted: Emitted) => Effect.Effect<void, never, R>
  /** Fired once the turn's run id is known (the REPL's Ctrl-C needs it before the run settles). */
  readonly onRun?: (runId: string) => Effect.Effect<void, never, R>
}

export interface TurnOutcome {
  readonly run: RunSummary
  readonly steps: number
}

/**
 * Answers parked approvals until the run is terminal or someone chose to leave it parked. `runs.approve`/`runs.reject`
 * drive the resumed run in this process and return once it rests again.
 */
/** The run's journal from the wait `key` on: everything after the entry that parked on it. */
const afterWait = (calls: ReplCalls, runId: string, key: string) =>
  calls
    .stream(runsWatch, { runId })
    .pipe(Stream.dropUntil(entry => entry.event._tag === 'Lifecycle' && entry.event.state === 'waitingApproval' && entry.event.pendingApproval?.key === key))

/** Follows the journal past the answered wait `key` to the run's next rest, then reads the run again. */
const pastWait = (calls: ReplCalls, runId: string, key: string) =>
  Effect.gen(function* () {
    yield* RunStates.untilResting(afterWait(calls, runId, key)).pipe(Effect.mapError(cliErrors.renderError))
    return yield* calls.invoke(runsGet, { runId }).pipe(Effect.mapError(cliErrors.renderError))
  })

/**
 * Completes once the wait `key` moved on without this process (`mao runs approve` in another shell, the web card): a
 * prompt still asking about it is then withdrawn instead of holding the terminal on a question nobody needs answered.
 */
const answeredElsewhere = (calls: ReplCalls, runId: string, key: string) =>
  afterWait(calls, runId, key).pipe(
    Stream.filter(entry => entry.event._tag === 'Lifecycle'),
    Stream.runHead,
    Effect.mapError(cliErrors.renderError),
    Effect.flatMap(moved => (Option.isSome(moved) ? Effect.succeed('elsewhere' as const) : Effect.never)),
  )

const settle = <R>(calls: ReplCalls, runId: string, decide: Decide<R>) =>
  Effect.gen(function* () {
    let run: RunSummary = yield* calls.invoke(runsGet, { runId }).pipe(Effect.mapError(cliErrors.renderError))
    const pastLiveWait = (key: string) => pastWait(calls, runId, key)
    while (run.state === 'waitingApproval' && run.pendingApproval !== null) {
      const pending = run.pendingApproval
      const answer = yield* decide(pending, run).pipe(Effect.raceFirst(answeredElsewhere(calls, runId, pending.key)))
      if (answer === 'park') return run
      // The CLI that asked runs under this process's drive: leaving would end the only process that can hand it the
      // answer, so this one stays until the answer given on another surface moved the run on.
      if (answer === 'elsewhere') {
        run = yield* pastLiveWait(pending.key)
        continue
      }
      const signalled =
        answer === 'approve'
          ? yield* (
              calls
                // Bound to the call `decide` was shown (multiplayer M6).
                .invoke(
                  runsApprove,
                  pending.request === undefined
                    ? { runId: run.runId, approval: pending.key }
                    : { runId: run.runId, approval: pending.key, request: pending.request.digest },
                )
                .pipe(Effect.mapError(cliErrors.renderError))
            )
          : yield* calls
              .invoke(runsReject, { runId: run.runId, approval: pending.key, reason: 'rejected by the operator from the CLI' })
              .pipe(Effect.mapError(cliErrors.renderError))
      run = signalled.run
      // A live wait (an agent CLI asking mid-turn) hands the answer to the drive that asked, which keeps going on its
      // own: follow the journal past the answered wait to the next rest instead of reading a run that has not moved yet.
      if (pending.live === true) run = yield* pastLiveWait(pending.key)
    }
    return run
  })

/** The approval a person was shown: its key and the digest of the call it named. */
export interface ShownApproval {
  readonly key: string
  readonly request: string | undefined
}

/**
 * Answers the approval the run waits for now; `runs.approve` drives the resumed run here until it rests again. An approve
 * binds to the approval shown (multiplayer M6): a run that waits on another call by then refuses it, nothing recorded.
 */
const answer = (
  calls: ReplCalls,
  options: {
    readonly runId: string
    readonly answer: 'approve' | 'reject'
    readonly reason: string | undefined
    readonly shown: ShownApproval | undefined
    readonly remember?: 'thread' | undefined
  },
) =>
  options.answer === 'approve'
    ? calls
        .invoke(runsApprove, {
          runId: options.runId,
          ...(options.shown === undefined ? {} : { approval: options.shown.key }),
          ...(options.shown?.request === undefined ? {} : { request: options.shown.request }),
          ...(options.remember === undefined ? {} : { remember: options.remember }),
        })
        .pipe(Effect.mapError(cliErrors.renderError))
    : calls
        .invoke(runsReject, { runId: options.runId, reason: options.reason ?? 'rejected by the operator from the CLI' })
        .pipe(Effect.mapError(cliErrors.renderError))

/** The journal entry that ended the wait is a park on an approval: the run waits for a person to decide a tool call. */
const isParkedOnApproval = (resting: Option.Option<RunEvent>): boolean =>
  Option.match(resting, {
    onNone: () => false,
    onSome: entry => entry.event._tag === 'Lifecycle' && entry.event.state === 'waitingApproval',
  })

/**
 * After Ctrl-C: `agent.interrupt` ends the turn at its next step boundary (a parked one at once), then wait for that
 * terminal state, so the run never stays `running` behind a closed process. Bounded: a hung driver cannot hold the exit.
 */
const interruptRun = (calls: ReplCalls, runId: string, driver: Fiber.Fiber<unknown, unknown>) =>
  Effect.gen(function* () {
    yield* calls.invoke(agentInterrupt, { runId, reason: 'interrupted from the CLI (Ctrl-C)' }).pipe(Effect.ignore)
    // This process may be the run's driver (`runs.approve` drives the resumed run here): let it reach the boundary where
    // the interrupt cancels the run, instead of killing it mid-step and leaving the run `running` with no driver.
    const terminal = calls.stream(runsWatch, { runId }).pipe(
      Stream.filter(entry => entry.event._tag === 'Lifecycle' && RunStates.isTerminal(entry.event.state)),
      Stream.runHead,
      Effect.ignore,
    )
    yield* Effect.all([terminal, Fiber.await(driver)], { concurrency: 'unbounded', discard: true }).pipe(Effect.timeoutOption('10 seconds'))
    yield* Fiber.interrupt(driver)
  })

/** The failure a truncated turn reports: what stopped, and the command that shows the rest of the transcript. */
const incompleteTurn = (threadId: string, what: string): CliFailure =>
  cliErrors.failure(
    `${what} stopped before the turn finished, so the rest of its output is missing`,
    `Follow the turn again with \`mao threads tail ${threadId}\` to read what it wrote.`,
  )

/**
 * What a follower that stopped before the turn finished means: its output is truncated, so the turn cannot pass for
 * complete. A follower usually ends by being interrupted (Ctrl-C, or the turn's own interrupt once the run rests) and
 * that is not a failure; any other cause — a dropped transport, an undecodable delivery, a defect — is recorded once,
 * and the turn fails with it instead of printing what reached it and exiting 0.
 */
const followerStops = (threadId: string) =>
  Effect.gen(function* () {
    const stopped = yield* Ref.make<Option.Option<CliFailure>>(Option.none())
    /** Completed when a follower stopped, so the turn need not wait out a flush bound nothing can fill. */
    const signalled = yield* Deferred.make<void>()
    return {
      signalled,
      failure: Ref.get(stopped),
      /** The `catchCause` handler: ignores an interrupted follower, records any other cause, first one wins. */
      record: (what: string) => (cause: Cause.Cause<unknown>) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.void
          : Effect.andThen(
              Ref.update(stopped, current => (Option.isSome(current) ? current : Option.some(incompleteTurn(threadId, what)))),
              Deferred.succeed(signalled, undefined).pipe(Effect.asVoid),
            ),
    }
  })

/** How long the run `agent.run` named may take to reach the journal before the turn reports that it never started. */
const runRecordedWithin = '30 seconds'

/**
 * `agent.run` can answer with a run id before the run is journaled (an external CLI turn records its row in a forked
 * start), and `runs.watch` on an id no journal ever records waits forever: a start that died there left the terminal on
 * `[thread …]` with no run, no error and no end (qa 2026-12-11 finding 1). Past the bound, a run `runs.get` cannot find
 * fails the turn with the next step; one that exists but is quiet is waited for as before.
 */
const awaitRecorded = Effect.fn('turn run recorded wait')(function* (calls: ReplCalls, runId: string) {
  const recorded = yield* calls
    .stream(runsWatch, { runId })
    .pipe(Stream.runHead, Effect.mapError(cliErrors.renderError), Effect.timeoutOption(runRecordedWithin))
  if (Option.isSome(recorded)) return
  if (Option.isSome(yield* calls.invoke(runsGet, { runId }).pipe(Effect.option))) return
  return yield* cliErrors.failure(
    `the turn never started: the server accepted the message but recorded no run ${runId.slice(0, 8)} within ${runRecordedWithin}`,
    'Send it again with `NOTRECODE_SHARED_SERVER=off mao repl` to run it in this terminal, and run `mao server restart` so the shared server starts fresh; `mao server status` names its log.',
  )
})

/**
 * One agent turn on a thread: subscribe to its live events first (so no delta is lost), post the message, start the
 * native loop without blocking (`wait: false`, so the run id is known at once and Ctrl-C can interrupt it), follow
 * the run's journal, answer approvals with `decide`, and return the run once it rests.
 */
const runTurn = <R>(options: TurnOptions<R>): Effect.Effect<TurnOutcome, CliFailure, R> =>
  Effect.gen(function* () {
    const calls = options.kernel
    const currentRun = yield* Ref.make<string | null>(null)
    const steps = yield* Ref.make(0)
    const turnFinished = yield* Deferred.make<void>()
    /** One entry per `approval` line rendered, taken by the park it announced. */
    const approvalsRendered = yield* Queue.unbounded<void>()
    const parkRendered = yield* Deferred.make<void>()
    const subscribed = yield* Deferred.make<void>()
    const restingSeen = yield* Queue.unbounded<RunState>()
    const followerDone = yield* Deferred.make<void>()
    const emit = (event: TurnEvent) => Effect.flatMap(Ref.get(currentRun), runId => options.emit({ runId, event }))
    const follower = yield* followerStops(options.threadId)
    /** Waits until the journal follower rendered the resting state the run ended in; a follower that ended is not waited for. */
    const drainFollower = (state: RunState) =>
      Effect.gen(function* () {
        while (true) {
          const seen = yield* Queue.take(restingSeen)
          if (seen === state) return
        }
      }).pipe(Effect.raceFirst(Deferred.await(followerDone)), Effect.timeoutOption('5 seconds'), Effect.asVoid)

    const events = yield* calls.stream(agentEvents, { threadId: options.threadId }).pipe(
      Stream.filter(isAgentProgress),
      Stream.map(delivery => delivery.event),
      Stream.onStart(Deferred.succeed(subscribed, undefined)),
      Stream.runForEach(event =>
        Effect.gen(function* () {
          const mapped = fromAgentEvent(event)
          if (mapped === undefined) return
          if (mapped.type === 'step_finish') yield* Ref.update(steps, count => count + 1)
          yield* options.emit({ runId: event.runId, event: mapped })
          if (mapped.type === 'turn_finish') yield* Deferred.succeed(turnFinished, undefined)
          if (mapped.type === 'approval') yield* Queue.offer(approvalsRendered, undefined)
        }),
      ),
      Effect.catchCause(follower.record('the live event stream')),
      Effect.forkChild({ startImmediately: true }),
    )
    yield* Deferred.await(subscribed)

    const start = options.start
    const opened =
      start._tag !== 'message'
        ? Effect.succeed({ runId: start.runId, launched: false })
        : Effect.gen(function* () {
            const attachments = start.attachments ?? []
            if (start.parts.length > 0 || attachments.length > 0)
              yield* calls
                .invoke(messagesSend, { thread: options.threadId, parts: start.parts, ...(attachments.length === 0 ? {} : { attachments }) })
                .pipe(Effect.mapError(cliErrors.renderError))
            const started = yield* calls
              .invoke(agentRun, {
                threadId: options.threadId,
                wait: false,
                ...(options.agent === undefined ? {} : { agent: options.agent }),
                ...(options.model === undefined ? {} : { model: options.model }),
              })
              .pipe(Effect.mapError(cliErrors.renderError))
            return { runId: started.runId, launched: started.started }
          })
    const { runId, launched } = yield* opened
    yield* Ref.set(currentRun, runId)
    if (options.onRun !== undefined) yield* options.onRun(runId)
    // The wait an answer takes: its journal is followed from past that park, which the terminal already showed (QA
    // 2026-12-12: `[run waitingApproval]` came back after `y`, as if the run still waited).
    const answered =
      start._tag === 'answer'
        ? (start.shown?.key ?? (yield* calls.invoke(runsGet, { runId }).pipe(Effect.mapError(cliErrors.renderError))).pendingApproval?.key)
        : undefined

    const following = yield* (answered === undefined ? calls.stream(runsWatch, { runId }) : afterWait(calls, runId, answered)).pipe(
      Stream.runForEach(entry =>
        Effect.gen(function* () {
          const event = fromRunEvent(entry)
          // The approval line and the park come from two streams (the agent bus, the run's journal) that race to this
          // renderer. A run this turn started publishes `ApprovalNeeded` before it parks, so the park waits (bounded) for
          // that line: the transcript reads tool, approval, park in that order on every machine.
          if (launched && entry.event._tag === 'Lifecycle' && entry.event.state === 'waitingApproval')
            yield* Queue.take(approvalsRendered).pipe(Effect.timeoutOption('5 seconds'))
          if (event !== undefined) yield* emit(event)
          // Offered after the line is rendered, so the driver can tell its renderer caught up with the journal.
          if (entry.event._tag === 'Lifecycle') yield* Queue.offer(restingSeen, entry.event.state)
          if (entry.event._tag === 'Lifecycle' && entry.event.state === 'waitingApproval') yield* Deferred.succeed(parkRendered, undefined)
        }),
      ),
      Effect.catchCause(follower.record("the run's journal")),
      Effect.ensuring(Effect.ignore(Deferred.succeed(followerDone, undefined))),
      Effect.forkChild({ startImmediately: true }),
    )

    // Detached from this fiber's interruption: on Ctrl-C the driver keeps going until `agent.interrupt` ends the run.
    const driver = yield* Effect.gen(function* () {
      if (start._tag === 'answer') {
        yield* answer(calls, { runId, answer: start.answer, reason: start.reason, shown: start.shown, remember: start.remember })
        // A live wait (an agent CLI that asked mid-turn) goes on in the drive that asked, not in `runs.approve`: follow the
        // journal to the turn's next rest, so the answer it writes is printed here (the REPL's `/approve`).
        if (answered !== undefined) yield* pastWait(calls, runId, answered)
      } else {
        if (start._tag === 'message') yield* awaitRecorded(calls, runId)
        const resting = yield* RunStates.untilResting(calls.stream(runsWatch, { runId })).pipe(Effect.mapError(cliErrors.renderError))
        // A run this turn started publishes `ApprovalNeeded` before it parks, so that line and the park are already on
        // their way when the journal reports the park: wait (bounded) until the follower rendered both instead of letting
        // the interrupt below drop them — `decide` may fail at once (a pipe), which skips the drain after the join and
        // would strand the caller's `result` line as the only account of the approval.
        if (launched && isParkedOnApproval(resting))
          yield* Deferred.await(parkRendered).pipe(Effect.raceFirst(Deferred.await(followerDone)), Effect.timeoutOption('5 seconds'))
      }
      const run = yield* settle(calls, runId, options.decide)
      // Both the native loop and an external runtime publish TurnFinished before their run settles, so waiting for it
      // flushes queued deltas and closes the streamed answer's line. Bounded, and cut short by a follower that stopped,
      // since nothing is left to flush.
      if (run.state === 'completed')
        yield* Deferred.await(turnFinished).pipe(Effect.raceFirst(Deferred.await(follower.signalled)), Effect.timeoutOption('5 seconds'))
      return { run, steps: yield* Ref.get(steps) }
    }).pipe(Effect.forkDetach({ startImmediately: true }))
    // The two followers outlive the driver, so drain both on every exit (success, failure, interruption) before returning:
    // a failing `decide` used to fail straight out of the `join`, skipping these interrupts, and the still-subscribed
    // event fiber wrote its pending `approval` line after the caller had printed its `result` line.
    const outcome = yield* Fiber.join(driver).pipe(
      Effect.onInterrupt(() => interruptRun(calls, runId, driver)),
      // Interrupting the follower while it still holds journal events dropped their lines: wait (bounded) until it rendered
      // the resting state the run ended in. A follower that ended on its own is not waited for.
      Effect.tap(outcome => drainFollower(outcome.run.state)),
      Effect.ensuring(Effect.all([Fiber.interrupt(following), Fiber.interrupt(events)], { concurrency: 'unbounded', discard: true })),
    )
    // A follower that stopped before `turn_finish` printed a truncated transcript: the turn says so instead of exiting 0.
    const stopped = yield* follower.failure
    if (Option.isSome(stopped) && !(yield* Deferred.isDone(turnFinished))) return yield* Effect.fail(stopped.value)
    return outcome
  })

/**
 * Numbers events as they are emitted, so `seq` is strictly increasing across the two concurrent sources (agent events, run journal).
 */
const sequencedEmitter = <R>(handle: (emitted: Emitted, seq: number) => Effect.Effect<void, never, R>) =>
  Effect.gen(function* () {
    const seq = yield* Ref.make(0)
    const lock = yield* Semaphore.make(1)
    const next = Ref.updateAndGet(seq, value => value + 1)
    return {
      emit: (emitted: Emitted) => lock.withPermit(Effect.flatMap(next, value => handle(emitted, value))),
      /** A seq for a line written outside `emit` (the final `result`), still after every emitted event. */
      next: lock.withPermit(next),
    }
  })

/**
 * A turn this CLI did not start: follow the progress another process is streaming, from the last `cursor` this client
 * saw. `after` is the durable bus offset a delivery carried, so a client that reconnects gets what it missed once and
 * then the turn live, from any process on the home (`plans/05-execution-durability.md`). Watching is read-only: the
 * driver that holds the run's lease keeps it, and this client's exit cancels nothing.
 *
 * The run's journal is what ends the follow, not the event stream: the journal keeps its past, so a turn that finished
 * between the caller's `runs.list` and this subscription still reports the terminal state it reached instead of waiting
 * for events that will never arrive again, and a turn an external runtime drove — which publishes no `agent.events` at
 * all — ends the same way.
 */
const attachTurn = <R>(options: {
  readonly kernel: ReplCalls
  readonly threadId: string
  /** The turn's run: its journal reaching a terminal state is the follow's end. */
  readonly runId: string
  readonly after: number | undefined
  readonly emit: (emitted: Emitted) => Effect.Effect<void, never, R>
}) =>
  Effect.gen(function* () {
    const cursor = yield* Ref.make<number | undefined>(options.after)
    const flushed = yield* Deferred.make<void>()
    const follower = yield* followerStops(options.threadId)
    const events = yield* options.kernel
      .stream(agentEvents, options.after === undefined ? { threadId: options.threadId } : { threadId: options.threadId, after: options.after })
      .pipe(
        Stream.filter(isAgentProgress),
        Stream.runForEach(delivery =>
          Effect.gen(function* () {
            yield* Ref.set(cursor, delivery.cursor)
            const mapped = fromAgentEvent(delivery.event)
            if (mapped === undefined) return
            yield* options.emit({ runId: delivery.event.runId, event: mapped })
            if (mapped.type === 'turn_finish') yield* Deferred.succeed(flushed, undefined)
          }),
        ),
        Effect.catchCause(follower.record('the live event stream')),
        Effect.forkChild({ startImmediately: true }),
      )
    const ended = yield* options.kernel.stream(runsWatch, { runId: options.runId }).pipe(
      Stream.filter(entry => entry.event._tag === 'Lifecycle' && RunStates.isTerminal(entry.event.state)),
      Stream.runHead,
      Effect.map(head =>
        Option.flatMap(head, entry =>
          entry.event._tag === 'Lifecycle' ? Option.some({ state: entry.event.state, reason: entry.event.reason }) : Option.none(),
        ),
      ),
    )
    // Every agent runtime publishes `TurnFinished` before its run settles, so waiting for that delivery (bounded) flushes
    // the deltas the journal's terminal state overtook; a failed or cancelled run publishes none, so the bound is the whole
    // wait, cut short by a follower that stopped, since no delivery is coming to flush.
    yield* Deferred.await(flushed).pipe(Effect.raceFirst(Deferred.await(follower.signalled)), Effect.timeoutOption('5 seconds'))
    yield* Fiber.interrupt(events)
    const lastSeen = yield* Ref.get(cursor)
    // A follower that stopped before `turn_finish` delivered a truncated transcript: the follow says so instead of
    // returning the last cursor it happened to read.
    const stopped = yield* follower.failure
    if (Option.isSome(stopped) && !(yield* Deferred.isDone(flushed))) return yield* Effect.fail(stopped.value)
    return yield* Option.match(ended, {
      onNone: () =>
        cliErrors.failure(
          `the journal of run ${options.runId} ended without a terminal state`,
          `Inspect it with \`mao runs show ${options.runId}\`, and continue it with \`mao runs resume ${options.runId}\` once the cause is fixed.`,
          'not_found',
        ),
      onSome: ending => Effect.succeed({ cursor: lastSeen, state: ending.state, reason: ending.reason }),
    })
  })

/** What `-p` reads of `agent.children`, called by id so the CLI works with the delegation plugin off. */
const decodeChildren = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ threadId: Schema.String, runId: Schema.String, state: Schema.String, reported: Schema.Boolean })),
)

/** How long a child that ended may stay unreported before `-p` stops waiting for its report (a trigger that never fired). */
const reportGraceMillis = 30_000

const pollEvery = '500 millis'

const childrenOf = (kernel: KernelShape, threadId: string) =>
  kernel.invokeEncoded('agent.children', { threadId }).pipe(Effect.flatMap(decodeChildren), Effect.option)

const runsOf = (kernel: KernelShape, threadId: string) => kernel.invoke(runsList, { threadId, limit: 50 }).pipe(Effect.orElseSucceed(() => []))

/**
 * Whether the subagent tree under `threadId` still works: a run of one of its threads is neither terminal nor parked, or
 * a child ended and its report to its coordinator has not landed yet (within the grace window). Untraced: it is polled
 * every half second while the subagents work, and the wait itself carries the span.
 */
const treeBusy: (input: { readonly kernel: KernelShape; readonly threadId: string; readonly now: number }) => Effect.Effect<boolean> = Effect.fnUntraced(
  function* (input) {
    const children = Option.getOrElse(yield* childrenOf(input.kernel, input.threadId), () => [])
    for (const child of children) {
      const runs = yield* runsOf(input.kernel, child.threadId)
      if (runs.some(run => !RunStates.isResting(run.state))) return true
      const own = runs.find(run => run.runId === child.runId)
      if (!child.reported && own !== undefined && RunStates.isTerminal(own.state) && input.now - own.updatedAt < reportGraceMillis) return true
      if (yield* treeBusy({ kernel: input.kernel, threadId: child.threadId, now: input.now })) return true
    }
    return false
  },
)

/**
 * A headless turn that delegated ends before its subagents do; exiting then would strand them half-run in this process.
 * This waits until the subagent tree under the thread is quiet, following every turn its reports wake on the coordinator
 * thread (`follow` streams it like the first one), and answers the last coordinator run, or none when nothing woke it.
 * The reports are trigger fires, so the process supervises the triggers while it waits (`supervise`), as the REPL does.
 */
const awaitDelegated = <R>(options: {
  readonly kernel: KernelShape
  readonly threadId: string
  readonly firstRunId: string
  readonly follow: (runId: string) => Effect.Effect<void, never, R>
  readonly supervise: Effect.Effect<void, never, R>
}): Effect.Effect<Option.Option<RunSummary>, never, R> =>
  Effect.gen(function* () {
    const children = yield* childrenOf(options.kernel, options.threadId)
    if (Option.isNone(children) || children.value.length === 0) return Option.none()
    yield* Effect.forkScoped(options.supervise)
    const seen = new Set([options.firstRunId])
    let last: Option.Option<RunSummary> = Option.none()
    // A report marks its children reported and then starts the wake turn: one quiet look can fall between the two.
    let quiet = 0
    // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop -- one wake turn at a time, in order
    for (;;) {
      const woken = (yield* runsOf(options.kernel, options.threadId))
        .filter(run => run.kind === turnRunKind && !seen.has(run.runId))
        .sort((left, right) => left.createdAt - right.createdAt)[0]
      if (woken !== undefined) {
        seen.add(woken.runId)
        quiet = 0
        yield* options.follow(woken.runId)
        last = Option.fromUndefinedOr((yield* runsOf(options.kernel, options.threadId)).find(run => run.runId === woken.runId))
        continue
      }
      quiet = (yield* treeBusy({ kernel: options.kernel, threadId: options.threadId, now: yield* Clock.currentTimeMillis })) ? 0 : quiet + 1
      if (quiet >= 2) return last
      yield* Effect.sleep(pollEvery)
    }
  }).pipe(Effect.scoped, Effect.withSpan('headless delegated wait', { attributes: { thread: options.threadId } }))

/** The native loop's turn, or a CLI runtime's (`agent.external.claude-code`). */
const isTurnKind = (kind: string) => kind === turnRunKind || kind.startsWith('agent.external.')

/**
 * The next turn of a thread after `after`: the run a queued steer starts once that turn completes (a CLI runtime queues
 * a message it cannot read mid-turn and sends it as the next turn). Watches from now, so the caller starts it before
 * `after` ends; none when the journal closes first.
 */
const nextRun = (options: { readonly kernel: ReplCalls; readonly threadId: string; readonly after: string }): Effect.Effect<Option.Option<string>> =>
  options.kernel.stream(runsWatch, { fromNow: true }).pipe(
    Stream.filter(entry => entry.runId !== options.after && entry.event._tag === 'Lifecycle'),
    Stream.filterEffect(entry =>
      options.kernel.invoke(runsGet, { runId: entry.runId }).pipe(
        Effect.map(run => run.threadId === options.threadId && isTurnKind(run.kind)),
        Effect.orElseSucceed(() => false),
      ),
    ),
    Stream.map(entry => entry.runId),
    Stream.runHead,
    Effect.orElseSucceed(() => Option.none<string>()),
  )

/** One agent turn as the CLI drives it: run it, follow one it did not start, wait for the subagents it delegated to, find the turn a queued steer starts, build its stdout transcript, number its events. */
export const turns = { run: runTurn, attach: attachTurn, awaitDelegated, nextRun, transcript: makeTranscript, sequencedEmitter }
