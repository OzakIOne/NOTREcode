import { Command, Component, Subscription, UiSchema } from '@effect/ui'
import type { Html } from '@effect/ui/html'
import { agentInterrupt } from '@maocode/agent-loop/contracts'
import { PendingApproval, PendingWait, RunEvent, runsApprove, runsReject, runsRetry, runsSignal, runsWatch } from '@maocode/runs/contracts'
import { Effect, Layer, Option, Queue, Schema, Stream } from 'effect'
import { explainError } from '../../errors.ts'
import { scopedId } from '../../id-scope.ts'
import { KernelClient } from '../../kernel-client.ts'
import { makeKeptStreams } from '../../kept-streams.ts'
import type { RunControlEvents } from '../../views/run-control-component.ts'
import { composerRequest } from '../../views/composer-requests.ts'
import { Decided, type DeclaredAnswer, type RunControlCall, runControlChannels, WaitingQuestion } from '../../views/run-control-facts.ts'
import { pageCommandId } from '../../ui-control/palette-command.ts'
import { pageApprovalViews } from '@maocode/web-plugin/approval-views'

/** Loaded with the first panel that draws it, as the islands were: the page's entry carries none of them. */
const RunControl = Component.lazy('RunControl', () => import('../../views/run-control-component.ts').then(module => module.RunControl))

/**
 * The run control as a part of the Effect UI shell (`plans/30-effect-ui.md` §6): the run's state and the
 * approval it waits on, from `runs.watch`, and the answer the card reports. The page's commands and the ui-control
 * snapshot read this Model, so it stays in the shell's composed Model; the card itself is `run-control-component.ts`.
 */
export const RunControlModel = Schema.Struct({
  runId: Schema.String,
  state: Schema.String,
  reason: Schema.String,
  pendingApproval: Schema.NullOr(PendingApproval),
  /** The explained wait the run rests in (a rate limit's countdown, a parked retry): the card draws its line, Retry now and Stop. */
  pendingWait: Schema.NullOr(PendingWait),
  /** An answer is on its way: both buttons wait for it. */
  answering: Schema.Boolean,
  /** The approval a lost race answered: the winning kind and the name it resolved to, until the run says something new. */
  decided: Decided,
  /** What a failed answer said, in the page's words (`explainError`). */
  error: Schema.String,
  /** The wire tag behind `error`, drawn as `data-error-tag`; empty when nothing failed. */
  errorTag: Schema.String,
  /** The open question the run waits on (`ApprovalView.question`), read once per wait; null otherwise. */
  question: Schema.NullOr(WaitingQuestion),
  /** The wait whose question was asked for: each question wait is read once, whichever of its event or its views came last. */
  questionReadFor: Schema.String,
  /**
   * The question wait this page answered: the run still rests on it until its driver hears the answer, but the header,
   * the composer, the tab and the context column stop asking at once.
   */
  answeredWait: Schema.String,
  /** What this page answered that wait with ("Concise"), for the record the transcript keeps once the run moves on. */
  answeredWith: Schema.String,
})
export type RunControlModel = typeof RunControlModel.Type

export const RunControlMessage = UiSchema.TaggedEnum({
  ReceivedRunEvent: { event: RunEvent },
  Approve: {},
  /** "Allow for this thread": approves and lets the same tool run unasked in this thread's later turns (D49). */
  ApproveForThread: {},
  Reject: {},
  /** Retry on the failed run's line, or `page.run.retry`: `runs.retry` runs the turn again from its journal. */
  Retry: {},
  Answered: { state: Schema.String, decided: Decided },
  /** `participants.resolve` named the participant who answered: the receipt reads the name, not the id. */
  NamedDecider: { by: Schema.String, name: Schema.String },
  /** `runs.retry` answered: the run is live again, so the failure line goes and the thread works. */
  Retried: { runId: Schema.String, state: Schema.String },
  /** Retry now on a waiting run's line, or `page.run.resume`: ends the wait at once (`runs.signal` on the wait's event). */
  RetryNow: {},
  /** Stop on a waiting run's line: the run is cancelled (`agent.interrupt`), as the composer's Stop does. */
  Stop: {},
  /**
   * An answer the waiting tool declares (`ApprovalView`): a page command opens what it names, an operation (Skip's
   * `runs.approve`) is sent and the run's own events move the card.
   */
  RanDeclared: { command: Schema.String, input: Schema.Record(Schema.String, Schema.Json) },
  /** The approval views may have changed: a question wait drawn before its plugin's views loaded is read now. */
  ApprovalViewsChanged: {},
  /** `questions.list` answered for the question wait: the question it asked, or null when none matches. */
  ReadQuestion: { approval: Schema.String, question: Schema.NullOr(WaitingQuestion) },
  /** The person answered the question in the card: `questions.answer`, and the run's own events move the card. */
  AnswerQuestion: { selected: Schema.Array(Schema.String), custom: Schema.String, threadId: Schema.String },
  /** The signal or the stop was delivered; the run's own events move the line. */
  Delivered: {},
  /** `questions.answer` took the answer to the question this wait asked. */
  AnsweredQuestion: { approval: Schema.String, answer: Schema.String },
  Failed: { message: Schema.String, tag: Schema.String },
})
export type RunControlMessage = typeof RunControlMessage.Type

/** The card draws the words and carries the wire tag as data (`errors.ts`): the tag is not part of the sentence. */
const failed = (error: unknown): RunControlMessage => {
  const said = explainError(error)
  return RunControlMessage.Failed({ message: said.text, tag: said.tag })
}

/** The fields of a `participants.resolve` answer this line needs: the id and its display name. */
const ResolvedNames = Schema.Struct({ profiles: Schema.Array(Schema.Struct({ participant: Schema.String, name: Schema.String })) })

/** A participant's display name: `participants.resolve`, falling back to the id when the plugin is off or refuses. */
const nameOf = (client: KernelClient['Service'], participant: string) =>
  client.invokeById('participants.resolve', { ids: [participant] }).pipe(
    Effect.map(answer =>
      Option.match(Schema.decodeUnknownOption(ResolvedNames)(answer), {
        onNone: () => participant,
        onSome: ({ profiles }) => profiles.find(profile => profile.participant === participant)?.name ?? participant,
      }),
    ),
    Effect.match({ onFailure: () => participant, onSuccess: name => name }),
  )

/** What `runs.approve` is sent: bound to the request the card showed (M6), and remembered for the thread when asked (D49). */
const approveInput = (answer: { readonly runId: string; readonly approval: string; readonly request: string | null; readonly remember: boolean }) => {
  const bound =
    answer.request === null ? { runId: answer.runId, approval: answer.approval } : { runId: answer.runId, approval: answer.approval, request: answer.request }
  return answer.remember ? { ...bound, remember: 'thread' as const } : bound
}

class AnswerApproval extends Command.Service<AnswerApproval>()('AnswerApproval', {
  /** `request`: the digest of the call the card showed (M6), so the approval holds for that call only; `null` binds nothing. */
  args: {
    runId: Schema.String,
    approval: Schema.String,
    approve: Schema.Boolean,
    request: Schema.NullOr(Schema.String),
    /** "Allow for this thread" (D49). */
    remember: Schema.Boolean,
  },
  success: RunControlMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ runId, approval, approve, request, remember }) =>
        (approve
          ? client.invoke(runsApprove, approveInput({ runId, approval, request, remember }))
          : client.invoke(runsReject, { runId, approval, reason: 'rejected in the web UI' })
        ).pipe(
          Effect.flatMap(result => {
            const decision = result.decision
            return result.recorded || decision === null
              ? Effect.succeed(RunControlMessage.Answered({ state: result.run.state, decided: null }))
              : nameOf(client, decision.by).pipe(
                  Effect.map(name => RunControlMessage.Answered({ state: result.run.state, decided: { kind: decision.kind, name, race: true } })),
                )
          }),
          // The call changed after the card drew it: the words the phone card uses (multiplayer §8.8), not the server's.
          Effect.catchTag('ApprovalChanged', () => Effect.succeed(RunControlMessage.Failed({ message: 'Changed, review again', tag: 'ApprovalChanged' }))),
          Effect.catch(error => Effect.succeed(failed(error))),
        )
    }),
  )
}

/** The name behind the participant a lifecycle event says answered the approval. */
class NameDecider extends Command.Service<NameDecider>()('NameDecider', { args: { by: Schema.String }, success: RunControlMessage }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ by }) => Effect.map(nameOf(client, by), name => RunControlMessage.NamedDecider({ by, name }))
    }),
  )
}

/** Committed steps are kept: only the step that failed runs again, so a retry repeats no tool call. */
class RetryRun extends Command.Service<RetryRun>()('RetryRun', { args: { runId: Schema.String }, success: RunControlMessage }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ runId }) =>
        client.invoke(runsRetry, { runId }).pipe(
          Effect.map(run => RunControlMessage.Retried({ runId, state: run.state })),
          Effect.catch(error => Effect.succeed(failed(error))),
        )
    }),
  )
}

/** Ends a run's wait at once: the event its reason names (`WaitReason.retryNow`), delivered to this run only. */
class SignalRun extends Command.Service<SignalRun>()('SignalRun', { args: { runId: Schema.String, event: Schema.String }, success: RunControlMessage }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ runId, event }) =>
        client.invoke(runsSignal, { runId, event }).pipe(
          Effect.as(RunControlMessage.Delivered()),
          Effect.catch(error => Effect.succeed(failed(error))),
        )
    }),
  )
}

/** Stops a waiting run as the composer's Stop does: `agent.interrupt`, which cancels a parked run at once. */
class StopRun extends Command.Service<StopRun>()('StopRun', { args: { runId: Schema.String }, success: RunControlMessage }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ runId }) =>
        client.invoke(agentInterrupt, { runId }).pipe(
          Effect.as(RunControlMessage.Delivered()),
          Effect.catch(error => Effect.succeed(failed(error))),
        )
    }),
  )
}

/** A declared answer's operation, by id: what it runs is the plugin's data, decoded by that operation on the server. */
class InvokeDeclared extends Command.Service<InvokeDeclared>()('InvokeDeclared', {
  args: { operation: Schema.String, input: Schema.Record(Schema.String, Schema.Json) },
  success: RunControlMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ operation, input }) =>
        client.invokeById(operation, input).pipe(
          Effect.as(RunControlMessage.Delivered()),
          Effect.catch(error => Effect.succeed(failed(error))),
        )
    }),
  )
}

/** A declared answer's page command, run as a palette row runs one (`page.panel.open` on the thread's questions). */
const RunDeclaredPage = Command.make(
  'RunDeclaredPage',
  { args: { command: Schema.String, input: Schema.Record(Schema.String, Schema.Json) } },
  ({ command, input }) =>
    Effect.sync(() => {
      composerRequest({ _tag: 'RunPage', command: { id: pageCommandId(command.replace(/^page\./u, '')), input } })
      return RunControlMessage.Delivered()
    }),
)

/**
 * The open question a run parked with, among its own thread's, newest first as `questions.list` lists them; null when
 * the questions plugin is off or nothing matches, and the card keeps its declared answers. The reading carries the wait
 * it was made for (`approval`), and is loaded with the first question wait.
 */
class ReadWaitingQuestion extends Command.Service<ReadWaitingQuestion>()('ReadWaitingQuestion', {
  args: { runId: Schema.String, approval: Schema.String, reason: Schema.String, agent: Schema.String },
  success: RunControlMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ runId, approval, reason, agent }) =>
        Effect.gen(function* () {
          const module = yield* Effect.promise(() => import('../../views/waiting-question.ts'))
          const threadId = module.threadOfRun({ answer: yield* client.invokeById('runs.get', { runId }) })
          if (threadId === null) return RunControlMessage.ReadQuestion({ approval, question: null })
          const answer = yield* client.invokeById('questions.list', { threadId, status: 'open' })
          return RunControlMessage.ReadQuestion({ approval, question: module.waitingQuestionOf({ answer, reason, agent }) })
        }).pipe(Effect.orElseSucceed(() => RunControlMessage.ReadQuestion({ approval, question: null })))
    }),
  )
}

/** The person's answer, through the same `questions.answer` the Questions panel and `mao questions answer` call. */
class AnswerWaitingQuestion extends Command.Service<AnswerWaitingQuestion>()('AnswerWaitingQuestion', {
  args: { id: Schema.String, approval: Schema.String, threadId: Schema.String, selected: Schema.Array(Schema.String), custom: Schema.String },
  success: RunControlMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ id, approval, threadId, selected, custom }) =>
        client.invokeById('questions.answer', custom.trim() === '' ? { id, selected } : { id, selected, custom: custom.trim() }).pipe(
          // The sidebar leaves "Needs you" with the header, not when the run's driver hears the answer.
          Effect.tap(() =>
            threadId === '' ? Effect.void : Effect.promise(() => import('../turn-steps.ts')).pipe(Effect.map(module => module.TurnSteps.answered(threadId))),
          ),
          Effect.as(RunControlMessage.AnsweredQuestion({ approval, answer: [...selected, custom.trim()].filter(part => part !== '').join(', ') })),
          Effect.catch(error => Effect.succeed(failed(error))),
        )
    }),
  )
}

/** The run waits on a question it asked (`ApprovalView.question`): every surface says "Needs your answer". */
/** The run rests on a wait whose approval view asks a question, answered or not. */
const parkedOnQuestion = (model: RunControlModel): boolean =>
  model.state === 'waitingApproval' && model.pendingApproval !== null && pageApprovalViews.asksQuestion(model.pendingApproval.request?.tool)

/** The run waits on the person's answer: parked on a question this page has not answered yet. */
const waitsOnAnswer = (model: RunControlModel): boolean => parkedOnQuestion(model) && model.answeredWait !== model.pendingApproval?.key

interface RunControlStep {
  readonly model: RunControlModel
  readonly commands: ReadonlyArray<
    Command.Command<
      RunControlMessage,
      AnswerApproval | RetryRun | NameDecider | SignalRun | StopRun | InvokeDeclared | ReadWaitingQuestion | AnswerWaitingQuestion
    >
  >
}

const init = (runId: string): RunControlModel => ({
  runId,
  state: '',
  reason: '',
  pendingApproval: null,
  pendingWait: null,
  answering: false,
  decided: null,
  error: '',
  errorTag: '',
  question: null,
  questionReadFor: '',
  answeredWait: '',
  answeredWith: '',
})

/** Reads the question the run waits on, once per wait, as soon as both the wait and its declared views are known. */
const readQuestion = (model: RunControlModel): RunControlStep =>
  model.pendingApproval === null || model.questionReadFor === model.pendingApproval.key || !parkedOnQuestion(model)
    ? { model, commands: [] }
    : {
        model: { ...model, questionReadFor: model.pendingApproval.key },
        commands: [
          ReadWaitingQuestion.make({
            runId: model.runId,
            approval: model.pendingApproval.key,
            reason: model.pendingApproval.reason,
            agent: model.pendingApproval.request?.agent ?? '',
          }),
        ],
      }

const answer = (model: RunControlModel, approve: boolean, remember = false): RunControlStep =>
  model.pendingApproval === null || model.answering
    ? { model, commands: [] }
    : {
        model: { ...model, answering: true },
        commands: [
          AnswerApproval.make({
            runId: model.runId,
            approval: model.pendingApproval.key,
            approve,
            request: approve ? (model.pendingApproval.request?.digest ?? null) : null,
            remember: approve && remember,
          }),
        ],
      }

const update = (model: RunControlModel, message: RunControlMessage): RunControlStep => {
  switch (message._tag) {
    case 'ReceivedRunEvent': {
      const event = message.event.event
      if (event._tag !== 'Lifecycle') return { model, commands: [] }
      const moved = {
        ...model,
        state: event.state,
        reason: event.reason ?? '',
        pendingApproval: event.pendingApproval,
        pendingWait: event.state === 'waiting' ? (event.pendingWait ?? null) : null,
        answering: event.state === 'waiting' || event.state === model.state ? model.answering : false,
        question: event.pendingApproval !== null && event.pendingApproval.key === model.pendingApproval?.key ? model.question : null,
      }
      // A new question wait: read the question it asked once, so the card offers its choices in place.
      const read = readQuestion(moved)
      // Everyone's receipt (Slack's "Approved by @x" in place of the buttons): it stays after the turn ends, until
      // another approval waits.
      if (event.answered !== undefined) {
        // A question wait reads as answered or skipped, never "Approved by question": the question surface that settled
        // it (`by: 'question'`) is no person to name.
        const asked = parkedOnQuestion(model)
        const byQuestion = asked && event.answered.by === 'question'
        const kind: 'approve' | 'reject' | 'answer' | 'skip' = !asked || event.answered.kind === 'reject' ? event.answered.kind : byQuestion ? 'answer' : 'skip'
        // The transcript keeps what was asked and what this page answered (GitHub's "approved these changes" record).
        // The run may hear the answer before `questions.answer` returns here: an answer still on its way is this page's too.
        const mine = byQuestion && model.answeredWith !== '' && (model.answering || model.answeredWait === model.pendingApproval?.key)
        const decided = { kind, name: mine ? 'You' : byQuestion ? '' : event.answered.by, race: false }
        const record = { question: model.question?.text ?? '', answer: mine ? model.answeredWith : '', at: message.event.at }
        return {
          model: { ...read.model, decided: asked ? { ...decided, ...record } : decided },
          commands: byQuestion ? read.commands : [NameDecider.make({ by: event.answered.by }), ...read.commands],
        }
      }
      return { model: { ...read.model, decided: event.pendingApproval === null ? model.decided : null }, commands: read.commands }
    }
    case 'ApprovalViewsChanged': {
      return readQuestion(model)
    }
    case 'NamedDecider':
      return model.decided !== null && model.decided.name === message.by
        ? { model: { ...model, decided: { ...model.decided, name: message.name } }, commands: [] }
        : { model, commands: [] }
    case 'Approve':
      return answer(model, true)
    case 'ApproveForThread':
      return answer(model, true, true)
    case 'Reject':
      return answer(model, false)
    case 'Retry':
      return model.state !== 'failed' || model.answering || model.runId === ''
        ? { model, commands: [] }
        : { model: { ...model, answering: true, error: '', errorTag: '' }, commands: [RetryRun.make({ runId: model.runId })] }
    case 'Answered':
      return {
        model: { ...model, state: message.state, pendingApproval: null, answering: false, decided: message.decided ?? model.decided, error: '', errorTag: '' },
        commands: [],
      }
    case 'Retried':
      return { model: { ...model, state: message.state, reason: '', answering: false, decided: null, error: '', errorTag: '' }, commands: [] }
    case 'RetryNow': {
      const event = model.pendingWait?.reason?.retryNow ?? null
      return event === null || model.answering || model.runId === ''
        ? { model, commands: [] }
        : { model: { ...model, answering: true, error: '', errorTag: '' }, commands: [SignalRun.make({ runId: model.runId, event })] }
    }
    case 'Stop':
      return model.pendingWait === null || model.answering || model.runId === ''
        ? { model, commands: [] }
        : { model: { ...model, answering: true, error: '', errorTag: '' }, commands: [StopRun.make({ runId: model.runId })] }
    case 'RanDeclared':
      if (model.pendingApproval === null || model.answering) return { model, commands: [] }
      return message.command.startsWith('page.')
        ? { model, commands: [RunDeclaredPage.make({ command: message.command, input: message.input })] }
        : {
            model: { ...model, answering: true, error: '', errorTag: '' },
            commands: [InvokeDeclared.make({ operation: message.command, input: message.input })],
          }
    case 'ReadQuestion':
      // A read for a wait that already moved on (answered, or the next question) is dropped.
      return { model: { ...model, question: model.pendingApproval?.key === message.approval ? message.question : null }, commands: [] }
    case 'AnswerQuestion':
      if (model.question === null || model.answering) return { model, commands: [] }
      return {
        model: {
          ...model,
          answering: true,
          answeredWith: [...message.selected, message.custom.trim()].filter(part => part !== '').join(', '),
          error: '',
          errorTag: '',
        },
        commands: [
          AnswerWaitingQuestion.make({
            id: model.question.id,
            approval: model.pendingApproval?.key ?? '',
            threadId: message.threadId,
            selected: message.selected,
            custom: message.custom,
          }),
        ],
      }
    case 'Delivered':
      return { model: { ...model, answering: false }, commands: [] }
    case 'AnsweredQuestion':
      return { model: { ...model, answering: false, answeredWait: message.approval, answeredWith: message.answer }, commands: [] }
    case 'Failed':
      return { model: { ...model, answering: false, error: message.message, errorTag: message.tag }, commands: [] }
  }
}

/** This tab's stream outlives the shell's Subscription restarts (`kept-streams.ts`, plans/17 WB5). */
const liveStreams = makeKeptStreams<RunControlMessage>({ grace: '5 seconds' })

const watchRun = (runId: string): Stream.Stream<RunControlMessage, never, KernelClient> =>
  liveStreams.stream(
    `run:${runId}`,
    Stream.unwrap(KernelClient.use(client => Effect.succeed(client.stream(runsWatch, { runId })))).pipe(
      Stream.map(event => RunControlMessage.ReceivedRunEvent({ event })),
      Stream.catch(error => Stream.make(failed(error))),
    ),
  )

/** One element on start (the views may have loaded before the subscription did), then one per change. */
const approvalViewChanges: Stream.Stream<RunControlMessage> = Stream.callback<RunControlMessage>(queue =>
  Effect.acquireRelease(
    Effect.sync(() => {
      Queue.offerUnsafe(queue, RunControlMessage.ApprovalViewsChanged())
      return pageApprovalViews.subscribe(() => void Queue.offerUnsafe(queue, RunControlMessage.ApprovalViewsChanged()))
    }),
    stop => Effect.sync(stop),
  ),
)

/** `prefix` keeps two panels' keys apart in one shell instance (a key may appear once per instance). */
const subscriptions = <M>(
  model: RunControlModel,
  wrap: (message: RunControlMessage) => M,
  prefix = '',
): ReadonlyArray<Subscription.Subscription<M, KernelClient>> =>
  model.runId === ''
    ? []
    : [
        Subscription.make(`${prefix}runs`, model.runId, runId => watchRun(runId).pipe(Stream.map(wrap))),
        // Only while a wait's question is unread: the views a plugin declares can load after the run's event.
        ...(model.pendingApproval === null || model.questionReadFor === model.pendingApproval.key
          ? []
          : [Subscription.make(`${prefix}approval-views`, model.pendingApproval.key, () => approvalViewChanges.pipe(Stream.map(wrap)))]),
      ]

interface RunControlInputs<M> {
  /** The call the run is parked on, read from the thread view; absent until its event arrives. */
  readonly call: RunControlCall | null
  /** The layout's panel id: the card's facts travel on this tab's own channel. */
  readonly panel: string
  /** The person holds the thread's `approve` right; false draws the parked call without its answers. */
  readonly mayDecide: boolean
  /** The thread the run is on: a declared answer's `$threadId`. */
  readonly threadId: string
  readonly wrap: (message: RunControlMessage) => M
}

const answerOf = (event: typeof RunControlEvents.Type, declared: ReadonlyArray<DeclaredAnswer> | null, threadId: string): RunControlMessage | undefined => {
  switch (event._tag) {
    case 'AnsweredQuestion':
      return RunControlMessage.AnswerQuestion({ selected: event.selected, custom: event.custom, threadId })
    case 'Declared': {
      const pressed = declared?.[event.index]
      return pressed === undefined ? undefined : RunControlMessage.RanDeclared({ command: pressed.command, input: pressed.input })
    }
    case 'Approve':
      return RunControlMessage.Approve()
    case 'ApproveForThread':
      return RunControlMessage.ApproveForThread()
    case 'Reject':
      return RunControlMessage.Reject()
    case 'Retry':
      return RunControlMessage.Retry()
    case 'RetryNow':
      return RunControlMessage.RetryNow()
    case 'Stop':
      return RunControlMessage.Stop()
  }
}

/** The card's host: this draw's run, published on the tab's channel the card reads (`run-control-facts.ts`). */
const view = <M>(h: Html.H<M>, model: RunControlModel, inputs: RunControlInputs<M>) => {
  const declared =
    model.pendingApproval === null
      ? null
      : (pageApprovalViews.buttons({ tool: model.pendingApproval.request?.tool, runId: model.runId, threadId: inputs.threadId })?.map(button => ({
          label: button.label,
          command: button.command,
          input: button.input,
          primary: button.primary,
          quiet: button.quiet,
          hint: button.hint ?? '',
          formLabel: button.formLabel ?? '',
        })) ?? null)
  runControlChannels.of(inputs.panel).publish({
    scope: scopedId('').replace(/^--/u, ''),
    state: model.state,
    reason: model.reason,
    pendingApproval: model.pendingApproval,
    pendingWait: model.pendingWait,
    decided: model.decided,
    call: inputs.call,
    answering: model.answering,
    error: model.error,
    mayDecide: inputs.mayDecide,
    declared,
    asksQuestion: parkedOnQuestion(model),
    question: model.question,
  })
  return h.div
    .key(`run-control:${inputs.panel}`)
    .attr('data-run-control-island', '')
    .attr('data-error-tag', model.errorTag)
    .children(
      RunControl(h, {
        key: `run-control:${inputs.panel}`,
        props: { panel: inputs.panel },
        onEmit: event => {
          const message = answerOf(event, declared, inputs.threadId)
          return message === undefined ? undefined : inputs.wrap(message)
        },
      }),
    )
}

/** The run control part: what the shell root calls for each thread panel. */
export class RunControlPart {
  /** What the run control's Command needs: the page's connection. */
  static readonly layer = Layer.mergeAll(
    AnswerApproval.layer,
    RetryRun.layer,
    NameDecider.layer,
    SignalRun.layer,
    StopRun.layer,
    InvokeDeclared.layer,
    ReadWaitingQuestion.layer,
    AnswerWaitingQuestion.layer,
  )
  static readonly waitsOnAnswer = waitsOnAnswer
  static readonly init = init
  static readonly update = update
  static readonly subscriptions = subscriptions
  static readonly approvalViewChanges = approvalViewChanges
  static readonly view = view
}
