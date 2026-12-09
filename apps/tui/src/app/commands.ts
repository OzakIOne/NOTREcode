import { agentEvents, agentInterrupt, agentRun, agentsList, agentSteer, isAgentProgress } from '@maocode/agent-loop/contracts'
import { agentContext } from '@maocode/agent-loop/context'
import { budgetsStatus } from '@maocode/budgets/contracts'
import { ComposerCommands } from '@maocode/cli-plugin/composer-commands'
import { ApprovalAnswers } from './approval-answers.ts'
import { StatusItemText } from '@maocode/runtime-contracts/status-items'
import { goalsComplete, goalsGet, goalsPause, goalsResume } from '@maocode/goals/contracts'
import { inboxAct, inboxCounts, inboxList, inboxMarkRead, inboxWatch } from '@maocode/inbox/contracts'
import { toolsList } from '@maocode/mcp/contracts'
import { renderedFromFormatter, renderOutput } from '@maocode/runtime-contracts/render'
import { RenderFormatterOutput } from '@maocode/runtime-contracts/render-formatter-output'
import { modelsList } from '@maocode/models/contracts'
import { reviewsAccept, reviewsList, reviewsReject, reviewsRequestChanges } from '@maocode/reviews/contracts'
import { runsApprove, runsGet, runsList, runsReject, runsWatch } from '@maocode/runs/contracts'
import { type Connection, errorHint, OperationDenied, ResolutionError } from '@maocode/sdk/client'
import { messagesList, messagesSend, messagesWatch, type Thread, threadsCreate, threadsList, threadsSearch, threadsWatch } from '@maocode/threads/contracts'
import { tuiPairOp } from '@maocode/tui-mcp/contracts'
import { Cause, Clock, Effect, Option, Result, Schema, Stream } from 'effect'
import { type Command, type Feature, type Msg, type QuestionCard, type Subscription, TuiModel } from './model.ts'
import { ScreenRegistry } from './screens/index.ts'

/** The pending question the card shows, decoded from `questions.list`'s output at the TUI boundary. */
const PendingQuestion = Schema.Struct({
  id: Schema.String,
  question: Schema.String,
  options: Schema.Array(Schema.Struct({ label: Schema.String, description: Schema.optionalKey(Schema.String) })),
  multiSelect: Schema.Boolean,
  allowCustom: Schema.Boolean,
})
const PendingQuestions = Schema.Array(PendingQuestion)

/** `starters.list`'s answer, narrowed to what the rows draw: the project and each task's `source` are not read here. */
const StarterTasks = Schema.Struct({
  tasks: Schema.Array(Schema.Struct({ id: Schema.String, title: Schema.String, prompt: Schema.String })),
})

/**
 * The mention menu's operation, read from the module that declares it when the menu opens rather than at boot: every
 * `defineOperation` call of `@maocode/tools-core/contracts` is kept by the bundler, so a thin TUI importing that module
 * for this one id paid ~15 KB of its own bundle for a menu a session may never open.
 */
const mentionOperation = () => import('@maocode/tools-core/contracts').then(module => module.fsMentions)

/** A plugin screen whose module did not load: the banner names what failed and the fix, never a bare stack. */
class ScreenLoadFailed extends Schema.TaggedError<ScreenLoadFailed>()('ScreenLoadFailed', {
  message: Schema.String,
  hint: Schema.String,
}) {}

type Emit = (msg: Msg) => Effect.Effect<void>

/**
 * Messages one `LoadOlder` reads: a few screens of transcript, read when the reader scrolls back rather than with the
 * snapshot. A bounded `messages.watch` carries the thread's newest page, so this is what fills the history behind it.
 */
const olderPage = 80

/**
 * The archived rows the sidebar's filter reads: at most one page of them, and the most pages of `threads.list` the
 * filter walks looking for them (`threads.list` caps a page at 200, so this is 4000 threads read at worst).
 */
const archivedRows = 200
const archivedPageWalks = 20

/** One page of `threads.list`, as far as the archived read cares: the rows, and where the next page starts. */
type ThreadsPage = { readonly threads: ReadonlyArray<Thread>; readonly next: string | null }

const describe = (error: unknown): string => {
  const tag = Schema.is(Schema.Struct({ _tag: Schema.String }))(error) ? error._tag : 'Error'
  const message = error instanceof Error && error.message !== '' ? error.message : tag
  return `${message} → ${errorHint({ error, channel: 'cli' })}`
}

/** A result view's lines: the screen's own reading of the output, else the JSON the operation answered with. */
const resultText = (format: ((output: Schema.Json) => string) | undefined, output: Schema.Json): string => {
  if (format === undefined) return JSON.stringify(output, null, 2) ?? 'null'
  try {
    return format(output)
  } catch (error) {
    return `the screen could not read the result: ${error instanceof Error ? error.message : String(error)}`
  }
}

/**
 * A contributed screen decodes its answer against the shape it shipped with, and a server on another version drifts it.
 * The host runs that read first, so the mismatch reaches the screen as its error line with the upgrade (`describe`
 * appends the `hint`) rather than as the Schema dump the reducer's own catch would print.
 */
const driftedScreen = (command: Extract<Command, { _tag: 'LoadScreen' }>, output: Schema.Json, also: Schema.Json | undefined): Msg | undefined => {
  // Core screens ship with the client; only a plugin's screen can read an answer this client never shaped.
  if (ScreenRegistry.loader(command.id) === undefined) return undefined
  const spec = ScreenRegistry.of(command.id)
  if (spec === undefined) return undefined
  try {
    // The same read the reducer makes of this answer: a filter's own rows replace the load's while a query narrows it.
    const { filter } = spec
    if (filter !== undefined && command.query !== '' && also !== undefined) filter.rows(also)
    else spec.rows(output, also)
    return undefined
  } catch (error) {
    return { _tag: 'ScreenFailed', id: command.id, query: command.query, message: describe(error) }
  }
}

/** A missing plugin (not loaded locally, not exposed remotely) hides the feature; anything else is a banner with the hint. */
const isMissing = (error: unknown) => error instanceof ResolutionError || (error instanceof OperationDenied && error.by === 'transport')
const failure = (error: unknown, feature: Feature | undefined): Msg =>
  feature !== undefined && isMissing(error) ? { _tag: 'Unavailable', feature } : { _tag: 'Failed', message: describe(error) }

/**
 * The send's own failures, as `SendFailed`: the draft the composer cleared comes back only when the operation that posts
 * the prompt, or the one that starts the turn, failed. Every other failure in this file is another command's, and the
 * send it does not name may still land, so restoring the draft there would offer to send one prompt twice. An interrupt
 * is not a failure of anything: it travels on to `runCommand`, which drops it.
 */
const asSendFailure = (emit: Emit, send: Effect.Effect<void, unknown>): Effect.Effect<void, unknown> =>
  send.pipe(
    Effect.catchCause(cause => {
      if (Cause.hasInterruptsOnly(cause)) return Effect.failCause(cause)
      return emit({ _tag: 'SendFailed', message: describe(Cause.squash(cause)) })
    }),
  )

/** The `inbox.act` input: the row and event reference, plus `confirm` only when the card already printed its prompt. */
const decideInput = (command: Extract<Command, { _tag: 'DecideInbox' }>) => {
  const input = { id: command.id, eventId: command.eventId, action: command.action }
  return command.confirm === true ? { ...input, confirm: true as const } : input
}

/** What `ui.statusItems` answers, decoded once per answer with a Schema hoisted here. */
const decodeStatusItems = Schema.decodeUnknownEffect(Schema.Array(StatusItemText))

const featureOf = (command: Command): Feature | undefined => {
  switch (command._tag) {
    case 'LoadInbox':
    case 'LoadInboxItems':
    case 'MarkRead':
      return 'inbox'
    case 'LoadBudget':
      return 'budgets'
    case 'LoadContext':
      return 'context'
    case 'LoadGoal':
    case 'PauseGoal':
    case 'ResumeGoal':
    case 'CompleteGoal':
      return 'goals'
    case 'LoadReview':
    case 'DecideReview':
      return 'reviews'
    case 'LoadQuestions':
      return 'questions'
    case 'LoadModels':
      return 'models'
    case 'LoadAgents':
      return 'agents'
    case 'LoadTools':
      return 'tools'
    case 'SearchThreads':
      return 'search'
    default:
      return undefined
  }
}

const sendAndRun = (
  connection: Connection,
  emit: Emit,
  options: { readonly thread: string; readonly text: string; readonly agent: string | null; readonly model: string | null },
) =>
  asSendFailure(
    emit,
    Effect.gen(function* () {
      yield* connection.invoke(messagesSend, { thread: options.thread, parts: [{ _tag: 'Text', text: options.text }] })
      const started = yield* connection.invoke(agentRun, {
        threadId: options.thread,
        wait: false,
        ...(options.agent === null ? {} : { agent: options.agent }),
        ...(options.model === null ? {} : { model: options.model }),
      })
      yield* emit({ _tag: 'RunStarted', thread: options.thread, runId: started.runId })
    }),
  )

const body = (connection: Connection, command: Command, emit: Emit): Effect.Effect<void, unknown> => {
  switch (command._tag) {
    case 'Connect':
      return Effect.flatMap(connection.participant, participant => emit({ _tag: 'Connected', me: participant.id }))
    // The editor owns the terminal while it runs, so the loop opens it inline instead of forking a command here.
    case 'EditDraft':
      return Effect.void
    case 'SearchThreads':
      return Effect.flatMap(connection.invoke(threadsSearch, { query: command.query, limit: 20 }), result =>
        emit({ _tag: 'SearchHits', query: command.query, hits: result.hits }),
      )
    case 'CreateThread':
      return asSendFailure(
        emit,
        Effect.gen(function* () {
          const thread = yield* connection.invoke(threadsCreate, { title: command.title })
          // The choice travels back with the id it belongs to: the person may pick another one before this answer lands.
          yield* emit({ _tag: 'ThreadCreated', thread, agent: command.agent, model: command.model })
          yield* sendAndRun(connection, emit, { thread: thread.id, text: command.text, agent: command.agent, model: command.model })
        }),
      )
    case 'SendAndRun':
      return sendAndRun(connection, emit, command)
    case 'Steer':
      return Effect.flatMap(connection.invoke(agentSteer, { runId: command.runId, text: command.text, mode: command.mode }), result =>
        emit({ _tag: 'Steered', mode: command.mode, runId: result.runId, delivered: result.delivered }),
      )
    case 'Interrupt':
      return Effect.andThen(
        connection.invoke(agentInterrupt, { runId: command.runId, reason: 'interrupted from the TUI' }),
        emit({ _tag: 'Notice', text: 'interrupted' }),
      )
    case 'Approve':
      // Bound to the call the card showed (multiplayer M6): a call that changed since is refused, nothing recorded.
      return Effect.asVoid(
        connection.invoke(
          runsApprove,
          command.request === null
            ? { runId: command.runId, approval: command.key }
            : { runId: command.runId, approval: command.key, request: command.request },
        ),
      )
    case 'RunAnswer':
      // The plugin's data names the operation; the server decodes its input and the run's own events move the card.
      return Effect.asVoid(connection.invokeEncoded(command.operation, command.input))
    case 'Reject':
      return Effect.asVoid(connection.invoke(runsReject, { runId: command.runId, approval: command.key, reason: 'rejected by the operator from the TUI' }))
    case 'ReadRun':
      return Effect.flatMap(connection.invoke(runsGet, { runId: command.runId }), run => emit({ _tag: 'RunRead', run }))
    case 'FindRun':
      return Effect.flatMap(connection.invoke(runsList, { threadId: command.thread, states: [...TuiModel.activeRunStates], limit: 1 }), runs =>
        emit({ _tag: 'RunFound', thread: command.thread, run: runs[0] ?? null }),
      )
    case 'LoadAgents':
      // The picker is about to open: the agents come with each CLI's own model ids, so a row is a pair the CLI can run.
      // It costs one bounded read per stale CLI profile (no tokens); a plain agents read elsewhere stays cheap.
      return Effect.flatMap(connection.invoke(agentsList, { includeModels: true, readModels: true }), agents => emit({ _tag: 'AgentsLoaded', agents }))
    case 'LoadModels':
      return Effect.flatMap(connection.invoke(modelsList, {}), models => emit({ _tag: 'ModelsLoaded', models }))
    case 'LoadTools':
      // The plugins' `/` commands come with the tools: a row is offered while its operation is, so both are read together.
      // A server without the layout contributes none.
      return Effect.all(
        [
          connection.invoke(toolsList, {}),
          connection.invokeEncoded('ui.contributions', {}).pipe(
            Effect.map(contributions => ({ composerCommands: ComposerCommands.read(contributions), approvalViews: ApprovalAnswers.read(contributions) })),
            Effect.orElseSucceed(() => ({ composerCommands: [], approvalViews: [] })),
          ),
        ],
        { concurrency: 'unbounded' },
      ).pipe(Effect.flatMap(([result, contributed]) => emit({ _tag: 'ToolsLoaded', tools: result.tools, ...contributed })))
    case 'LoadThreads':
      // Every project, archived included. `threads.list` sorts by `updatedAt` descending, so one page of everything is
      // not the archive: a row archived long ago sits below every newer live thread, and the sidebar's filter would draw
      // nothing. Read on until the archived rows are found, the table ends, or the walk's own bound is reached.
      return Effect.gen(function* () {
        const archived: Array<Thread> = []
        let cursor: string | null = null
        let pages = 0
        do {
          const page: ThreadsPage = yield* connection.invoke(
            threadsList,
            cursor === null ? { includeArchived: true, limit: archivedRows } : { includeArchived: true, limit: archivedRows, cursor },
          )
          archived.push(...page.threads.filter(thread => thread.archivedAt !== null))
          cursor = page.next
          pages += 1
        } while (cursor !== null && archived.length < archivedRows && pages < archivedPageWalks)
        yield* emit({ _tag: 'ThreadsListed', threads: archived })
      })
    case 'LoadStarters':
      return Effect.gen(function* () {
        const result = yield* connection.invokeEncoded('starters.list', {}).pipe(Effect.result)
        // A plugin that is not installed (or an operation the server does not expose) hides the rows; the draft simply
        // has no suggestions, as a missing feature never becomes a banner.
        if (result._tag === 'Failure') {
          if (isMissing(result.failure)) return
          return yield* Effect.fail(result.failure)
        }
        const output = yield* Schema.decodeUnknownEffect(StarterTasks)(result.success)
        yield* emit({ _tag: 'StartersLoaded', tasks: output.tasks })
      })
    case 'LoadMentions':
      // A menu that cannot list paths still opens: the row that failed says why, exactly as the web composer does.
      return Effect.flatMap(Effect.promise(mentionOperation), mentions =>
        connection.invoke(mentions, { query: command.query, limit: 30 }).pipe(
          Effect.map(listed => ({ _tag: 'MentionsLoaded', thread: command.thread, query: command.query, files: listed.paths, error: '' }) as const),
          Effect.catch(error =>
            Effect.succeed({ _tag: 'MentionsLoaded', thread: command.thread, query: command.query, files: [], error: describe(error) } as const),
          ),
          Effect.flatMap(emit),
        ),
      )
    case 'LoadInbox':
      return Effect.flatMap(connection.invoke(inboxCounts, {}), counts => emit({ _tag: 'InboxLoaded', counts }))
    case 'LoadInboxItems':
      return Effect.flatMap(connection.invoke(inboxList, { status: 'unread', limit: 50 }), result => emit({ _tag: 'InboxItems', items: result.items }))
    case 'MarkRead':
      return Effect.asVoid(connection.invoke(inboxMarkRead, { ids: [command.id] }))
    case 'DecideInbox':
      return Effect.andThen(
        connection.invoke(inboxAct, decideInput(command)),
        emit({
          _tag: 'Notice',
          text: command.action === 'approve' ? 'Sign-in approved' : command.action === 'deny' ? 'Sign-in denied' : 'Update started',
        }),
      )
    // The plugins' status items as the layout reads them (`ui.statusItems`), by id: the TUI imports no UI contracts, and a
    // server without the layout serves none.
    case 'LoadStatusItems':
      return connection.invokeEncoded('ui.statusItems', {}).pipe(
        Effect.flatMap(decodeStatusItems),
        Effect.orElseSucceed(() => []),
        Effect.flatMap(items => emit({ _tag: 'StatusItemsLoaded', items })),
      )
    case 'LoadBudget':
      return Effect.flatMap(connection.invoke(budgetsStatus, command.thread === null ? {} : { thread: command.thread }), statuses =>
        emit({ _tag: 'BudgetLoaded', budget: statuses[0] ?? null }),
      )
    case 'LoadGoal':
      return Effect.flatMap(connection.invoke(goalsGet, { threadId: command.thread }), result =>
        emit({ _tag: 'GoalLoaded', thread: command.thread, goal: result.goal }),
      )
    // The open thread's goal is the newest one it has, so the command names the thread, not a goal id.
    case 'PauseGoal':
      return Effect.flatMap(connection.invoke(goalsPause, { threadId: command.thread }), goal => emit({ _tag: 'GoalSet', thread: command.thread, goal }))
    case 'ResumeGoal':
      return Effect.flatMap(connection.invoke(goalsResume, { threadId: command.thread }), goal => emit({ _tag: 'GoalSet', thread: command.thread, goal }))
    // The evidence is the person's own words, typed into the slash command; nothing here writes them for them.
    case 'CompleteGoal':
      return Effect.flatMap(connection.invoke(goalsComplete, { threadId: command.thread, evidence: command.evidence }), goal =>
        emit({ _tag: 'GoalSet', thread: command.thread, goal }),
      )
    case 'LoadOlder':
      // The page before the loaded messages: `messages.list` reads backwards from the snapshot's `earlier` cursor.
      return Effect.flatMap(connection.invoke(messagesList, { thread: command.thread, cursor: command.cursor, order: 'desc', limit: olderPage }), page =>
        emit({ _tag: 'MessagesOlder', thread: command.thread, messages: page.messages, earlier: page.next }),
      )
    case 'LoadContext':
      return Effect.flatMap(connection.invoke(agentContext, { threadId: command.thread }), context =>
        emit({
          _tag: 'ContextLoaded',
          thread: command.thread,
          context: { through: context.through, percent: context.window.percent, mode: context.mode, hitPercent: context.cache?.hitPercent ?? null },
        }),
      )
    case 'LoadReview':
      return Effect.flatMap(connection.invoke(reviewsList, { threadId: command.thread, status: 'pending', limit: 1 }), reviews =>
        emit({ _tag: 'ReviewLoaded', thread: command.thread, review: reviews[0] ?? null }),
      )
    case 'DecideReview':
      return command.decision === 'accept'
        ? Effect.asVoid(connection.invoke(reviewsAccept, { reviewId: command.reviewId }))
        : command.decision === 'changes'
          ? Effect.asVoid(connection.invoke(reviewsRequestChanges, { reviewId: command.reviewId }))
          : Effect.asVoid(connection.invoke(reviewsReject, { reviewId: command.reviewId }))
    case 'LoadQuestions':
      return Effect.gen(function* () {
        let question: QuestionCard | null = null
        const attempts = Math.max(1, command.attempts)
        for (let attempt = 0; attempt < attempts; attempt++) {
          const output = yield* connection.invokeEncoded('questions.list', { threadId: command.thread, status: 'open', limit: 1 })
          const pending = yield* Schema.decodeUnknownEffect(PendingQuestions)(output)
          const first = pending[0]
          if (first !== undefined) {
            question = first
            break
          }
          if (attempt + 1 < attempts) yield* Effect.yieldNow
        }
        yield* emit({ _tag: 'QuestionsLoaded', thread: command.thread, question })
      })
    case 'AnswerQuestion':
      return Effect.gen(function* () {
        const answer = { id: command.id, selected: [...command.selected] }
        yield* connection.invokeEncoded('questions.answer', command.custom === '' ? answer : { ...answer, custom: command.custom })
        yield* emit({ _tag: 'QuestionAnswered', thread: command.thread })
      })
    case 'PairOpen':
      return Effect.gen(function* () {
        const opened = yield* connection.invoke(tuiPairOp, { _tag: 'Open' }).pipe(Effect.result)
        if (opened._tag === 'Failure') return yield* emit(failure(opened.failure, featureOf(command)))
        if (opened.success._tag !== 'Opened') return yield* emit({ _tag: 'PairEnded', message: 'the terminal channel answered no lease' })
        yield* emit({ _tag: 'Paired', pairing: opened.success.pairing, expiresAt: opened.success.expiresAt })
      })
    // The notice is written by the answer, so the status line never claims a lease is gone before the kernel says so.
    case 'PairClose':
      return Effect.gen(function* () {
        const closed = yield* connection.invoke(tuiPairOp, { _tag: 'Close', pairing: command.pairing }).pipe(Effect.timeout('2 seconds'), Effect.result)
        yield* emit({ _tag: 'PairEnded', message: closed._tag === 'Failure' ? describe(closed.failure) : 'pairing revoked' })
      })
    case 'LoadScreenSpec':
      return Effect.gen(function* () {
        const load = ScreenRegistry.loader(command.id)
        if (load === undefined)
          return yield* emit({ _tag: 'ScreenFailed', id: command.id, message: `unknown screen ${command.id} → open the palette to list every screen` })
        const loaded = yield* Effect.tryPromise({
          try: () => load(),
          catch: error =>
            new ScreenLoadFailed({
              message: `the ${command.id} screen did not load: ${error instanceof Error ? error.message : String(error)}`,
              hint: 'Run `mao plugins update`, or disable the plugin that declares it (`mao plugins disable <id>`).',
            }),
        }).pipe(Effect.result)
        if (loaded._tag === 'Failure') return yield* emit({ _tag: 'ScreenFailed', id: command.id, message: describe(loaded.failure) })
        yield* emit({ _tag: 'ScreenSpecLoaded', id: ScreenRegistry.remember(loaded.success).id })
      })
    case 'LoadScreen':
      return Effect.gen(function* () {
        const result = yield* connection.invokeEncoded(command.operation, command.input).pipe(Effect.result)
        if (result._tag === 'Failure') return yield* emit({ _tag: 'ScreenFailed', id: command.id, query: command.query, message: describe(result.failure) })
        const at = yield* Clock.currentTimeMillis
        const output = yield* Schema.decodeUnknownEffect(Schema.Json)(result.success)
        const also = command.also
        if (also === undefined)
          return yield* emit(driftedScreen(command, output, undefined) ?? { _tag: 'ScreenLoaded', id: command.id, query: command.query, at, output })
        // A second read that the first's output rules out (no team, so no feed) is skipped, not failed.
        if (also.when !== undefined && !also.when(output))
          return yield* emit(driftedScreen(command, output, undefined) ?? { _tag: 'ScreenLoaded', id: command.id, query: command.query, at, output })
        const second = yield* connection.invokeEncoded(also.operation, also.input).pipe(Effect.result)
        if (second._tag === 'Failure') return yield* emit({ _tag: 'ScreenFailed', id: command.id, query: command.query, message: describe(second.failure) })
        const extra = yield* Schema.decodeUnknownEffect(Schema.Json)(second.success)
        yield* emit(driftedScreen(command, output, extra) ?? { _tag: 'ScreenLoaded', id: command.id, query: command.query, at, output, extra })
      })
    case 'ScreenAction':
      return Effect.gen(function* () {
        const result = yield* connection.invokeEncoded(command.operation, command.input).pipe(Effect.result)
        if (result._tag === 'Failure')
          return yield* emit({
            _tag: 'ScreenActionDone',
            id: command.id,
            operation: command.operation,
            text: describe(result.failure),
            isError: true,
            after: command.after,
            input: command.input,
            pollMs: command.pollMs ?? 0,
          })
        const output = yield* Schema.decodeUnknownEffect(Schema.Json)(result.success)
        yield* emit({
          _tag: 'ScreenActionDone',
          id: command.id,
          operation: command.operation,
          text: resultText(command.format, output),
          isError: false,
          after: command.after,
          input: command.input,
          pollMs: command.pollMs ?? 0,
        })
      })
    case 'Invoke':
      return Effect.gen(function* () {
        const input = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Json))(command.input).pipe(Effect.option)
        if (input._tag === 'None')
          return yield* emit({
            _tag: 'Invoked',
            operation: command.operation,
            text: 'The input is not JSON: write an object such as {"thread":"…"}.',
            isError: true,
            screen: command.screen ?? '',
            at: command.at ?? null,
          })
        const result = yield* connection.invokeEncoded(command.operation, input.value).pipe(Effect.result)
        if (result._tag === 'Failure')
          return yield* emit({
            _tag: 'Invoked',
            operation: command.operation,
            text: describe(result.failure),
            isError: true,
            screen: command.screen ?? '',
            at: command.at ?? null,
          })
        // The exposure's render spec: the same text `mao <group> <verb>` prints; a formatter spec is one more call.
        const spec = command.render
        const formatted =
          spec?._tag === 'Formatter'
            ? yield* Schema.decodeUnknownEffect(Schema.Json)({ operation: command.operation, input: input.value, output: result.success }).pipe(
                Effect.flatMap(payload => connection.invokeEncoded(spec.operation, payload)),
                Effect.flatMap(Schema.decodeUnknownEffect(RenderFormatterOutput)),
                Effect.map(renderedFromFormatter),
                Effect.option,
              )
            : undefined
        const rendered =
          spec === undefined
            ? undefined
            : spec._tag === 'Formatter'
              ? Option.getOrUndefined(formatted ?? Option.none())
              : renderOutput({ spec, output: result.success, input: input.value })
        const text = rendered === undefined ? (JSON.stringify(result.success, null, 2) ?? 'null') : rendered.lines.map(line => line.text).join('\n')
        // A plugin `/` command that `opens` a thread (a fork, a handoff): the answer names it, or says why it does not.
        const answer = Option.getOrElse(Schema.decodeUnknownOption(Schema.Json)(result.success), () => null)
        const opened = command.command === undefined ? Result.succeed(undefined) : ComposerCommands.opened(command.command, answer)
        yield* emit({
          _tag: 'Invoked',
          operation: command.operation,
          text: Result.isFailure(opened) ? `${text}\n${opened.failure.message}\nhint: ${opened.failure.hint}` : text,
          isError: Result.isFailure(opened),
          screen: command.screen ?? '',
          at: command.at ?? null,
          opened: Result.getOrUndefined(opened),
        })
      })
  }
}

/**
 * Runs one command: the kernel operations it names, answering with messages. Failures become a message too (a banner
 * with the recovery hint, or a hidden feature when its plugin is missing); a defect (a local boot failure) is reported
 * the same way, so the UI never dies with the terminal in raw mode.
 */
export const runCommand = (connection: Connection, command: Command, emit: Emit): Effect.Effect<void> =>
  body(connection, command, emit).pipe(
    Effect.catchCause(cause => {
      if (Cause.hasInterruptsOnly(cause)) return Effect.void
      const error = Cause.squash(cause)
      if (command._tag === 'Connect') return emit({ _tag: 'ConnectFailed', message: describe(error) })
      return emit(failure(error, featureOf(command)))
    }),
    Effect.withSpan('tui command', { attributes: { command: command._tag } }),
  )

/** The stream behind a subscription, as messages. Ends quietly when its plugin is missing (the feature hides). */
export const subscriptionStream = (connection: Connection, subscription: Subscription): Stream.Stream<Msg> => {
  const source: Stream.Stream<Msg, unknown> = (() => {
    switch (subscription._tag) {
      case 'Threads':
        return Stream.map(connection.stream(threadsWatch, {}), (event): Msg => ({ _tag: 'Threads', event }))
      case 'Messages':
        // Bounded: opening a thread reads its newest page, and the snapshot's `earlier` pages backwards from there.
        return Stream.map(connection.stream(messagesWatch, { thread: subscription.thread, tail: olderPage }), (event): Msg => ({
          _tag: 'Messages',
          thread: subscription.thread,
          event,
        }))
      case 'AgentEvents':
        return Stream.map(Stream.filter(connection.stream(agentEvents, { threadId: subscription.thread }), isAgentProgress), ({ event }): Msg => ({
          _tag: 'Agent',
          thread: subscription.thread,
          event,
        }))
      case 'Run':
        return Stream.flatMap(connection.stream(runsWatch, { runId: subscription.runId }), (entry): Stream.Stream<Msg> => {
          if (entry.event._tag !== 'Lifecycle') return Stream.empty
          const msg: Msg = { _tag: 'RunState', runId: subscription.runId, state: entry.event.state, reason: entry.event.reason }
          return Stream.make(msg)
        })
      case 'Inbox':
        return Stream.map(connection.stream(inboxWatch, { status: 'unread' }), (): Msg => ({ _tag: 'InboxChanged' }))
      case 'Generations':
        return connection.generations === undefined
          ? Stream.empty
          : Stream.map(connection.generations, generation => ({ _tag: 'Generation', id: generation.id }) as const)
      case 'Poll':
        // One read after each interval, sequentially: the action already read once, a slow operation never overlaps its
        // next read, and closing the view interrupts the stream.
        return Stream.mapEffect(Stream.drop(Stream.tick(`${subscription.everyMs} millis`), 1), () =>
          Effect.gen(function* () {
            const result = yield* connection.invokeEncoded(subscription.operation, subscription.input).pipe(Effect.result)
            const text =
              result._tag === 'Failure'
                ? describe(result.failure)
                : resultText(subscription.format, yield* Schema.decodeUnknownEffect(Schema.Json)(result.success))
            return {
              _tag: 'ScreenActionDone',
              id: subscription.screen,
              operation: subscription.operation,
              text,
              isError: result._tag === 'Failure',
              after: 'result',
              input: subscription.input,
              pollMs: subscription.everyMs,
              patch: subscription.patch,
            } satisfies Msg
          }),
        )
    }
  })()
  const feature: Feature | undefined = subscription._tag === 'Inbox' ? 'inbox' : undefined
  return source.pipe(
    Stream.catchCause(cause => {
      if (Cause.hasInterruptsOnly(cause)) return Stream.empty
      return Stream.make(failure(Cause.squash(cause), feature))
    }),
  )
}
