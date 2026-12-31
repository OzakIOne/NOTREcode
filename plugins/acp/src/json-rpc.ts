import { Cause, Deferred, Effect, Queue, Schema, type Sink, Stream } from 'effect'

/** A JSON-RPC request id: ACP clients send strings or numbers. */
type RequestId = string | number

/** One JSON-RPC 2.0 message: a request and a notification both carry `method`, a response carries `result` or `error`. */
export const Envelope = Schema.Struct({
  jsonrpc: Schema.Literal('2.0'),
  id: Schema.optionalKey(Schema.NullOr(Schema.Union([Schema.String, Schema.Number]))),
  method: Schema.optionalKey(Schema.String),
  params: Schema.optionalKey(Schema.Json),
  result: Schema.optionalKey(Schema.Json),
  error: Schema.optionalKey(Schema.Struct({ code: Schema.Int, message: Schema.String, data: Schema.optionalKey(Schema.Json) })),
})
export type Envelope = typeof Envelope.Type

const decodeEnvelope = Schema.decodeUnknownEffect(Schema.fromJsonString(Envelope))

const messageOf = (cause: Cause.Cause<unknown>): string => Cause.pretty(cause).split('\n')[0] ?? 'internal error'

/** The shape of a `Schema.TaggedError` failure (a kernel or operation error) as far as an error message needs it. */
const FailureFields = Schema.Struct({
  _tag: Schema.String,
  hint: Schema.optionalKey(Schema.String),
  reason: Schema.optionalKey(Schema.String),
  message: Schema.optionalKey(Schema.String),
})
const decodeFailureFields = Schema.decodeUnknownOption(FailureFields)

/** Error codes this peer sends: JSON-RPC 2.0 §5.1-5.2, plus the server-error range ACP uses for its own failures. */
const invalidRequestCode = -32600
const methodNotFoundCode = -32601
const internalErrorCode = -32603

/** A JSON-RPC error; every failure of this module carries one so the caller can send it back verbatim. */
// audit-justified error-hint: the peer's client renders `message` and `data`, which the JSON-RPC envelope sends back verbatim
export class AcpRpcError extends Schema.TaggedError<AcpRpcError>()('AcpRpcError', {
  code: Schema.Int,
  message: Schema.String,
  data: Schema.optionalKey(Schema.Json),
}) {}

/**
 * The dispatch error for a kernel call that failed: `<tag>: <hint>`, so every JSON-RPC error a client sees says how to
 * recover. An operation error's `hint` is its maintenance path; without one, its `reason` or `message` is the detail.
 */
export const rpcErrorOf = (error: unknown): AcpRpcError => {
  if (error instanceof AcpRpcError) return error
  const decoded = decodeFailureFields(error)
  if (decoded._tag === 'None') return new AcpRpcError({ code: internalErrorCode, message: `unexpected failure: ${String(error)}` })
  const fields = decoded.value
  return new AcpRpcError({ code: internalErrorCode, message: `${fields._tag}: ${fields.hint ?? fields.reason ?? fields.message ?? 'no detail'}` })
}

/** One inbound request handler; `params` is undecoded JSON so each handler decodes it with its own request Schema. */
export type AcpRequestHandler = (params: Envelope['params']) => Effect.Effect<Schema.Json, AcpRpcError>
/** One inbound notification handler. A notification has no reply channel, so its failures are logged on stderr only. */
export type AcpNotificationHandler = (params: Envelope['params']) => Effect.Effect<void, AcpRpcError>

export interface AcpPeerOptions {
  readonly input: Stream.Stream<Uint8Array, unknown>
  readonly output: Sink.Sink<void, string, never, unknown>
  readonly requests: Record<string, AcpRequestHandler>
  readonly notifications: Record<string, AcpNotificationHandler>
}

export interface AcpPeer {
  /** Sends a request to the client and waits for the matching response. */
  readonly request: (method: string, params: Schema.Json) => Effect.Effect<Schema.Json, AcpRpcError>
  /** Sends a notification; resolves once it is queued for stdout, not once the client read it. */
  readonly notify: (method: string, params: Schema.Json) => Effect.Effect<void>
  /** Resolves when the input stream ends (the editor closed the connection). */
  readonly done: Effect.Effect<void>
}

const isFailure = (value: Envelope) => value.error !== undefined

/**
 * A bidirectional NDJSON JSON-RPC peer over stdio, like `plugins/mcp/src/stdio-transport.ts` but serving the agent side:
 * it dispatches inbound requests to handlers and lets handlers call back into the client (`session/request_permission`).
 * Requests are forked so a `session/cancel` notification is handled while the `session/prompt` it cancels is in flight.
 */
export const makePeer = Effect.fn('acp peer')(function* (options: AcpPeerOptions) {
  const pending = new Map<RequestId, Deferred.Deferred<Envelope, AcpRpcError>>()
  // Methods come from the client: a Map never resolves `__proto__` or `toString` to an inherited member.
  const requests = new Map(Object.entries(options.requests))
  const notifications = new Map(Object.entries(options.notifications))
  // Bounded: a client that stops reading its own stdout must make backpressure reach the handlers, not grow memory.
  const outbox = yield* Queue.bounded<string>(256)
  const done = yield* Deferred.make<void>()
  let nextId = 1

  yield* Stream.fromQueue(outbox).pipe(Stream.run(options.output), Effect.ignore, Effect.forkScoped)

  const write = (message: Envelope) => Queue.offer(outbox, `${JSON.stringify(message)}\n`)

  const reply = (id: RequestId | null, result: Schema.Json) => write({ jsonrpc: '2.0', id, result })
  const fail = (id: RequestId | null, code: number, message: string) => write({ jsonrpc: '2.0', id, error: { code, message } })

  const toRpcError = (cause: Cause.Cause<AcpRpcError>): AcpRpcError => {
    const failure = Cause.findErrorOption(cause)
    if (failure._tag === 'Some') return failure.value
    return new AcpRpcError({ code: internalErrorCode, message: messageOf(cause) })
  }

  const answer = (id: RequestId, method: string, params: Envelope['params']) =>
    Effect.gen(function* () {
      const handler = requests.get(method)
      if (handler === undefined) {
        yield* fail(id, methodNotFoundCode, `Method not found: ${method}`)
        return
      }
      // A handler defect is not a JSON-RPC error the client can retry: report it as -32603 with its first line only.
      const outcome = yield* Effect.result(
        handler(params).pipe(
          Effect.withSpan('acp request', { attributes: { method } }),
          Effect.catchCause(cause => Effect.fail(toRpcError(cause))),
        ),
      )
      if (outcome._tag === 'Failure') return yield* fail(id, outcome.failure.code, outcome.failure.message)
      return yield* reply(id, outcome.success)
    }).pipe(Effect.catchCause(cause => fail(id, internalErrorCode, toRpcError(cause).message)))

  const announce = (method: string, params: Envelope['params']) =>
    Effect.gen(function* () {
      const handler = notifications.get(method)
      if (handler === undefined) {
        yield* Effect.logWarning(`acp: ignoring unknown notification ${method}; the agent answers requests it serves and drops the rest`)
        return
      }
      yield* handler(params).pipe(
        Effect.withSpan('acp notification', { attributes: { method } }),
        // A notification has no reply channel: report the failure on stderr (logs are stderr-only) and move on.
        Effect.catchCause(cause => Effect.logError(`acp: notification ${method} failed: ${toRpcError(cause).message}`)),
      )
    })

  /** Classifies one decoded envelope by key presence: a request has `method` and `id`, a notification only `method`. */
  const receive = (envelope: Envelope) =>
    Effect.gen(function* () {
      if (envelope.method !== undefined) {
        if (envelope.id === undefined || envelope.id === null) return yield* announce(envelope.method, envelope.params).pipe(Effect.forkScoped)
        return yield* answer(envelope.id, envelope.method, envelope.params).pipe(Effect.forkScoped)
      }
      if (envelope.id === undefined || envelope.id === null) return yield* fail(null, invalidRequestCode, 'Expected a request, notification or response')
      const waiting = pending.get(envelope.id)
      if (waiting === undefined) return
      pending.delete(envelope.id)
      return yield* Deferred.succeed(waiting, envelope)
    })

  const receiveLine = (line: string) =>
    Effect.gen(function* () {
      const decoded = yield* decodeEnvelope(line).pipe(Effect.option)
      if (decoded._tag === 'None') return yield* fail(null, invalidRequestCode, 'Invalid JSON: expected one JSON-RPC object per line')
      // Unknown members are ignored on decode, so `jsonrpc: "2.0"` is the only version marker a line can carry.
      return yield* receive(decoded.value)
    })

  yield* Effect.forkScoped(
    options.input.pipe(
      Stream.decodeText(),
      Stream.splitLines,
      Stream.filter(line => line.trim() !== ''),
      Stream.runForEach(receiveLine),
      Effect.onExit(() => Deferred.succeed(done, undefined)),
      // The client closing stdout is the normal end of a session, not a defect to propagate to every handler.
      Effect.catchCause(cause => Effect.logDebug(`acp: input ended (${messageOf(cause)})`)),
    ),
  )

  const exchange = (method: string, params: Schema.Json) =>
    Effect.gen(function* () {
      const id = nextId++
      const response = yield* Deferred.make<Envelope, AcpRpcError>()
      pending.set(id, response)
      yield* write({ jsonrpc: '2.0', id, method, params })
      const envelope = yield* Deferred.await(response).pipe(Effect.ensuring(Effect.sync(() => pending.delete(id))))
      if (isFailure(envelope) && envelope.error !== undefined) {
        const data = envelope.error.data
        if (data === undefined) return yield* new AcpRpcError({ code: envelope.error.code, message: envelope.error.message })
        return yield* new AcpRpcError({ code: envelope.error.code, message: envelope.error.message, data })
      }

      return envelope.result ?? null
    })

  return {
    request: exchange,
    notify: (method, params) => write({ jsonrpc: '2.0', method, params }),
    done: Deferred.await(done),
  } satisfies AcpPeer
})
