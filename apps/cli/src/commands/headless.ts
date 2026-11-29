import { agentsList } from '@maocode/agent-loop/contracts'
import { type KernelShape, PlainError } from '@maocode/kernel'
import { usageReport } from '@maocode/observability/contracts'
import { messagesList, threadsCreate, threadsGet, threadsList } from '@maocode/threads/contracts'
import { approvalsSetMode } from '@maocode/tools-core/contracts'
import { Clock, Effect, FileSystem, Schema, SchemaRepresentation, Stdio, Stream } from 'effect'
import { cliErrors, type CliFailure } from '../errors.ts'
import { formats } from '../format.ts'
import { expandMentions } from '../mentions.ts'
import { Output } from '../output.ts'
import { withCliRuntime } from '../runtime.ts'
import { type Emitted, turns, type TurnOutcome } from '../turn.ts'
import { turnRender } from '../turn-render.ts'
import { titleOf } from './chat.ts'

const outputFormats = ['text', 'json', 'stream-json'] as const
type OutputFormat = (typeof outputFormats)[number]

const permissionModes = ['ask', 'auto-edit', 'full-access', 'full-auto'] as const
type PermissionMode = (typeof permissionModes)[number]

export interface HeadlessOptions {
  /** The positional prompt; `undefined` or `-` reads stdin. */
  readonly prompt: string | undefined
  readonly outputFormat: OutputFormat
  /** `-c`: the most recently updated thread of this project. */
  readonly continueLast: boolean
  /** `--resume <threadId>`. */
  readonly resume: string | undefined
  readonly agent: string | undefined
  readonly model: string | undefined
  readonly yes: boolean
  /** Sets the thread's approval mode (`approvals.setMode`) before the turn. */
  readonly permissionMode: PermissionMode | undefined
  readonly workspace: boolean
  /** A JSON Schema the final answer must match; the decoded value is `structured_output`. */
  readonly jsonSchema: string | undefined
  /** stream-json: also emit reasoning deltas and the run journal's activity events. */
  readonly includePartialMessages: boolean
}

const readPrompt = (prompt: string | undefined) =>
  Effect.gen(function* () {
    if (prompt !== undefined && prompt !== '-') return prompt
    const stdio = yield* Stdio.Stdio
    if (prompt === undefined && (yield* stdio.stdinIsTerminal))
      return yield* cliErrors.failure(
        'no prompt: -p needs the prompt as an argument or on stdin',
        'Run `mao -p "<prompt>"`, or pipe it: `printf "<prompt>" | mao -p`.',
        'missing_required',
      )
    const text = yield* Stream.mkString(Stream.decodeText(stdio.stdin)).pipe(
      Effect.mapError(error => cliErrors.failure(`stdin could not be read: ${error.message}`, 'Pass the prompt as an argument instead.')),
    )
    if (text.trim().length === 0)
      return yield* cliErrors.failure('the prompt on stdin is empty', 'Pipe a non-empty prompt, or pass it as an argument.', 'missing_required')
    return text
  })

/** `--json-schema` takes the schema inline; a value that is not JSON is read as a file path (`--json-schema schema.json`). */
const loadSchema = (value: string) =>
  Effect.gen(function* () {
    const text = value.trimStart().startsWith('{') ? value : yield* readFile(value)
    const parsed = yield* formats
      .parseJsonPayload(text)
      .pipe(
        Effect.mapError(error =>
          cliErrors.failure(`--json-schema is not JSON: ${error.message}`, 'Pass a JSON Schema object or a path to one.', 'invalid_value'),
        ),
      )
    const JsonObject = Schema.Record(Schema.String, Schema.Unknown)
    const document = yield* Schema.decodeUnknownEffect(JsonObject)(parsed).pipe(
      Effect.mapError(() =>
        cliErrors.failure('--json-schema must be a JSON Schema object', 'Pass e.g. \'{"type":"object","properties":{…}}\'.', 'invalid_value'),
      ),
    )
    const definitions = yield* Schema.decodeUnknownEffect(Schema.UndefinedOr(Schema.Record(Schema.String, JsonObject)))(document['$defs']).pipe(
      Effect.orElseSucceed(() => undefined),
    )
    const schema = SchemaRepresentation.fromJsonSchemaDocument({ dialect: 'draft-2020-12', schema: document, definitions: definitions ?? {} })
    return { text: JSON.stringify(document), schema }
  })

const readFile = (file: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    return yield* fs
      .readFileString(file)
      .pipe(
        Effect.mapError(() => cliErrors.failure(`--json-schema file ${file} cannot be read`, 'Pass the schema inline or a readable path.', 'invalid_value')),
      )
  })

/** The final answer as JSON: the whole text, or the first fenced block when the model wrapped it. */
const extractJson = (text: string): string => {
  const fenced = /```(?:json)?\s*\n([\s\S]*?)```/u.exec(text)
  return (fenced?.[1] ?? text).trim()
}

const structuredOutput = (schema: Schema.Top, answer: string) =>
  Effect.gen(function* () {
    const parsed = yield* formats
      .parseJsonPayload(extractJson(answer))
      .pipe(
        Effect.mapError(() =>
          cliErrors.failure(
            'the final answer is not JSON, so it cannot match --json-schema',
            'Retry, or make the prompt ask for JSON only; the text is in `result`.',
          ),
        ),
      )
    if (!Schema.is(schema)(parsed))
      return yield* cliErrors.failure(
        'the final answer does not match --json-schema',
        'Retry, or loosen the schema; the raw answer is in `result` (`--output-format json`).',
      )
    return parsed
  })

/** Tokens and cost of this turn, from the usage ledger (every model call records one entry). */
const usageOf = (kernel: KernelShape, threadId: string, since: number) =>
  kernel.invoke(usageReport, { groupBy: 'thread', thread: threadId, from: since }).pipe(
    Effect.map(report =>
      report.groups.reduce(
        (total, group) => ({
          input_tokens: total.input_tokens + group.inputTokens,
          output_tokens: total.output_tokens + group.outputTokens,
          cached_tokens: total.cached_tokens + group.cachedTokens,
          cost_micros: total.cost_micros + group.costMicros,
        }),
        { input_tokens: 0, output_tokens: 0, cached_tokens: 0, cost_micros: 0 },
      ),
    ),
    Effect.orElseSucceed(() => ({ input_tokens: 0, output_tokens: 0, cached_tokens: 0, cost_micros: 0 })),
  )

const subtypeOf = (state: string) => {
  switch (state) {
    case 'completed':
      return 'success'
    case 'cancelled':
      return 'error_cancelled'
    case 'waitingApproval':
      return 'error_waiting_approval'
    // An agent turn parks in `waiting` only when a review gate holds it: `mao review list` shows the decision to make.
    case 'waiting':
      return 'error_waiting_review'
    default:
      return 'error_during_execution'
  }
}

/** Runs whose kind says an external CLI agent: their answer lands in the thread, never in the agent event stream. */
const externalRunPrefix = 'agent.external.'

/**
 * What an external agent answered in this turn: the text parts of the messages it posted to the thread since the turn
 * started (`author.kind` agent, so the prompt and the run's journal stay out). `runs.watch` carries its lifecycle, and
 * agent-runtimes posts each CLI answer as a message, so the stream alone is empty for these runs.
 */
const answerFromThread = (kernel: KernelShape, threadId: string, since: number) =>
  kernel.invoke(messagesList, { thread: threadId, limit: 500 }).pipe(
    Effect.map(page =>
      page.messages
        .filter(message => message.author.kind === 'agent' && message.at >= since)
        .flatMap(message => message.parts.flatMap(part => (part._tag === 'Text' ? [part.text] : [])))
        .join('\n')
        .trim(),
    ),
    Effect.orElseSucceed(() => ''),
  )

/** The thread this turn posts to: `--resume`, `-c` (latest in the project), or a new one titled from the prompt. */
const threadFor = (kernel: KernelShape, options: HeadlessOptions, project: string, prompt: string) =>
  Effect.gen(function* () {
    if (options.resume !== undefined && options.resume.length > 0)
      return yield* kernel.invoke(threadsGet, { thread: options.resume }).pipe(Effect.mapError(cliErrors.renderError))
    if (options.continueLast || options.resume === '') {
      const page = yield* kernel.invoke(threadsList, { project, limit: 1 }).pipe(Effect.mapError(cliErrors.renderError))
      const [latest] = page.threads
      if (latest === undefined)
        return yield* cliErrors.failure(
          `no thread in ${project} to continue`,
          'Drop -c to start a new thread, or pass --resume <threadId> (`mao threads list`).',
          'not_found',
        )
      return latest
    }
    return yield* kernel.invoke(threadsCreate, { title: titleOf(prompt), project }).pipe(Effect.mapError(cliErrors.renderError))
  })

/**
 * `mao -p`: one headless turn (Claude Code's `-p` contract). `text` streams the answer to stdout; `json` prints one
 * result object; `stream-json` prints one JSON line per event, then the result. The thread and run are durable:
 * `mao -c -p …` continues the same thread, `mao runs show <runId>` inspects the run.
 */
export const runHeadless = (options: HeadlessOptions) => {
  if (options.continueLast && options.resume !== undefined)
    return Effect.fail(
      cliErrors.failure('-c and --resume both pick a thread', 'Use one: -c for the latest thread here, --resume [<id>] for a given thread.', 'invalid_value'),
    )
  if (options.workspace && (options.continueLast || options.resume !== undefined))
    return Effect.fail(cliErrors.failure('--workspace creates a workspace with a new thread', 'Drop -c/--resume, or drop --workspace.', 'invalid_value'))
  return Effect.gen(function* () {
    const prompt = yield* readPrompt(options.prompt)
    const schema = options.jsonSchema === undefined ? undefined : yield* loadSchema(options.jsonSchema)
    return yield* withCliRuntime(
      ({ kernel, project }) =>
        Effect.gen(function* () {
          const out = yield* Output
          const startedAt = yield* Clock.currentTimeMillis
          const thread = yield* threadFor(kernel, options, project, prompt)
          if (options.resume === '') yield* out.status(`[--resume with no thread: continuing the most recent thread ${thread.id}]`)
          if (options.permissionMode !== undefined)
            yield* kernel
              .invoke(approvalsSetMode, { level: 'thread', id: thread.id, mode: options.permissionMode })
              .pipe(Effect.mapError(cliErrors.renderError))
          const expanded = yield* expandMentions({ text: prompt, project })
          const parts =
            schema === undefined
              ? expanded.parts
              : [
                  ...expanded.parts,
                  {
                    _tag: 'Text' as const,
                    text: `Answer with only one JSON value, no prose, matching this JSON Schema:\n${schema.text}`,
                  },
                ]
          const agents = yield* kernel.invoke(agentsList, {}).pipe(Effect.mapError(cliErrors.renderError))
          const agent = agents.find(candidate => (options.agent === undefined ? candidate.isDefault : candidate.id === options.agent))
          const model = options.model ?? agent?.model ?? null

          const transcript = turns.transcript()
          const streamLine = (emitted: Emitted, seq: number, at: number) =>
            out.line(
              JSON.stringify({ type: emitted.event.type, seq, at, session_id: thread.id, threadId: thread.id, runId: emitted.runId, ...payloadOf(emitted) }),
            )
          const emitter = yield* turns.sequencedEmitter((emitted: Emitted, seq: number) =>
            Effect.gen(function* () {
              if (options.outputFormat === 'text') return yield* turnRender.textRenderer(transcript.push)(emitted)
              transcript.push(emitted.event)
              if (options.outputFormat !== 'stream-json') return
              const partial = emitted.event.type === 'reasoning_delta' || emitted.event.type === 'run_activity'
              if (partial && !options.includePartialMessages) return
              yield* streamLine(emitted, seq, yield* Clock.currentTimeMillis)
            }),
          )
          if (options.outputFormat === 'stream-json')
            yield* out.line(
              JSON.stringify({
                type: 'system',
                subtype: 'init',
                seq: 0,
                at: startedAt,
                session_id: thread.id,
                threadId: thread.id,
                runId: null,
                agent: agent?.id ?? options.agent ?? null,
                model,
                cwd: project,
                attached: expanded.attached,
              }),
            )
          if (expanded.attached.length > 0 && options.outputFormat === 'text') yield* out.status(`[attached ${expanded.attached.join(', ')}]`)

          const result = (outcome: TurnOutcome | undefined, failure: CliFailure | undefined, structured: unknown, answer: string) =>
            Effect.gen(function* () {
              const usage = yield* usageOf(kernel, thread.id, startedAt)
              const state = outcome?.run.state ?? 'failed'
              const finishedAt = yield* Clock.currentTimeMillis
              // An external agent's one CLI turn is one turn, even though no step event announced it.
              const counted = outcome?.steps ?? 0
              const external = outcome !== undefined && outcome.run.kind.startsWith(externalRunPrefix)
              return {
                type: 'result',
                subtype: failure === undefined ? subtypeOf(state) : 'error',
                is_error: failure !== undefined || state !== 'completed',
                result: answer,
                ...(structured === undefined ? {} : { structured_output: structured }),
                session_id: thread.id,
                threadId: thread.id,
                runId: outcome?.run.runId ?? null,
                state,
                reason: outcome?.run.reason ?? null,
                num_turns: external && state === 'completed' ? Math.max(1, counted) : counted,
                duration_ms: finishedAt - startedAt,
                usage: { input_tokens: usage.input_tokens, output_tokens: usage.output_tokens, cached_tokens: usage.cached_tokens },
                total_cost_usd: usage.cost_micros / 1_000_000,
                ...(failure === undefined ? {} : { error: { code: failure.code, message: failure.message, hint: failure.hint } }),
              }
            })

          const turn = yield* turns
            .run({
              kernel,
              threadId: thread.id,
              start: { _tag: 'message', parts, attachments: expanded.attachments },
              agent: options.agent,
              model: options.model,
              decide: turnRender.oneShotDecide({ yes: options.yes, interactive: options.outputFormat === 'text' }),
              emit: emitter.emit,
            })
            .pipe(Effect.result)

          if (turn._tag === 'Failure') {
            // A failed turn can still have answered before it failed: the thread holds it.
            const partial = yield* answerFromThread(kernel, thread.id, startedAt)
            if (options.outputFormat === 'json') yield* out.line(JSON.stringify(yield* result(undefined, turn.failure, undefined, partial)))
            if (options.outputFormat === 'stream-json')
              yield* out.line(
                JSON.stringify({
                  ...(yield* result(undefined, turn.failure, undefined, partial)),
                  seq: yield* emitter.next,
                  at: yield* Clock.currentTimeMillis,
                }),
              )
            return yield* turn.failure
          }
          const outcome = turn.success
          // The event transcript holds a native loop's answer. An external agent posts its answer as thread messages, so
          // the printer reads it back there instead of printing an empty `result`.
          const answer =
            transcript.text() === '' && outcome.run.kind.startsWith(externalRunPrefix)
              ? yield* answerFromThread(kernel, thread.id, startedAt)
              : transcript.text()
          const structured =
            schema !== undefined && outcome.run.state === 'completed'
              ? yield* structuredOutput(schema.schema, transcript.finalAnswer() === '' ? answer : transcript.finalAnswer()).pipe(Effect.result)
              : undefined
          const failure = structured?._tag === 'Failure' ? structured.failure : undefined
          const summary = yield* result(outcome, failure, structured?._tag === 'Success' ? structured.success : undefined, answer)
          if (options.outputFormat === 'json') yield* out.line(JSON.stringify(summary))
          if (options.outputFormat === 'stream-json')
            yield* out.line(JSON.stringify({ ...summary, seq: yield* emitter.next, at: yield* Clock.currentTimeMillis }))
          if (options.outputFormat === 'text') {
            // Nothing streamed the answer (an external agent publishes no deltas), so print it before the run line.
            if (transcript.text() === '' && answer !== '') yield* out.line(answer)
            yield* out.status(`run ${outcome.run.runId}: ${outcome.run.state}`)
          }
          if (failure !== undefined) return yield* failure
          return yield* stateFailure(outcome)
        }),
      // Every capability (the full profile), like `chat`: a parked turn resumes on the same plugin set it pinned.
      { autoWorkspace: options.workspace },
    )
  })
}

/** A run that did not complete is a failed command: `failed` exits 1, `cancelled` 130, each with how to look or retry. */
const stateFailure = (outcome: TurnOutcome) => {
  const run = outcome.run
  if (run.state === 'completed') return Effect.void
  if (run.state === 'cancelled')
    return Effect.fail(
      cliErrors.failure(
        `the turn was cancelled${run.reason === null ? '' : `: ${PlainError.sentence(run.reason)}`}`,
        `Continue the thread with \`mao -c -p "<prompt>"\`.`,
        'cancelled',
        run.reason ?? undefined,
      ),
    )
  if (run.state === 'waiting')
    return Effect.fail(
      cliErrors.failure(
        'the turn is held for review',
        `Decide it with \`mao review list\`, then \`mao review accept|changes|reject <review>\`; the run continues or ends from there.`,
        'not_applied',
      ),
    )
  // One sentence, one next step: the run line above already says which run, and `detail` keeps the cause `mao runs show` prints.
  // A reason can carry the recovery its provider classified (`sentence — hint`): that hint wins over the generic retry.
  const [reason = '', ...rest] = (run.reason ?? '').split(' — ')
  const classified = rest.join(' — ').trim()
  return Effect.fail(
    cliErrors.failure(
      PlainError.sentence(reason),
      classified.length > 0 ? classified : `Run \`mao runs show ${run.runId}\` to see why, or \`mao runs retry ${run.runId}\` to try it again.`,
      'operation_failed',
      run.reason ?? undefined,
    ),
  )
}

/** The event's own fields for a stream-json line (its `type` is already on the line). */
const payloadOf = (emitted: Emitted): Record<string, unknown> => {
  const event = emitted.event
  switch (event.type) {
    case 'step_start':
      return { step: event.step }
    case 'delta':
    case 'reasoning_delta':
      return { text: event.text }
    case 'tool_call':
      return { callId: event.callId, operationId: event.operationId, input: event.input }
    case 'tool_result':
      return { callId: event.callId, is_error: event.isError }
    case 'approval':
      return { callId: event.callId, reason: event.reason }
    case 'compacted':
      return { pruned: event.pruned, summarizedThrough: event.summarizedThrough }
    case 'step_finish':
      return { step: event.step, finishReason: event.finishReason }
    case 'turn_finish':
      return { stopReason: event.stopReason }
    case 'run':
      return { state: event.state, reason: event.reason }
    case 'run_activity':
      return { name: event.name, status: event.status, error: event.error }
    case 'run_compensation':
      return { state: event.state, steps: event.steps, error: event.error }
    case 'steer':
      return { messageId: event.messageId, mode: event.mode, state: event.state }
  }
}
