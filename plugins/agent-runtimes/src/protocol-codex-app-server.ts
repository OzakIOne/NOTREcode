import { codexProtocolId, ExternalAgentFailure, type ExternalEvent, type ExternalImage, type ExternalProtocol } from '@maocode/agent-runtime-contracts'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { Cause, Effect, Option, Queue, Ref, Schema, type Scope, Stream } from 'effect'
import type { PermissionRequest, ProcessRequest, StartedCli } from './process.ts'
import { codexConfigArgs } from './codex-config.ts'
import { codexFailureMessage } from './codex-failure.ts'
import { jsonOf, short } from './protocol-lines.ts'
import { codexToolViews } from './tool-views.ts'

/**
 * Codex's app-server protocol: one `codex app-server` process per thread, JSON-RPC over stdio, `thread/start` once and
 * `turn/start` per turn, the stored thread id resumed on the next process.
 *
 * The message shapes are the ones this repository already records: the handshake (`initialize`, `initialized`,
 * `account/rateLimits/read`) in `plugins/ai-accounts/src/drivers.ts:328-336`, the rest (`thread/start`, `turn/start`,
 * `item/started|completed`, `turn/completed`, `error`, with camelCase items: `agentMessage`, `reasoning`,
 * `commandExecution`, `fileChange`, `mcpToolCall`, `webSearch`) mapped from t3code's `packages/effect-codex-app-server`
 * in `plugins/agent-runtimes/README.md`. `codex exec --json` stays the default protocol of the `codex`
 * runtime, which runs a local turn whose mode asks here instead (exec cannot ask mid-turn); a profile chooses this
 * one for every turn by naming `codex-app-server`, which resolves it from `builtinProtocols`.
 *
 * A turn of this protocol runs through `codexAppServerThread`, which owns one process per thread (an app-server outlives
 * the turn it ran, and `runExternalProcess` waits for its process to exit), while the descriptor below names the CLI and
 * decodes its notifications. Golden rule 7 holds either way: the server is the CLI the user signed into, and this module
 * never reads or passes a Codex token.
 *
 * Approvals: a turn that hands `permissions` asks the person about each call the server asks about, on the run's own
 * approval card while the server waits (`ask` mode: `untrusted` and read-only; `auto-edit`: `on-request` and writable).
 * Without it the thread is opened with the policy that never asks, in a read-only sandbox unless the thread's mode is
 * `full-access`, and a request the server sends anyway is declined rather than left waiting.
 */
const codexAppServerProtocolId = 'codex-app-server'

const clientInfo = { name: 'maocode', title: 'maocode', version: '0.1.0' } as const

/** stderr kept for a failure's reason: enough for the server's own error, never the whole transcript. */
const stderrLines = 20

/**
 * The policy a thread opens with when nobody can answer: Codex's own default (`on-request`) asks before a command runs,
 * and an ask nobody answers would hang the turn. `never` runs the thread's commands inside its sandbox without asking,
 * which is what `codex exec` does for a turn.
 */
const approvalPolicy = 'never'

/**
 * The sandbox a thread opens in: read-only, exactly like `codex exec --sandbox read-only`, unless the thread's mode opted
 * out of asking (`full-access`): then nothing is sandboxed, like `codex exec --dangerously-bypass-approvals-and-sandbox`.
 * `workspace-write` alone would still ask to escalate a write outside the workspace, which nothing here answers.
 */
const sandbox = (fullAccess: boolean) => (fullAccess ? 'danger-full-access' : 'read-only')

/** The decision an approval ask is answered with: the one answer that runs nothing and keeps the turn moving. */
const declineDecision = 'decline'

const JsonRpcError = Schema.Struct({ code: Schema.optionalKey(Schema.Number), message: Schema.String })

/**
 * One line the server wrote: a reply (`id` and `result` or `error`), a notification (a `method`), or a server-initiated
 * request (an `id` and a `method`), which on this protocol is an approval ask — answered below with a decline.
 */
const ServerMessage = Schema.Struct({
  id: Schema.optionalKey(Schema.Union([Schema.Number, Schema.String])),
  method: Schema.optionalKey(Schema.String),
  params: Schema.optionalKey(Schema.Json),
  result: Schema.optionalKey(Schema.Json),
  error: Schema.optionalKey(JsonRpcError),
})
type ServerMessage = typeof ServerMessage.Type
const decodeServerMessage = Schema.decodeUnknownOption(ServerMessage)

const CodexItem = Schema.Union([
  Schema.Struct({ id: Schema.String, type: Schema.Literal('agentMessage'), text: Schema.String }),
  Schema.Struct({
    id: Schema.String,
    type: Schema.Literal('reasoning'),
    // `text` on a reconciled entry; `summary`/`content` on a live one.
    text: Schema.optionalKey(Schema.String),
    summary: Schema.optionalKey(Schema.Array(Schema.String)),
    content: Schema.optionalKey(Schema.Array(Schema.String)),
  }),
  Schema.Struct({
    id: Schema.String,
    type: Schema.Literal('commandExecution'),
    command: Schema.String,
    aggregatedOutput: Schema.optionalKey(Schema.NullOr(Schema.String)),
    exitCode: Schema.optionalKey(Schema.NullOr(Schema.Number)),
    status: Schema.optionalKey(Schema.NullOr(Schema.String)),
  }),
  Schema.Struct({
    id: Schema.String,
    type: Schema.Literal('fileChange'),
    changes: Schema.Json,
    status: Schema.optionalKey(Schema.NullOr(Schema.String)),
  }),
  Schema.Struct({
    id: Schema.String,
    type: Schema.Literal('mcpToolCall'),
    server: Schema.String,
    tool: Schema.String,
    arguments: Schema.optionalKey(Schema.Json),
    result: Schema.optionalKey(Schema.Json),
    error: Schema.optionalKey(Schema.Json),
    status: Schema.optionalKey(Schema.NullOr(Schema.String)),
  }),
  Schema.Struct({ id: Schema.String, type: Schema.Literal('webSearch'), query: Schema.optionalKey(Schema.String) }),
])

const CodexUsage = Schema.Struct({
  inputTokens: Schema.Number,
  cachedInputTokens: Schema.optionalKey(Schema.Number),
  outputTokens: Schema.Number,
  reasoningOutputTokens: Schema.optionalKey(Schema.Number),
})

const ItemCompleted = Schema.Struct({ item: CodexItem })
const ThreadStarted = Schema.Struct({ threadId: Schema.String })
const TurnCompleted = Schema.Struct({
  turn: Schema.Struct({ id: Schema.optionalKey(Schema.String), status: Schema.optionalKey(Schema.String) }),
})
/** `total` is the whole thread's so far (a resumed thread included); `last` is the newest model response's own. */
const TokenUsageUpdated = Schema.Struct({ tokenUsage: Schema.Struct({ last: CodexUsage }) })
const decodeTokenUsageUpdated = Schema.decodeUnknownOption(TokenUsageUpdated)
const TurnError = Schema.Struct({ error: JsonRpcError })
const ThreadReply = Schema.Struct({ thread: Schema.Struct({ id: Schema.String }) })

const decodeItemCompleted = Schema.decodeUnknownOption(ItemCompleted)
const decodeThreadStarted = Schema.decodeUnknownOption(ThreadStarted)
const decodeTurnCompleted = Schema.decodeUnknownOption(TurnCompleted)
const decodeTurnError = Schema.decodeUnknownOption(TurnError)
const decodeThreadReply = Schema.decodeUnknownOption(ThreadReply)

/**
 * A normal end, which nobody needs to hear about: the owner closed the fiber (an interruption), or a producer finished
 * its stream and signaled `Cause.Done`, which is how an ended queue reads.
 */
const endedNormally = (cause: Cause.Cause<unknown>): boolean =>
  Cause.hasInterruptsOnly(cause) || cause.reasons.every(reason => Cause.isFailReason(reason) && Cause.isDone(reason.error))

/**
 * What a reader fiber of this session does with the cause that ended it. An end that is normal stays quiet; anything
 * else — a defect in a line handler, a stream that stopped, a failure carrying what the server said — would otherwise
 * vanish with the fiber, and the turn would wait on a reader that is gone for a reason nothing recorded. Logging is
 * best effort and never a new exit: the fiber's owner still decides whether the session ends.
 *
 * `Debug` is for the fiber whose failure is expected on every close: reading the exit code of a session the scope just
 * SIGTERMed fails as a `PlatformError`, and that is not a fact worth a warning on each turn.
 */
// oxlint-disable-next-line antislop/no-export-bag -- the one reader-cause seam: five session fibers end through it, and the test drives this guard, not a copy.
export const logUnlessNormalEnd =
  (what: string, level: 'Warn' | 'Debug' = 'Warn') =>
  <E>(cause: Cause.Cause<E>): Effect.Effect<void> =>
    endedNormally(cause) ? Effect.void : level === 'Debug' ? Effect.logDebug(what, cause) : Effect.logWarning(what, cause)

/** A completed item as the events it publishes: a call and its result together, never a call without an answer. */
const itemEvents = (item: typeof CodexItem.Type): ReadonlyArray<ExternalEvent> => {
  if (item.type === 'agentMessage') return [{ _tag: 'Text', text: item.text }]
  if (item.type === 'reasoning') return [{ _tag: 'Reasoning', text: item.text ?? [...(item.summary ?? []), ...(item.content ?? [])].join('\n') }]
  if (item.type === 'commandExecution')
    return [
      { _tag: 'ToolCall', callId: item.id, tool: 'shell', input: { command: item.command } },
      {
        _tag: 'ToolResult',
        callId: item.id,
        output: { output: item.aggregatedOutput ?? null, exitCode: item.exitCode ?? null, status: item.status ?? null },
        isError: item.exitCode !== undefined && item.exitCode !== null && item.exitCode !== 0,
      },
    ]
  if (item.type === 'fileChange')
    return [
      { _tag: 'ToolCall', callId: item.id, tool: 'file_change', input: { changes: item.changes } },
      { _tag: 'ToolResult', callId: item.id, output: { status: item.status ?? null }, isError: item.status === 'failed' },
    ]
  if (item.type === 'mcpToolCall')
    return [
      { _tag: 'ToolCall', callId: item.id, tool: `${item.server}/${item.tool}`, input: item.arguments ?? null },
      {
        _tag: 'ToolResult',
        callId: item.id,
        output: { result: item.result ?? null, error: item.error ?? null, status: item.status ?? null },
        // Codex writes `"error": null` on every call that succeeded.
        isError: (item.error !== undefined && item.error !== null) || item.status === 'failed',
      },
    ]
  return [{ _tag: 'ToolCall', callId: item.id, tool: 'web_search', input: { query: item.query ?? null } }]
}

/** stderr as a failure message carries it: the server's last lines, bounded. */
const tail = (lines: ReadonlyArray<string>) => short(lines.slice(-stderrLines).join('\n'), 2_000)

/**
 * What one server line says as runtime events, or null when it says nothing this protocol publishes (a reply, an
 * `item/started` the completed item will carry, a method a newer server added). A `turn/completed` that failed becomes
 * a `Failure`, so a turn the CLI refused is not silently empty.
 */
const notificationEvents = (message: ServerMessage): ReadonlyArray<ExternalEvent> | null => {
  if (message.method === 'thread/started') {
    const decoded = decodeThreadStarted(message.params)
    return Option.isSome(decoded) ? [{ _tag: 'Session', sessionId: decoded.value.threadId }] : null
  }
  if (message.method === 'item/completed') {
    const decoded = decodeItemCompleted(message.params)
    return Option.isSome(decoded) ? itemEvents(decoded.value.item) : null
  }
  // codex-cli 0.174 reports spend per model response, never on `turn/completed` (recorded 2026-12-07): each response's own
  // `last` adds up to the turn, where `total` would count every earlier turn of the thread again.
  if (message.method === 'thread/tokenUsage/updated') {
    const decoded = decodeTokenUsageUpdated(message.params)
    if (Option.isNone(decoded)) return null
    const usage = decoded.value.tokenUsage.last
    return [
      {
        _tag: 'Usage',
        provider: codexProtocolId,
        model: null,
        inputTokens: Math.trunc(usage.inputTokens),
        outputTokens: Math.trunc(usage.outputTokens),
        cachedTokens: Math.trunc(usage.cachedInputTokens ?? 0),
        costMicros: 0,
      },
    ]
  }
  if (message.method === 'turn/completed') {
    const decoded = decodeTurnCompleted(message.params)
    if (Option.isNone(decoded)) return null
    return decoded.value.turn.status === 'failed' ? [{ _tag: 'Failure', message: 'codex app-server reported the turn failed' }] : []
  }
  if (message.method === 'error') {
    const decoded = decodeTurnError(message.params)
    return Option.isSome(decoded) ? [{ _tag: 'Failure', message: short(codexFailureMessage(decoded.value.error.message), 2_000) }] : null
  }
  return null
}

/** Whether a line ends the turn being read: its completion, or the error the server reported instead. */
const endsTurn = (message: ServerMessage) => message.method === 'turn/completed' || message.method === 'error'

/**
 * Whether the line is a request the server is waiting on — an approval ask (`item/commandExecution/requestApproval`,
 * `item/fileChange/requestApproval`, `applyPatchApproval`): it carries both an `id` and a `method`, which a notification
 * never does. An answer is the only way the server's turn continues.
 */
const isApprovalRequest = (message: ServerMessage) => message.id !== undefined && message.method !== undefined && message.method.endsWith('/requestApproval')

const ApprovalParams = Schema.Record(Schema.String, Schema.Json)
const noParams: typeof ApprovalParams.Type = {}

/**
 * The call an approval ask is about, named like its row (`shell`, `file_change`): the request's own fields but the ids,
 * which the row already carries.
 */
const permissionOf = (message: ServerMessage): PermissionRequest => {
  const fields: typeof ApprovalParams.Type = Option.getOrElse(Schema.decodeUnknownOption(ApprovalParams)(message.params), () => noParams)
  const input = Object.fromEntries(Object.entries(fields).filter(([name]) => name !== 'threadId' && name !== 'turnId' && name !== 'itemId'))
  const itemId = fields['itemId']
  return {
    callId: typeof itemId === 'string' ? itemId : String(message.id),
    tool: message.method?.startsWith('item/fileChange') === true ? 'file_change' : 'shell',
    input,
  }
}

/**
 * The protocol descriptor: the id a profile names, the CLI it launches and the decoding of its notifications. Its
 * `args` are the server's own command line; a turn is a `turn/start` on the running process, which is what
 * `codexAppServerThread` writes, so `stdin` carries nothing (`runExternalProcess` starts one process per turn and
 * waits for its exit, which an app-server never gives).
 */
export const codexAppServerProtocol: ExternalProtocol = {
  id: codexAppServerProtocolId,
  toolViews: codexToolViews,
  binary: 'codex',
  defaultModel: 'codex',
  args: () => ['app-server'],
  stdin: () => null,
  images: true,
  promptOnSession: true,
  parseLine: line =>
    Option.flatMap(jsonOf(line), json => Option.flatMap(decodeServerMessage(json), message => Option.fromNullishOr(notificationEvents(message)))),
}

export interface CodexAppServerOptions {
  readonly spawner: ChildProcessSpawner.ChildProcessSpawner['Service']
  /** The CLI to run, resolved on `PATH`; a runtime setting overrides it. */
  readonly binary: string
  /** Extra arguments, before the server's own `app-server`. */
  readonly extraArgs?: ReadonlyArray<string>
  /** The thread's workspace: the server runs there, as `codex exec` does. */
  readonly cwd: string
  /** Selects the account's CLI profile: a string sets a variable, null removes an inherited one. */
  readonly environment?: Readonly<Record<string, string | null>>
  /** The model the runtime asks for; the CLI's own default when null. */
  readonly model?: string | null
  /** The thread id the last turn stored: the server resumes it. Null starts a thread. */
  readonly threadId?: string | null
  /**
   * The thread's approval mode lets every tool run unasked; only then may the thread open writable. Absent or false opens
   * read-only, because this transport cannot park a write for a person.
   */
  readonly fullAccess?: boolean
  /**
   * The person answers each call the server asks about, on the run's approval card: the thread opens under a policy that
   * asks (`untrusted` and read-only, or `on-request` and writable when `edits` run unasked, t3code's mapping) instead of
   * one that never does. Absent keeps the never-asking, read-only thread.
   */
  readonly permissions?: { readonly ask: (request: PermissionRequest) => Effect.Effect<boolean>; readonly edits: boolean } | undefined
  /** Registers the way to stop the server (an interrupt); the release below drops it. */
  readonly register?: (started: StartedCli) => void
  readonly unregister?: () => void
}

/** One thread's live server: the thread it runs and the turns it answers. */
export interface CodexAppServerSession {
  readonly threadId: string
  /** One turn's events, which fail when the server died before it completed the turn. */
  readonly turn: (prompt: string, images?: ReadonlyArray<ExternalImage>) => Stream.Stream<ExternalEvent, ExternalAgentFailure>
  /** Stops the server: the process goes when the thread does. */
  readonly stop: Effect.Effect<void>
}

/**
 * Starts (or resumes) the thread's app-server and keeps it until the scope closes, which kills the process: one
 * process per thread, not per turn. A second call for the same thread resumes the stored id on a new process.
 */
export const codexAppServerThread = (options: CodexAppServerOptions): Effect.Effect<CodexAppServerSession, ExternalAgentFailure, Scope.Scope> =>
  Effect.acquireRelease(
    Effect.gen(function* () {
      const spawner = options.spawner
      const handle = yield* spawner
        .spawn(
          ChildProcess.make(options.binary, [...(options.extraArgs ?? []), 'app-server'], {
            cwd: options.cwd,
            env: Object.fromEntries(Object.entries(options.environment ?? {}).map(([name, value]) => [name, value ?? undefined])),
            stdin: 'pipe',
            stdout: 'pipe',
            stderr: 'pipe',
            extendEnv: true,
            forceKillAfter: '1 second',
          }),
        )
        .pipe(
          Effect.mapError(
            error =>
              new ExternalAgentFailure({
                message: `could not start ${options.binary} app-server: ${error.message}`,
                hint: `Install Codex and make sure "${options.binary}" is on PATH, or point the runtime at it with { binary: "/absolute/path" }.`,
              }),
          ),
        )
      const messages = yield* Queue.unbounded<ServerMessage, ExternalAgentFailure>()
      const exitCode = yield* Ref.make<number | null>(null)
      const stderr = yield* Ref.make<ReadonlyArray<string>>([])
      const failure = (what: string) =>
        Effect.gen(function* () {
          const code = yield* Ref.get(exitCode)
          const lines = yield* Ref.get(stderr)
          return new ExternalAgentFailure({
            message: `codex app-server ${what} (exit ${code === null ? 'unknown' : code})${lines.length === 0 ? '' : `: ${tail(lines)}`}`,
            hint: `Restart the turn with agent.run: an app-server stops with its thread, so the next turn starts a new process and resumes the stored thread id. Then check that ${options.binary} is signed in (\`codex login status\`) and can run in the thread's workspace.`,
          })
        })

      /** Serialises the writer: two turns never interleave their JSON on one stdin. */
      const writes = yield* Queue.unbounded<string>()
      const encoder = new TextEncoder()

      const write = (message: unknown) => Queue.offer(writes, `${JSON.stringify(message)}\n`)

      // One run for the session's whole input: running a sink per line would close the server's stdin after the first,
      // and a server whose input closed stops before it answers the next request.
      yield* Effect.forkScoped(
        Stream.run(Stream.fromQueue(writes).pipe(Stream.map(line => encoder.encode(line))), handle.stdin).pipe(
          // A server that closed its input is already gone: its exit code and stderr decide the failure.
          Effect.catchCause(logUnlessNormalEnd('the codex app-server stopped reading its input')),
        ),
      )
      yield* Effect.forkScoped(
        handle.stdout.pipe(
          Stream.decodeText(),
          Stream.splitLines,
          Stream.runForEach(line =>
            Effect.gen(function* () {
              const decoded = Option.flatMap(jsonOf(line), decodeServerMessage)
              // A line this protocol cannot decode is a diagnostic, not a failure: a newer server may add methods.
              if (Option.isNone(decoded)) return
              const message = decoded.value
              // Answered before it is queued: the server's turn waits on the decision.
              if (isApprovalRequest(message)) {
                const allowed = options.permissions === undefined ? false : yield* options.permissions.ask(permissionOf(message))
                yield* write({ id: message.id, result: { decision: allowed ? 'accept' : declineDecision } })
              }
              yield* Queue.offer(messages, message)
            }),
          ),
          Effect.catchCause(logUnlessNormalEnd('the codex app-server reader stopped; the turn waits on it no longer')),
        ),
      )
      yield* Effect.forkScoped(
        handle.stderr.pipe(
          Stream.decodeText(),
          Stream.splitLines,
          Stream.runForEach(line => Ref.update(stderr, lines => [...lines, line].slice(-stderrLines))),
          Effect.catchCause(logUnlessNormalEnd('the codex app-server stderr reader stopped; a failure reason misses it')),
        ),
      )
      // The exit code first, then the queue's failure: a reader woken by the server's death finds the reason recorded.
      yield* Effect.forkScoped(
        handle.exitCode.pipe(
          Effect.map(code => Number(code)),
          Effect.catchCause(cause =>
            Effect.andThen(
              logUnlessNormalEnd('the codex app-server exit code could not be read; the failure names it as unknown', 'Debug')(cause),
              Effect.succeed<number | null>(null),
            ),
          ),
          Effect.flatMap(code =>
            Effect.andThen(
              Ref.set(exitCode, code),
              Effect.flatMap(failure('stopped before it completed the turn'), error => Queue.fail(messages, error)),
            ),
          ),
          Effect.asVoid,
        ),
      )

      /** One line from the server, or none once it is gone. */
      const takeMessage = Queue.take(messages).pipe(
        Effect.map(Option.some<ServerMessage>),
        Effect.catchCause(cause =>
          Effect.andThen(logUnlessNormalEnd('the codex app-server queue ended; no line answers the turn')(cause), Effect.succeed(Option.none<ServerMessage>())),
        ),
      )

      /** The reply to `id`, skipping notifications that arrive before it. */
      const replyTo = (id: number, method: string): Effect.Effect<Schema.Json, ExternalAgentFailure> =>
        Effect.flatMap(takeMessage, message =>
          Effect.gen(function* () {
            // The server is gone: no line will ever answer.
            if (Option.isNone(message)) {
              const error = yield* failure(`stopped before it answered ${method}`)
              return yield* error
            }
            const value = message.value
            if (value.method !== undefined || value.id !== id) return yield* replyTo(id, method)
            if (value.error !== undefined)
              return yield* new ExternalAgentFailure({
                message: `codex app-server refused ${method}: ${value.error.message}`,
                hint: 'Call agent.run again once the server accepts the request; `codex login status` says whether this profile can.',
              })
            return value.result ?? null
          }),
        )

      const ask = (id: number, method: string, params?: Schema.Json) =>
        Effect.andThen(write(params === undefined ? { id, method } : { id, method, params }), replyTo(id, method))

      yield* ask(1, 'initialize', { clientInfo })
      yield* write({ method: 'initialized' })
      const stored = options.threadId ?? null
      // Both open a thread under the same policy and sandbox: a resumed thread must not fall back to Codex's asking default.
      const asking = options.permissions !== undefined && options.fullAccess !== true
      const threadSandbox = asking && options.permissions?.edits === true ? 'workspace-write' : sandbox(options.fullAccess === true)
      const threadPolicy = asking ? (options.permissions?.edits === true ? 'on-request' : 'untrusted') : approvalPolicy
      const threadReply = yield* stored === null
        ? ask(2, 'thread/start', {
            cwd: options.cwd,
            approvalPolicy: threadPolicy,
            sandbox: threadSandbox,
            ...(options.model == null ? {} : { model: options.model }),
          })
        : ask(2, 'thread/resume', { threadId: stored, approvalPolicy: threadPolicy, sandbox: threadSandbox })
      const started = decodeThreadReply(threadReply)
      // The server's own id when it said one; the resumed id it was asked for otherwise.
      const threadId = Option.isSome(started) ? started.value.thread.id : stored
      if (threadId === null)
        return yield* new ExternalAgentFailure({
          message: 'codex app-server answered thread/start without a thread id',
          hint: 'Update Codex (`npm i -g @openai/codex@latest`), then call agent.run again.',
        })

      const nextId = yield* Ref.make(2)

      const turn = (prompt: string, images: ReadonlyArray<ExternalImage> = []): Stream.Stream<ExternalEvent, ExternalAgentFailure> =>
        Stream.unwrap(
          Effect.gen(function* () {
            const id = yield* Ref.updateAndGet(nextId, current => current + 1)
            // Each picture as the file the turn wrote into the workspace, the way `codex exec --image` takes it.
            const pictures = images.map(image => ({ type: 'localImage', path: image.path }))
            yield* ask(id, 'turn/start', { threadId, input: [{ type: 'text', text: prompt }, ...pictures] })
            const end = yield* Ref.make<'completed' | 'reported' | null>(null)
            const answered = Stream.fromQueue(messages).pipe(
              Stream.tap(message =>
                message.method === 'turn/completed' ? Ref.set(end, 'completed') : message.method === 'error' ? Ref.set(end, 'reported') : Effect.void,
              ),
              Stream.takeUntil(endsTurn),
              Stream.map(message => notificationEvents(message) ?? []),
              Stream.flattenIterable,
            )
            const stopped = Stream.fromIterableEffect(
              Effect.flatMap(Ref.get(end), (reason): Effect.Effect<ReadonlyArray<ExternalEvent>, ExternalAgentFailure> =>
                reason === null ? Effect.flatMap(failure('stopped before it completed the turn'), error => Effect.fail(error)) : Effect.succeed([]),
              ),
            )
            // The thread's id first, so a resumed thread records its marker again: the turn answers on that thread.
            const session: ExternalEvent = { _tag: 'Session', sessionId: threadId }
            return Stream.concat(Stream.make(session), Stream.concat(answered, stopped))
          }),
        )

      const stop = Effect.andThen(
        Effect.sync(() => options.unregister?.()),
        Effect.ignore(handle.kill()),
      )
      options.register?.({ kill: Effect.ignore(handle.kill()), pid: handle.pid })
      return { threadId, turn, stop } satisfies CodexAppServerSession
    }),
    session => session.stop,
  )

/**
 * One runtime turn on the thread's app-server, in the shape `runExternalProcess` returns: the server opens (or resumes
 * the stored thread), answers the turn's `turn/start`, and stops with the turn. A server killed by a cancel ends the turn
 * as a signal, which the run settles as cancelled instead of failed.
 */
export const runCodexAppServerTurn = <E>(
  spawner: ChildProcessSpawner.ChildProcessSpawner['Service'],
  request: ProcessRequest<E>,
): Effect.Effect<
  { readonly exitCode: number | null; readonly signal: string | null; readonly stderr: string; readonly unhandledLines: number; readonly events: number },
  E | ExternalAgentFailure
> =>
  Effect.gen(function* () {
    const killed = yield* Ref.make(false)
    const events = yield* Ref.make(0)
    const turn = Effect.scoped(
      Effect.gen(function* () {
        const server = yield* codexAppServerThread({
          spawner,
          binary: request.binary,
          extraArgs: [...request.extraArgs, ...codexConfigArgs({ gateway: request.mcpGateway, effort: request.effort })],
          cwd: request.cwd,
          environment: request.environment,
          model: request.model,
          threadId: request.sessionId,
          fullAccess: request.fullAccess,
          permissions: request.askPermission === undefined ? undefined : { ask: request.askPermission, edits: request.editsAllowed === true },
          register: started => request.register({ kill: Effect.andThen(Ref.set(killed, true), started.kill), pid: started.pid }),
          unregister: request.unregister,
        })
        yield* Stream.runForEach(server.turn(request.prompt, request.images ?? []), event =>
          Effect.andThen(
            Ref.update(events, count => count + 1),
            request.onEvents([event]),
          ),
        )
      }),
    )
    const stopped = yield* turn.pipe(
      Effect.as(false),
      Effect.catchTag('ExternalAgentFailure', error => Effect.flatMap(Ref.get(killed), wasKilled => (wasKilled ? Effect.succeed(true) : Effect.fail(error)))),
    )
    return { exitCode: stopped ? null : 0, signal: stopped ? 'SIGTERM' : null, stderr: '', unhandledLines: 0, events: yield* Ref.get(events) }
  })
