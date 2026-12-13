import { contribute, CurrentInvocation, Kernel, minIdPrefix, type Participant, resolveIdPrefix, whenLoaded } from '@notrecode/kernel'
import { ContentHash } from '@notrecode/kernel/hash'
import { exposeTools } from '@notrecode/mcp/contracts'
import { contributeUi } from '@notrecode/runtime-contracts/ui'
import { type Migration, migrate } from '@notrecode/storage'
import { type MessagePart, messagesList, messagesSend, threadsArchiveHolds, threadsTree } from '@notrecode/threads/contracts'
import { Clock, Deferred, Duration, Effect, Option, Result, Schema } from 'effect'
import { agentRun } from './contracts.ts'
import { QuestionNotices } from './notification.ts'
import { askToolView, questionsCard, questionsPanel, questionTimelineCard } from './ui-metadata.ts'
import { SqlClient } from 'effect/sql'
import {
  type AskOutcome,
  Question,
  QuestionIdInvalid,
  QuestionNotFound,
  QuestionRefused,
  questionsAnswer,
  questionsAsk,
  questionsBoard,
  questionsGet,
  questionsLink,
  questionsList,
  questionsProposeAnswer,
  QuestionStored,
  questionsUnlink,
  questionsWithdraw,
  QuestionsOptions,
  QuestionStorageFailure,
  linkValueProblem,
  type WorkLink,
} from './question-contracts.ts'
import { questionBoardOf, questionRowOf } from './question-board.ts'
import { WallClock } from '@notrecode/runtime-contracts/wall-clock'

const migrations: ReadonlyArray<Migration> = [
  {
    id: '001-questions',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.andThen(
        sql`CREATE TABLE inbox_questions (
          id TEXT PRIMARY KEY,
          call_key TEXT NOT NULL,
          recipient TEXT NOT NULL,
          thread_id TEXT,
          status TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          question TEXT NOT NULL
        )`,
        sql`CREATE INDEX inbox_questions_key ON inbox_questions (call_key, created_at DESC)`,
      ).pipe(Effect.asVoid),
    ),
  },
  {
    id: '002-questions-relay',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.asVoid(
        Effect.all([
          // The top thread of the asking thread's delegation chain, where the question is relayed; null for earlier rows.
          sql`ALTER TABLE inbox_questions ADD COLUMN relay_thread_id TEXT`,
        ]),
      ),
    ),
  },
  {
    id: '003-questions-anchor',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.asVoid(
        Effect.all([
          // Where each question was asked: the tool-call message of a thread. Written once at ask time, so a card or a
          // read by call never scans a thread's messages again (the 200-message scan byCall falls back to old rows only).
          sql`CREATE TABLE inbox_question_anchors (
            question_id TEXT NOT NULL,
            thread_id TEXT NOT NULL,
            call_id TEXT NOT NULL,
            message_id TEXT NOT NULL,
            created_at INTEGER NOT NULL,
            PRIMARY KEY (question_id, thread_id, call_id)
          )`,
          sql`CREATE INDEX inbox_question_anchors_call ON inbox_question_anchors (thread_id, call_id)`,
          // The person's own reply an answer was confirmed from; one reply answers one question (the unique index).
          sql`ALTER TABLE inbox_questions ADD COLUMN answered_from_message_id TEXT`,
          sql`CREATE UNIQUE INDEX inbox_questions_from_message ON inbox_questions (answered_from_message_id)
            WHERE answered_from_message_id IS NOT NULL`,
        ]),
      ),
    ),
  },
]

const QuestionJson = Schema.fromJsonString(Question)
/** The column rows these queries read, decoded once: a schema built in a function body compiles on every call. */
const QuestionIdRows = Schema.Array(Schema.Struct({ id: Schema.String }))
const AnchorRows = Schema.Array(Schema.Struct({ question_id: Schema.String }))
const AnchorPlaceRows = Schema.Array(Schema.Struct({ question_id: Schema.String, message_id: Schema.String, call_id: Schema.String }))
const AnchorTotalRows = Schema.Array(Schema.Struct({ total: Schema.Number }))
const decodeQuestion = Schema.decodeUnknownEffect(QuestionJson)
const encodeQuestion = Schema.encodeEffect(QuestionJson)
const AskedInput = Schema.Struct({ question: Schema.String, questionId: Schema.optionalKey(Schema.String) })
const decodeAskedInput = Schema.decodeUnknownOption(AskedInput)
/** `threads.access` answers the caller's rights on a thread; answering a question needs the `read` one. */
const ThreadRead = Schema.decodeUnknownOption(Schema.Struct({ rights: Schema.Array(Schema.String) }))
/** A kernel call by id answers its errors as `unknown`: the tag is parsed once, never cast to a domain type. */
const WireFailure = Schema.decodeUnknownOption(Schema.Struct({ _tag: Schema.String }))
/** The agent loop stamps each step's messages with its run (`agent.step`); the call's run is the asking call's correlation. */
const decodeStepStamp = Schema.decodeUnknownOption(Schema.Struct({ runId: Schema.String }))

const fnv1a = (text: string) => ContentHash.of(text).toString(16)

/**
 * The same tool call asked again (a turn resumed after a restart re-runs its unfinished call) finds its question by this
 * key instead of asking twice: the call's run, its thread and the question text.
 */
const callKey = (input: { readonly runId: string; readonly threadId: string | null; readonly question: string }) =>
  `${input.runId}:${input.threadId ?? '-'}:${fnv1a(input.question.trim())}`

const humanBehind = (participant: Participant): string =>
  participant.kind === 'human' ? participant.id : participant.onBehalfOf === undefined ? 'local' : humanBehind(participant.onBehalfOf)

/** Wakes a waiting `questions.ask` in this process at once; another process's answer is found by the poll. */
const waiters = new WeakMap<SqlClient.SqlClient, Map<string, Deferred.Deferred<void>>>()

const exposures = exposeTools({
  name: 'questions',
  entries: [
    {
      _tag: 'Tool',
      operation: questionsAsk.id,
      cli: { positional: ['question'], flags: { threadId: 'thread' } },
      render: { _tag: 'Text', lines: ['{status}[[: {selected|join:, }]][[ “{custom}”]]', '{note}'] },
    },
    {
      _tag: 'Tool',
      operation: questionsAnswer.id,
      cli: { positional: ['id'] },
      render: { _tag: 'Text', lines: ['{status}: {question|firstLine|head:80}[[ → {answer.selected|join:, }]][[ “{answer.custom}”]]'] },
    },
    {
      _tag: 'Tool',
      operation: questionsProposeAnswer.id,
      cli: { positional: ['id'], flags: { messageId: 'message' } },
      render: { _tag: 'Text', lines: ['{status}: {question|firstLine|head:80}', 'a reply is proposed: answer it to confirm'] },
    },
    {
      _tag: 'Tool',
      operation: questionsWithdraw.id,
      cli: { positional: ['id'] },
      render: { _tag: 'Text', lines: ['{status}: {question|firstLine|head:80}'] },
    },
    {
      _tag: 'Tool',
      operation: questionsLink.id,
      cli: { positional: ['id'], flags: { kind: 'kind', value: 'value', label: 'label' } },
      render: { _tag: 'Text', lines: ['{status}: {question|firstLine|head:80}', { each: 'links', lines: ['  linked {kind}: {value}'] }] },
    },
    {
      _tag: 'Tool',
      operation: questionsUnlink.id,
      cli: { positional: ['id'], flags: { kind: 'kind', value: 'value' } },
      render: { _tag: 'Text', lines: ['{status}: {question|firstLine|head:80}', { each: 'links', lines: ['  linked {kind}: {value}'] }] },
    },
    {
      _tag: 'Tool',
      operation: questionsList.id,
      cli: { flags: { threadId: 'thread' } },
      render: {
        _tag: 'Text',
        lines: [
          {
            each: '',
            lines: ['{id|head:8}\t{status}\t{question|firstLine|head:80}', { each: 'options', lines: ['    - {label}[[: {description}]]'] }],
            empty: 'no open questions.',
          },
        ],
      },
    },
    {
      _tag: 'Tool',
      operation: questionsBoard.id,
      cli: { flags: { threadId: 'thread', status: 'status', direction: 'direction', limit: 'limit' } },
      render: {
        _tag: 'Text',
        lines: [
          {
            each: 'rows',
            lines: ['{directionText|lower}	{status}	{text|firstLine|head:80}[[ · {detail}]][[ · {link.kind} {link.value}]]'],
            empty: 'nothing asked in this thread, and nothing waiting for you.',
          },
        ],
      },
    },
    {
      _tag: 'Tool',
      operation: questionsGet.id,
      cli: { positional: ['id'], flags: { threadId: 'thread' } },
      render: { _tag: 'Text', lines: ['{status} · asked by {askedBy}', '{question}', { each: 'options', lines: ['  - {label}[[: {description}]]'] }] },
    },
  ],
})

/**
 * Questions with choices that wait for the user's answer, stored in SQLite and shown as an inbox row (when the inbox is
 * loaded), a timeline card under the `questions.ask` tool row (`src/ui/question-card.ts`, when the web shell is loaded),
 * `notre questions …` and MCP tools. Part of the agent loop (`questions` in its config). Needs the `SqlClient`.
 */
export const questionContributions = (options: QuestionsOptions = {}) =>
  Effect.gen(function* () {
    const settings = yield* Schema.decodeUnknownEffect(QuestionsOptions)(options)
    const sql = yield* SqlClient.SqlClient
    yield* migrate({ plugin: 'agent-loop-questions', migrations })
    const defaultTimeout = settings.defaultTimeoutSeconds ?? 1_800
    const poll = Duration.millis(settings.pollMillis ?? 1_000)
    const pending = waiters.get(sql) ?? new Map<string, Deferred.Deferred<void>>()
    waiters.set(sql, pending)

    const storageFailure = (cause: { readonly message: string }) =>
      new QuestionStorageFailure({
        message: `questions could not be read or written: ${cause.message}`,
        hint: 'Check that the SQLite database file is writable and not locked by another process, then retry.',
      })
    const rows = (query: Effect.Effect<ReadonlyArray<{ readonly question: string }>, { readonly message: string }>) =>
      query.pipe(
        Effect.flatMap(found => Effect.forEach(found, row => decodeQuestion(row.question))),
        Effect.mapError(storageFailure),
      )
    const byId = (id: string) =>
      Effect.map(rows(sql<{ readonly question: string }>`SELECT question FROM inbox_questions WHERE id = ${id}`), found => Option.fromUndefinedOr(found[0]))
    /** The question ids starting with `prefix`, newest first: what a copied question id is resolved against. */
    const matching = (prefix: string) =>
      sql<{ readonly id: string }>`SELECT id FROM inbox_questions WHERE id >= ${prefix} AND id < ${`${prefix}\uffff`}
        ORDER BY created_at DESC, rowid DESC LIMIT 10`.pipe(
        Effect.flatMap(found => Schema.decodeUnknownEffect(QuestionIdRows)(found)),
        Effect.map(found => found.map(row => row.id)),
        Effect.mapError(storageFailure),
      )
    const byKey = (key: string) =>
      Effect.map(
        rows(sql<{ readonly question: string }>`SELECT question FROM inbox_questions WHERE call_key = ${key} ORDER BY created_at DESC LIMIT 1`),
        found => Option.fromUndefinedOr(found[0]),
      )
    const insert = (question: Question, key: string) =>
      Effect.flatMap(
        encodeQuestion(question),
        json =>
          sql`INSERT INTO inbox_questions (id, call_key, recipient, thread_id, relay_thread_id, status, created_at, question)
              VALUES (${question.id}, ${key}, ${question.recipient}, ${question.threadId}, ${question.relayThreadId ?? null}, ${question.status}, ${question.createdAt}, ${json})`,
      ).pipe(Effect.asVoid, Effect.mapError(storageFailure))
    /**
     * Moves a question on from `from` (open, or expired for a late answer); false when another answer (or the expiry) got
     * there first. Whoever settles it closes its inbox row, so a Skip, a withdrawal or an answer whose asking call already
     * stopped leaves no open notice behind.
     */
    const settle = (question: Question, from: 'open' | 'expired' = 'open', fromMessageId?: string) =>
      Effect.flatMap(
        encodeQuestion(question),
        json =>
          sql<{ readonly id: string }>`UPDATE inbox_questions SET status = ${question.status}, question = ${json},
              answered_from_message_id = ${fromMessageId ?? null}
            WHERE id = ${question.id} AND status = ${from} RETURNING id`,
      ).pipe(
        Effect.map(updated => updated.length > 0),
        Effect.mapError(storageFailure),
        Effect.tap(settled => (settled ? closeNotice(question) : Effect.void)),
      )
    /** Rewrites the record in place whatever its status (an appended link): false when the row is gone. */
    const save = (question: Question) =>
      Effect.flatMap(
        encodeQuestion(question),
        json => sql<{ readonly id: string }>`UPDATE inbox_questions SET question = ${json} WHERE id = ${question.id} RETURNING id`,
      ).pipe(
        Effect.map(updated => updated.length > 0),
        Effect.mapError(storageFailure),
      )
    /** Rewrites an open question in place without changing its status (a proposal): false when it settled meanwhile. */
    const saveOpen = (question: Question) =>
      Effect.flatMap(
        encodeQuestion(question),
        json =>
          sql<{ readonly id: string }>`UPDATE inbox_questions SET question = ${json}
            WHERE id = ${question.id} AND status = 'open' RETURNING id`,
      ).pipe(
        Effect.map(updated => updated.length > 0),
        Effect.mapError(storageFailure),
      )
    /** The question a `threadId` + `callId` pair names, from the anchor stored at ask time: no message is read. */
    const anchorOfCall = (threadId: string, callId: string) =>
      sql<{ readonly question_id: string }>`SELECT question_id FROM inbox_question_anchors
          WHERE thread_id = ${threadId} AND call_id = ${callId} LIMIT 1`.pipe(
        Effect.flatMap(found => Schema.decodeUnknownEffect(AnchorRows)(found)),
        Effect.map(found => Option.fromUndefinedOr(found[0]?.question_id)),
        Effect.mapError(storageFailure),
      )
    /** Where each question of one thread was asked: one query for the list, never a message scan per row. */
    const anchorsOfThread = (threadId: string) =>
      sql<{ readonly question_id: string; readonly message_id: string; readonly call_id: string }>`SELECT question_id, message_id, call_id
          FROM inbox_question_anchors WHERE thread_id = ${threadId}`.pipe(
        Effect.flatMap(found => Schema.decodeUnknownEffect(AnchorPlaceRows)(found)),
        Effect.map(found => new Map(found.map(row => [row.question_id, { messageId: row.message_id, callId: row.call_id }]))),
        Effect.mapError(storageFailure),
      )
    const anchorCount = (questionId: string) =>
      sql<{ readonly total: number }>`SELECT COUNT(*) AS total FROM inbox_question_anchors WHERE question_id = ${questionId}`.pipe(
        Effect.flatMap(found => Schema.decodeUnknownEffect(AnchorTotalRows)(found)),
        Effect.map(found => found[0]?.total ?? 0),
        Effect.mapError(storageFailure),
      )
    const saveAnchor = (questionId: string, threadId: string, callId: string, messageId: string) =>
      Effect.flatMap(
        Clock.currentTimeMillis,
        at =>
          sql`INSERT OR IGNORE INTO inbox_question_anchors (question_id, thread_id, call_id, message_id, created_at)
            VALUES (${questionId}, ${threadId}, ${callId}, ${messageId}, ${at})`,
      ).pipe(Effect.asVoid, Effect.mapError(storageFailure))

    const notFound = (what: string) => new QuestionNotFound({ message: `no question ${what}`, hint: 'List open questions with `notre questions list`.' })

    /** The question a copied id names: the full id, or any unique prefix of at least `minIdPrefix` characters. */
    const resolveId = (raw: string) =>
      Effect.gen(function* () {
        const resolution = yield* resolveIdPrefix({ raw, candidates: matching })
        if (resolution._tag === 'TooShort')
          return yield* new QuestionIdInvalid({
            id: resolution.prefix,
            reason: 'too-short',
            matches: [],
            message: `question id ${resolution.prefix} is too short to name one question`,
            hint: `Pass at least the first ${minIdPrefix} characters \`notre questions list\` prints, or the full id.`,
          })
        if (resolution._tag === 'Ambiguous')
          return yield* new QuestionIdInvalid({
            id: resolution.prefix,
            reason: 'ambiguous',
            matches: resolution.candidates,
            message: `question id ${resolution.prefix} matches ${resolution.candidates.length} questions`,
            hint: `Pass a longer prefix or the full id: ${resolution.candidates.join(', ')}.`,
          })
        if (resolution._tag === 'None') return yield* notFound(resolution.prefix)

        return resolution.id
      })

    const outcomeOf = (question: Question): AskOutcome => {
      const selected = question.answer?.selected ?? []
      const custom = question.answer?.custom ?? null
      const notes = {
        answered: `The user answered${selected.length === 0 ? '' : `: ${selected.join(', ')}`}${custom === null ? '' : ` (“${custom}”)`}.`,
        skipped: 'The user skipped the question: continue without it and do not ask it again.',
        withdrawn: 'The question was withdrawn: its answer is no longer needed, so continue without it.',
        expired: 'No answer before the question expired: continue with what the answer does not block, and say what still needs the user’s decision.',
        open: 'Still waiting for the answer.',
      } satisfies Record<Question['status'], string>
      const note = notes[question.status]
      return { questionId: question.id, status: question.status, selected, custom, note }
    }

    const wait = (question: Question): Effect.Effect<AskOutcome, QuestionStorageFailure, Kernel> =>
      Effect.gen(function* () {
        const deferred = pending.get(question.id) ?? (yield* Deferred.make<void>())
        pending.set(question.id, deferred)
        let current = question
        // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop -- each wake re-reads the row the previous one changed
        while (current.status === 'open') {
          const now = yield* Clock.currentTimeMillis
          if (now >= current.expiresAt) {
            const expired: Question = { ...current, status: 'expired' }
            if (yield* settle(expired)) return outcomeOf(expired)
          } else yield* Effect.raceFirst(Deferred.await(deferred), Effect.sleep(Duration.min(poll, Duration.millis(current.expiresAt - now))))
          current = Option.getOrElse(yield* byId(current.id), () => current)
        }

        return outcomeOf(current)
      }).pipe(Effect.ensuring(Effect.sync(() => pending.delete(question.id))))

    const relayCallId = (id: string) => `question:${id}`
    const callIdOf = (part: MessagePart) => (part._tag === 'ToolCall' || part._tag === 'ToolResult' ? part.callId : undefined)

    /**
     * The top thread of a thread's delegation chain: walk `threads.tree` parent edges while they are `delegation` links.
     * Null for a top-level thread, for a chain that never leaves `threadId`, and when the threads plugin is not loaded.
     */
    const delegationRoot = (threadId: string) =>
      Effect.gen(function* () {
        const kernel = yield* Kernel
        const tree = yield* kernel.invoke(threadsTree, { threadId }).pipe(Effect.orElseSucceed(() => null))

        if (tree === null) return null
        const parents = new Map(tree.nodes.map(node => [node.thread.id, node.parent]))
        let current = threadId
        for (let hop = 0; hop < 64; hop++) {
          const parent = parents.get(current)
          if (parent === undefined || parent === null || parent.kind !== 'delegation') break
          current = parent.threadId
        }
        return current === threadId ? null : current
      })

    /** Posts a relayed part in the parent thread once: a resumed turn re-runs the ask and must not duplicate the row. */
    const postRelay = (question: Question, part: MessagePart, anchorKey: string) =>
      Effect.gen(function* () {
        const thread = question.relayThreadId
        if (thread === undefined) return
        if (Option.isSome(yield* anchorOfCall(thread, anchorKey))) return
        const kernel = yield* Kernel
        // A question asked before anchors were stored may have relayed already: read its thread once, then remember it.
        if ((yield* anchorCount(question.id)) === 0) {
          const page = yield* kernel
            .invoke(messagesList, { thread, order: 'desc', limit: 200 })
            .pipe(Effect.orElseSucceed(() => ({ messages: [], next: null })))
          const callId = callIdOf(part)
          const posted = page.messages.find(message => message.parts.some(each => each._tag === part._tag && callIdOf(each) === callId))
          if (posted !== undefined) return yield* saveAnchor(question.id, thread, anchorKey, posted.id)
        }
        const sent = yield* kernel.invoke(messagesSend, { thread, parts: [part] })
        yield* saveAnchor(question.id, thread, anchorKey, sent.id)
      }).pipe(
        Effect.catchCause(cause =>
          Effect.logWarning(`question relay to ${question.relayThreadId ?? 'its parent'} failed; the question still waits in its own thread`, cause),
        ),
      )

    const closeRelay = (question: Question, outcome: AskOutcome) =>
      question.relayThreadId === undefined
        ? Effect.void
        : postRelay(
            question,
            { _tag: 'ToolResult', callId: relayCallId(question.id), output: { ...outcome }, isError: false },
            `${relayCallId(question.id)}:result`,
          )

    const notify = (question: Question) =>
      Effect.gen(function* () {
        const kernel = yield* Kernel
        const choices = question.options.map(option => `- ${option.label}${option.description === undefined ? '' : `: ${option.description}`}`)
        const thread = question.relayThreadId ?? question.threadId
        yield* QuestionNotices.publish({
          participant: question.recipient,
          questionId: question.id,
          choices: question.options.map(option => option.label),
          // The question is the row's title (Linear's and GitHub's inbox lead with the thing itself, not its type).
          title: question.question.split('\n')[0] ?? '',
          body: [
            question.question,
            ...choices,
            ...(question.relayThreadId === undefined ? [] : [`Asked by a subagent in thread ${question.threadId}.`]),
            // Backticked: a surface that draws the row's own answers drops the terminal's line (`inbox/src/ui/notifications.ts`).
            `Answer in the thread, or: \`notre questions answer ${question.id} --selected '["…"]'\``,
          ].join('\n'),
          thread,
        }).pipe(Effect.provideService(Kernel, kernel))
      }).pipe(Effect.catchCause(cause => Effect.logDebug(`question ${question.id}: no inbox row (the inbox plugin is not loaded)`, cause)))

    /** The question settled: its inbox row closes, wherever it was answered. */
    const closeNotice = (question: Question) =>
      Effect.asVoid(QuestionNotices.resolve({ participant: question.recipient, questionId: question.id, thread: question.relayThreadId ?? question.threadId }))

    /**
     * Where the asking thread's tool call for this question is, recorded while its page is still recent: a card, a
     * relay retry or `questions.get` then reads one indexed row instead of a thread's last 200 messages. Best effort:
     * a question whose call page already rolled over keeps the old `byCall` path.
     */
    const anchorAsk = (question: Question, asked: { readonly question: string }) =>
      Effect.gen(function* () {
        if (question.threadId === null) return
        const kernel = yield* Kernel
        const page = yield* kernel
          .invoke(messagesList, { thread: question.threadId, order: 'desc', limit: 50 })
          .pipe(Effect.orElseSucceed(() => ({ messages: [], next: null })))
        for (const message of page.messages)
          for (const part of message.parts) {
            if (part._tag !== 'ToolCall' || part.tool !== questionsAsk.id) continue
            const input = decodeAskedInput(part.input)
            if (Option.isNone(input) || input.value.question !== asked.question) continue
            if (Option.isSome(yield* anchorOfCall(question.threadId, part.callId))) continue
            yield* saveAnchor(question.id, question.threadId, part.callId, message.id)
            return
          }
      }).pipe(Effect.catchCause(cause => Effect.logDebug(`question ${question.id}: its tool call was not anchored`, cause)))

    const ask = (input: typeof questionsAsk.input.Type) =>
      Effect.gen(function* () {
        const invocation = yield* CurrentInvocation
        const threadId = input.threadId ?? invocation.scope.thread ?? null
        const key = callKey({ runId: invocation.correlationId, threadId, question: input.question })
        const known = yield* byKey(key)
        if (Option.isSome(known)) {
          yield* (yield* QuestionStored)(known.value)
          const outcome = yield* wait(known.value)
          yield* closeRelay(known.value, outcome)
          return outcome
        }
        const relay = settings.relayToParent === false || threadId === null ? null : yield* delegationRoot(threadId)
        const now = yield* Clock.currentTimeMillis
        const asked: Question = {
          id: WallClock.randomId(),
          askedBy: invocation.participant.id,
          recipient: humanBehind(invocation.participant),
          threadId,
          question: input.question,
          options: input.options ?? [],
          multiSelect: input.multiSelect ?? false,
          allowCustom: input.allowCustom ?? true,
          preview: input.preview ?? null,
          status: 'open',
          answer: null,
          links: [],
          createdAt: now,
          expiresAt: now + (input.timeoutSeconds ?? defaultTimeout) * 1_000,
        }
        const question: Question = relay === null ? asked : { ...asked, relayThreadId: relay }
        yield* insert(question, key)
        yield* (yield* QuestionStored)(question)
        yield* anchorAsk(question, { question: input.question })
        if (relay !== null)
          yield* postRelay(
            question,
            {
              _tag: 'ToolCall',
              callId: relayCallId(question.id),
              tool: questionsAsk.id,
              input: {
                question: input.question,
                options: question.options.map(option =>
                  option.description === undefined ? { label: option.label } : { label: option.label, description: option.description },
                ),
                multiSelect: question.multiSelect,
                questionId: question.id,
                askedIn: threadId,
              },
            },
            relayCallId(question.id),
          )
        yield* notify(question)
        const outcome = yield* wait(question)
        yield* closeRelay(question, outcome)

        return outcome
      }).pipe(Effect.withSpan('question ask', { attributes: { options: input.options?.length ?? 0 } }))

    /**
     * The asking call already returned `expired`, so a late answer reaches the agent as a message in the asking thread,
     * then a turn to read it. A thread that is gone or archived keeps the answer on the question row only.
     */
    const deliverLate = (question: Question) =>
      Effect.gen(function* () {
        if (question.threadId === null) return
        const kernel = yield* Kernel
        const selected = question.answer?.selected ?? []
        const custom = question.answer?.custom ?? null
        const said = [...selected, ...(custom === null ? [] : [`“${custom}”`])].join(', ') || 'skipped it'
        yield* kernel.invoke(messagesSend, {
          thread: question.threadId,
          parts: [
            {
              _tag: 'Text',
              text: `[late answer] Question ${question.id} (“${question.question.split('\n')[0] ?? ''}”) expired before the user answered: ${said}.`,
            },
          ],
        })
        yield* kernel
          .invoke(agentRun, { threadId: question.threadId })
          .pipe(Effect.catchCause(cause => Effect.logDebug(`question ${question.id}: the late answer is posted; no agent turn started`, cause)))
      }).pipe(Effect.catchCause(cause => Effect.logWarning(`question ${question.id}: the late answer is stored, but the asking thread was not told`, cause)))

    /** A question still waiting on its person is unfinished work: auto-archive would hide it. */
    const pendingHold = contribute(threadsArchiveHolds).finalize({
      name: 'questions-pending',
      map: (output, input) =>
        rows(
          sql<{ readonly question: string }>`SELECT question FROM inbox_questions WHERE status = 'open'
            AND (thread_id = ${input.thread} OR relay_thread_id = ${input.thread}) ORDER BY created_at DESC LIMIT 1`,
        ).pipe(
          Effect.map(found => {
            const question = found[0]
            if (question === undefined) return output
            return {
              holds: [
                ...output.holds,
                {
                  by: 'questions',
                  reason: `question ${question.id.slice(0, 8)} waits for an answer: ${question.question.slice(0, 300)}`,
                  hint: `Answer or skip it: notre questions answer ${question.id.slice(0, 8)}.`,
                },
              ],
            }
          }),
          Effect.catchTag('QuestionStorageFailure', error =>
            Effect.succeed({ holds: [...output.holds, { by: 'questions', reason: error.message.slice(0, 500), hint: error.hint }] }),
          ),
        ),
    })

    /**
     * A question is a person's decision, and only the person who can read the thread it waits in takes it: the members
     * plugin's `threads.access` is the read, asked as the caller itself, the same decision every other guarded call goes
     * through. Without it, any `@ui` holder (a device, a peer, an agent wearing a person's kind) would answer another
     * member's question by id alone. A question asked in no thread names no thread to read, and an installation without
     * the members plugin has no membership to decide on.
     */
    const readable = (question: Question) =>
      Effect.gen(function* () {
        if (question.threadId === null) return
        const kernel = yield* Kernel
        const loaded = yield* kernel.operations
        if (!loaded.some(operation => operation.id === 'threads.access')) return
        const outcome = yield* Effect.result(kernel.invokeEncoded('threads.access', { thread: question.threadId }))
        const denied = Result.isFailure(outcome)
          ? Option.match(WireFailure(outcome.failure), {
              onNone: () => 'its access could not be read',
              onSome: failure => (failure._tag === 'OperationDenied' ? 'you may not read it' : `its access could not be read (${failure._tag})`),
            })
          : Option.match(ThreadRead(outcome.success), {
              onNone: () => 'its access answered an unexpected shape',
              onSome: read => (read.rights.includes('read') ? undefined : 'you hold no read right on it'),
            })
        if (denied === undefined) return
        return yield* new QuestionRefused({
          message: `only a person who can read thread ${question.threadId} answers question ${question.id}: ${denied}`,
          hint: 'Answer it in the thread, or `notre questions answer` on the installation.',
        })
      })

    /**
     * The person's own reply, posted in the question's thread after it was asked, that the agent read as the answer; the
     * refusals name what is wrong with the message instead of trusting the caller's choice.
     */
    const replyOfPerson = (question: Question, messageId: string) =>
      Effect.gen(function* () {
        if (question.threadId === null)
          return yield* new QuestionRefused({
            message: `question ${question.id} was asked outside a thread, so it has no reply to confirm`,
            hint: 'Answer it with the choices.',
          })
        const kernel = yield* Kernel
        const page = yield* kernel
          .invoke(messagesList, { thread: question.threadId, order: 'desc', limit: 500 })
          .pipe(Effect.orElseSucceed(() => ({ messages: [], next: null })))
        const message = page.messages.find(each => each.id === messageId)
        if (message === undefined)
          return yield* new QuestionRefused({
            message: `message ${messageId} is not among the last ${page.messages.length} messages of thread ${question.threadId}`,
            hint: 'Confirm a reply posted in the thread the question was asked in.',
          })
        if (message.author.kind !== 'human' || message.author.id !== question.recipient || message.onBehalfOf !== null)
          return yield* new QuestionRefused({
            message: `message ${messageId} is not the person's own reply: ${message.author.id} wrote it`,
            hint: 'Confirm a message the person wrote themselves.',
          })
        if (message.at < question.createdAt)
          return yield* new QuestionRefused({
            message: `message ${messageId} was posted before question ${question.id} was asked`,
            hint: 'Confirm a reply to the question.',
          })
        const used = yield* sql<{ readonly id: string }>`SELECT id FROM inbox_questions
            WHERE answered_from_message_id = ${messageId} AND id <> ${question.id} LIMIT 1`.pipe(
          Effect.flatMap(found => Schema.decodeUnknownEffect(QuestionIdRows)(found)),
          Effect.map(found => Option.fromUndefinedOr(found[0]?.id)),
          Effect.mapError(storageFailure),
        )
        if (Option.isSome(used))
          return yield* new QuestionRefused({
            message: `message ${messageId} already answers question ${used.value}`,
            hint: 'One reply answers one question: confirm another reply, or answer with the choices.',
          })
      })

    /** Settles an open question as withdrawn and returns its waiting call; null when it settled meanwhile. */
    const withdrawOpen = (question: Question, reason?: string) =>
      Effect.gen(function* () {
        const withdrawn: Question = reason === undefined ? { ...question, status: 'withdrawn' } : { ...question, status: 'withdrawn', withdrawnReason: reason }
        if (!(yield* settle(withdrawn, 'open'))) return null
        yield* closeRelay(withdrawn, outcomeOf(withdrawn))
        const waiter = pending.get(question.id)
        if (waiter !== undefined) yield* Deferred.succeed(waiter, undefined)

        return withdrawn
      })

    /**
     * The older open asks of the same question in the same thread, to the same person: once the newest is answered they
     * are withdrawn as `asked again`, so the agent that asked twice gets one answer and the person answers once.
     */
    const askedBefore = (question: Question) =>
      question.threadId === null
        ? Effect.succeed<ReadonlyArray<Question>>([])
        : Effect.map(
            rows(
              sql<{ readonly question: string }>`SELECT question FROM inbox_questions
                WHERE thread_id = ${question.threadId} AND recipient = ${question.recipient} AND status = 'open' AND id != ${question.id}`,
            ),
            found => found.filter(each => each.question === question.question && each.createdAt <= question.createdAt),
          )

    const answer = (input: typeof questionsAnswer.input.Type) =>
      Effect.gen(function* () {
        const invocation = yield* CurrentInvocation
        if (invocation.participant.kind !== 'human' || invocation.participant.onBehalfOf !== undefined)
          return yield* new QuestionRefused({
            message: 'answering a question is a person’s decision: an agent, a service, a paired device or a peer does not answer for them',
            hint: 'Answer it in the thread, or `notre questions answer` on the installation.',
          })
        const found = yield* byId(yield* resolveId(input.id))
        if (Option.isNone(found)) return yield* notFound(input.id)
        const question = found.value
        yield* readable(question)
        // Confirming the same reply twice is the same answer: it returns what is stored instead of resuming twice.
        if (input.fromMessageId !== undefined && question.answer?.fromMessageId === input.fromMessageId) return question
        const late = question.status === 'expired' && settings.lateAnswers !== false
        if (question.status !== 'open' && !late)
          return yield* new QuestionRefused({
            message: `question ${question.id} is already ${question.status}`,
            hint: 'Nothing to answer; ask the agent again in the thread if needed.',
          })
        const proposal = question.proposal?.messageId === input.fromMessageId ? question.proposal : undefined
        if (input.fromMessageId !== undefined) {
          if (proposal === undefined)
            return yield* new QuestionRefused({
              message: `message ${input.fromMessageId} is not the reply the agent proposed for question ${question.id}`,
              hint: 'Confirm the reply the question card offers, or answer with the choices.',
            })
          yield* replyOfPerson(question, input.fromMessageId)
        }
        // Confirming a proposed reply answers with what the agent read in it, unless the person changed the choice.
        const selected = input.selected ?? (proposal === undefined || input.custom !== undefined ? [] : proposal.selected)
        const unknown = selected.filter(label => !question.options.some(option => option.label === label))
        if (unknown.length > 0)
          return yield* new QuestionRefused({
            message: `not an option: ${unknown.join(', ')}`,
            hint: `Choose among: ${question.options.map(option => option.label).join(', ') || '(no options: answer with custom)'}.`,
          })
        if (!question.multiSelect && selected.length > 1)
          return yield* new QuestionRefused({ message: 'this question takes one choice', hint: 'Pass a single label in selected.' })
        const custom =
          input.custom === undefined || input.custom === ''
            ? input.selected === undefined && input.custom === undefined && proposal !== undefined
              ? proposal.custom
              : null
            : input.custom
        if (custom !== null && !question.allowCustom)
          return yield* new QuestionRefused({ message: 'this question takes one of its options only', hint: 'Pass selected instead of custom.' })
        const recorded = {
          selected,
          custom,
          by: invocation.participant.id,
          at: yield* Clock.currentTimeMillis,
        }
        const answered: Question = {
          ...question,
          status: selected.length === 0 && custom === null ? 'skipped' : 'answered',
          answer: input.fromMessageId === undefined ? recorded : { ...recorded, fromMessageId: input.fromMessageId },
        }
        if (!(yield* settle(answered, late ? 'expired' : 'open', input.fromMessageId)))
          return yield* new QuestionRefused({
            message: `question ${question.id} was answered or expired meanwhile`,
            hint: 'Read it with `notre questions get`.',
          })
        if (late) {
          yield* deliverLate(answered)
          return answered
        }
        const waiter = pending.get(question.id)
        if (waiter !== undefined) yield* Deferred.succeed(waiter, undefined)
        yield* Effect.forEach(yield* askedBefore(answered), older => withdrawOpen(older, 'asked again'), { discard: true })

        return answered
      })

    /**
     * The agent reads one of the person's messages as an answer: it is stored as a proposal and nothing else changes. A
     * claim over a message is not the answer, so the question stays open and no run is woken until the person confirms it.
     */
    const proposeAnswer = (input: typeof questionsProposeAnswer.input.Type) =>
      Effect.gen(function* () {
        const invocation = yield* CurrentInvocation
        if (invocation.participant.kind === 'human')
          return yield* new QuestionRefused({
            message: 'a proposal is the agent’s reading of a reply: a person answers with `questions.answer` instead',
            hint: `Answer it: notre questions answer ${input.id}.`,
          })
        const found = yield* byId(yield* resolveId(input.id))
        if (Option.isNone(found)) return yield* notFound(input.id)
        const question = found.value
        if (question.status !== 'open')
          return yield* new QuestionRefused({
            message: `question ${question.id} is ${question.status}: only an open question takes a proposed answer`,
            hint: 'Ask the agent again if the decision still matters.',
          })
        yield* replyOfPerson(question, input.messageId)
        const selected = input.selected ?? []
        const unknown = selected.filter(label => !question.options.some(option => option.label === label))
        if (unknown.length > 0)
          return yield* new QuestionRefused({
            message: `not an option: ${unknown.join(', ')}`,
            hint: `Choose among: ${question.options.map(option => option.label).join(', ') || '(no options: propose custom)'}.`,
          })
        if (!question.multiSelect && selected.length > 1)
          return yield* new QuestionRefused({ message: 'this question takes one choice', hint: 'Pass a single label in selected.' })
        const custom = input.custom === undefined || input.custom === '' ? null : input.custom
        if (custom !== null && !question.allowCustom)
          return yield* new QuestionRefused({ message: 'this question takes one of its options only', hint: 'Propose selected instead of custom.' })
        const proposed: Question = {
          ...question,
          proposal: { messageId: input.messageId, selected, custom, by: invocation.participant.id, at: yield* Clock.currentTimeMillis },
        }
        if (!(yield* saveOpen(proposed)))
          return yield* new QuestionRefused({ message: `question ${question.id} was answered meanwhile`, hint: 'Read it with `notre questions get`.' })

        return proposed
      })

    /** The agent cancels its own open question: the record stays as `withdrawn`, and the waiting call returns at once. */
    const withdraw = (input: typeof questionsWithdraw.input.Type) =>
      Effect.gen(function* () {
        const invocation = yield* CurrentInvocation
        const found = yield* byId(yield* resolveId(input.id))
        if (Option.isNone(found)) return yield* notFound(input.id)
        const question = found.value
        const agentAsked = invocation.participant.id === question.askedBy
        const personWaits =
          invocation.participant.kind === 'human' &&
          invocation.participant.onBehalfOf === undefined &&
          humanBehind(invocation.participant) === question.recipient
        if (!agentAsked && !personWaits)
          return yield* new QuestionRefused({
            message: `question ${question.id} waits on ${question.recipient}: only the agent that asked it, or that person, withdraws it`,
            hint: 'Answer it instead, or ask the agent to withdraw it.',
          })
        if (question.status !== 'open')
          return yield* new QuestionRefused({
            message: `question ${question.id} is already ${question.status}`,
            hint: 'Nothing to withdraw; read it with `notre questions get`.',
          })
        const withdrawn = yield* withdrawOpen(question)
        if (withdrawn === null)
          return yield* new QuestionRefused({ message: `question ${question.id} changed meanwhile`, hint: 'Read it with `notre questions get`.' })
        // A Skip settles the repeated ask the way an answer does: the person decided it once, for every copy.
        if (input.skipped === true) yield* Effect.forEach(yield* askedBefore(withdrawn), older => withdrawOpen(older, 'asked again'), { discard: true })

        return withdrawn
      })

    /**
     * Appends a typed link by explicit id (`plugins/agent-loop/README.md` op 5): the record never reads a
     * commit's trailers to find it, and stores no proof of its own, so a commit link stays a claim the workstream ledger
     * may prove on trunk. The same kind and value twice is the link already there.
     */
    const link = (input: typeof questionsLink.input.Type) =>
      Effect.gen(function* () {
        const invocation = yield* CurrentInvocation
        const found = yield* byId(yield* resolveId(input.id))
        if (Option.isNone(found)) return yield* notFound(input.id)
        const question = found.value
        const value = input.value.trim()
        const problem = linkValueProblem(input.kind, value)
        if (problem !== undefined)
          return yield* new QuestionRefused({
            message: `a ${input.kind} link to ${value} is not shaped like one: ${problem}`,
            hint: 'Pass the id itself, not a URL or a sentence.',
          })
        if (question.links.some(each => each.kind === input.kind && each.value === value)) return question
        const added: WorkLink = { kind: input.kind, value, by: invocation.participant.id, at: yield* Clock.currentTimeMillis }
        const labelled: WorkLink = input.label === undefined || input.label === '' ? added : { ...added, label: input.label }
        const linked: Question = { ...question, links: [...question.links, labelled] }
        if (!(yield* save(linked)))
          return yield* new QuestionRefused({ message: `question ${question.id} disappeared meanwhile`, hint: 'List questions with `notre questions list`.' })

        return linked
      })

    /** Removes one link: the person may remove any, an agent only a link it added itself. */
    const unlink = (input: typeof questionsUnlink.input.Type) =>
      Effect.gen(function* () {
        const invocation = yield* CurrentInvocation
        const found = yield* byId(yield* resolveId(input.id))
        if (Option.isNone(found)) return yield* notFound(input.id)
        const question = found.value
        const value = input.value.trim()
        const held = question.links.find(each => each.kind === input.kind && each.value === value)
        if (held === undefined)
          return yield* new QuestionRefused({
            message: `question ${question.id} holds no ${input.kind} link to ${value}`,
            hint: 'Read its links with `notre questions get`.',
          })
        const person = invocation.participant.kind === 'human' && invocation.participant.onBehalfOf === undefined
        if (!person && held.by !== invocation.participant.id)
          return yield* new QuestionRefused({
            message: `a ${input.kind} link to ${value} was added by ${held.by}: only that agent or the person removes it`,
            hint: 'Ask the person, or link another id.',
          })
        const unlinked: Question = { ...question, links: question.links.filter(each => each !== held) }
        if (!(yield* save(unlinked)))
          return yield* new QuestionRefused({ message: `question ${question.id} disappeared meanwhile`, hint: 'List questions with `notre questions list`.' })

        return unlinked
      })

    /** The question a `questions.ask` tool call asked: its run and question text are in the thread's model message. */
    const byCall = (threadId: string, callId: string) =>
      Effect.gen(function* () {
        const kernel = yield* Kernel
        const page = yield* kernel
          .invoke(messagesList, { thread: threadId, order: 'desc', limit: 200 })
          .pipe(Effect.orElseSucceed(() => ({ messages: [], next: null })))
        for (const message of page.messages)
          for (const part of message.parts)
            if (part._tag === 'ToolCall' && part.callId === callId) {
              const asked = decodeAskedInput(part.input)
              const stamp = message.parts.flatMap(each =>
                each._tag === 'Extension' && each.kind === 'agent.step' ? Option.toArray(decodeStepStamp(each.data)) : [],
              )
              const runId = stamp[0]?.runId ?? message.correlationId.split('/')[0] ?? ''
              if (Option.isSome(asked)) {
                if (asked.value.questionId !== undefined) return yield* byId(asked.value.questionId)
                return yield* byKey(callKey({ runId, threadId, question: asked.value.question }))
              }
            }

        return Option.none<Question>()
      })

    /**
     * The one list (`plugins/agent-loop/README.md` op 7): this plugin's questions only, because the
     * workstream plugin appends its ask rows through `contribute(questions.board)` — its own ledger, one place to read,
     * and the list is the questions alone when that plugin is off.
     */
    const board = (input: typeof questionsBoard.input.Type) =>
      Effect.gen(function* () {
        const invocation = yield* CurrentInvocation
        const recipient = humanBehind(invocation.participant)
        const status = input.status ?? 'all'
        const limit = input.limit ?? 100
        const threadId = input.threadId ?? null
        const found = yield* rows(
          sql<{ readonly question: string }>`SELECT question FROM inbox_questions
            WHERE (${threadId} IS NULL OR thread_id = ${threadId} OR relay_thread_id = ${threadId})
              AND (${status} = 'all' OR status = ${status})
              AND (${threadId} IS NOT NULL OR recipient = ${recipient})
            ORDER BY created_at DESC, rowid DESC LIMIT ${limit}`,
        )
        const places = threadId === null ? new Map<string, { readonly messageId: string; readonly callId: string }>() : yield* anchorsOfThread(threadId)

        const direction = input.direction ?? 'all'
        const asked = direction === 'me-asked' ? [] : found.map(question => ({ ...questionRowOf(question), anchor: places.get(question.id) ?? null }))
        return questionBoardOf(asked, { now: yield* Clock.currentTimeMillis, viewer: recipient })
      })

    const get = (input: typeof questionsGet.input.Type) =>
      Effect.gen(function* () {
        if (input.id !== undefined) {
          const found = yield* byId(yield* resolveId(input.id))
          if (Option.isSome(found)) return found.value
          return yield* notFound(input.id)
        }
        if (input.threadId === undefined || input.callId === undefined)
          return yield* new QuestionRefused({ message: 'name a question', hint: 'Pass id, or threadId and callId.' })
        const anchored = yield* anchorOfCall(input.threadId, input.callId)
        if (Option.isSome(anchored)) {
          const found = yield* byId(anchored.value)
          if (Option.isSome(found)) return found.value
        }
        const found = yield* byCall(input.threadId, input.callId)
        if (Option.isSome(found)) return found.value
        return yield* notFound(`for call ${input.callId}`)
      })

    const list = (input: typeof questionsList.input.Type) =>
      Effect.gen(function* () {
        const invocation = yield* CurrentInvocation
        const recipient = humanBehind(invocation.participant)
        const status = input.status ?? 'open'
        const limit = input.limit ?? 50
        const threadId = input.threadId ?? null
        return yield* rows(
          sql<{ readonly question: string }>`SELECT question FROM inbox_questions WHERE recipient = ${recipient}
              AND (${status} = 'all' OR status = ${status}) AND (${threadId} IS NULL OR thread_id = ${threadId} OR relay_thread_id = ${threadId})
              ORDER BY created_at DESC, rowid DESC LIMIT ${limit}`,
        )
      })

    return [
      contribute(questionsAsk).impl({ name: 'sqlite', strength: 'default', run: ask }),
      contribute(questionsAnswer).impl({ name: 'sqlite', strength: 'default', run: answer }),
      contribute(questionsProposeAnswer).impl({ name: 'sqlite', strength: 'default', run: proposeAnswer }),
      contribute(questionsWithdraw).impl({ name: 'sqlite', strength: 'default', run: withdraw }),
      contribute(questionsLink).impl({ name: 'sqlite', strength: 'default', run: link }),
      contribute(questionsUnlink).impl({ name: 'sqlite', strength: 'default', run: unlink }),
      contribute(questionsGet).impl({ name: 'sqlite', strength: 'default', run: get }),
      contribute(questionsList).impl({ name: 'sqlite', strength: 'default', run: list }),
      contribute(questionsBoard).impl({ name: 'sqlite', strength: 'default', run: board }),
      whenLoaded(pendingHold),
      contributeUi({ plugin: 'agent-loop', part: 'questions', entries: [questionsPanel, questionsCard, askToolView, questionTimelineCard] }),
      whenLoaded(exposures),
    ]
  })
