import { type Participant } from '@notrecode/kernel/invocation'
import { type AnyOperation, type OperationDef, type StreamKind, type UnaryKind } from '@notrecode/kernel/operation'
import { isStreamingOperation } from '@notrecode/kernel/operation-kind'
import { Cause, Effect, Exit, Record, type Schema, Stream } from 'effect'
import { chatEffect, type ChatOptions, type ChatResult } from './chat.ts'
import { type Connection, decodeJsonInput } from './connection.ts'
import type { OperationRegistry } from './registry.ts'
import { surfaces, type Surfaces } from './surfaces.ts'

/** An omitted input is `{}`: allowed exactly when the operation's input accepts an empty object. */
type InputArgs<I> = {} extends I ? [input?: I] : [input: I]

type Bound<Op> =
  Op extends OperationDef<infer I, infer O, infer _E, infer K>
    ? K extends UnaryKind
      ? (...input: InputArgs<I>) => Promise<O>
      : (...input: InputArgs<I>) => AsyncIterable<O>
    : never

type Namespaces = { readonly [Name in keyof Surfaces]: { readonly [Method in keyof Surfaces[Name]]: Bound<Surfaces[Name][Method]> } }

type RegisteredId = Extract<keyof OperationRegistry, string>
type Registered<K extends RegisteredId> = OperationRegistry[K]

export interface NotrecodeClient extends Namespaces {
  readonly channel: 'local' | 'remote'
  /** Who calls run as. Locally this boots the runtime. */
  readonly participant: () => Promise<Participant>
  /**
   * One unary call. With a contract object the input and output keep their decoded types; with an id the values are
   * JSON, typed from the generated registry (`pnpm run sdk:gen`) for exposed operations, `Schema.Json` otherwise.
   * Rejects with the operation's own error class or a kernel/transport error (`errorHint({ error, channel: 'sdk' })` says what to do).
   */
  readonly call: {
    <I, O, E>(operation: OperationDef<I, O, E, UnaryKind>, ...input: InputArgs<I>): Promise<O>
    <K extends RegisteredId>(operationId: K, ...input: InputArgs<Registered<K>['input']>): Promise<Registered<K>['output']>
    <K extends string, A>(operationId: K extends RegisteredId ? never : K, input?: A): Promise<Schema.Json>
  }
  /** A stream or subscription as an `AsyncIterable`; `break` (or `return()`) cancels it on the server. */
  readonly stream: {
    <I, O, E>(operation: OperationDef<I, O, E, StreamKind>, ...input: InputArgs<I>): AsyncIterable<O>
    <A>(operationId: string, input?: A): AsyncIterable<Schema.Json>
  }
  /** Posts `text` (to a thread id or `'new'`), runs the agent and resolves with the final reply; progress goes to `onEvent`. */
  readonly chat: (target: string | 'new', text: string, options?: ChatOptions & { readonly signal?: AbortSignal }) => Promise<ChatResult>
  /** The same channel as Effects and Streams, with typed errors, for Effect programs. */
  readonly effect: Connection
  /** Disconnects (remote) or closes the runtime (local: storage, plugins, servers). */
  readonly close: () => Promise<void>
  readonly [Symbol.asyncDispose]: () => Promise<void>
}

/** Runs a self-contained effect, rejecting with its typed failure (not a FiberFailure wrapper). */
export const runPromise = <A, E>(effect: Effect.Effect<A, E>, options?: { readonly signal?: AbortSignal }): Promise<A> =>
  // oxlint-disable-next-line effect-antislop/no-domain-effect-run -- the SDK's Promise client is the outer boundary that runs effects
  Effect.runPromiseExit(effect, options).then(exit => {
    if (Exit.isSuccess(exit)) return exit.value
    throw Cause.squash(exit.cause)
  })

type SurfaceOperation = AnyOperation & ({ readonly kind: StreamKind } | { readonly kind: UnaryKind })

/** Builds the Promise client over either channel; `connect` and `connectLocal` call it. */
export const makeClient = (connection: Connection): NotrecodeClient => {
  const call = (target: string | OperationDef<unknown, unknown, unknown, UnaryKind>, ...[input = {}]: ReadonlyArray<unknown>) =>
    typeof target === 'string'
      ? runPromise(Effect.flatMap(decodeJsonInput(target, input), json => connection.invokeEncoded(target, json)))
      : runPromise(connection.invoke(target, input))

  const stream = (target: string | OperationDef<unknown, unknown, unknown, StreamKind>, ...[input = {}]: ReadonlyArray<unknown>) =>
    typeof target === 'string'
      ? Stream.toAsyncIterable(Stream.unwrap(Effect.map(decodeJsonInput(target, input), json => connection.streamEncoded(target, json))))
      : Stream.toAsyncIterable(connection.stream(target, input))

  /**
   * The operation objects carry no output type once erased, so the methods build here with the erased output they
   * dispatch to: the `Bound` overloads in `Namespaces` are their typed view (see the SAFETY note at the return).
   */
  const namespaces = Record.map(surfaces, (methods: Record.ReadonlyRecord<string, SurfaceOperation>) =>
    Record.map(methods, operation => (isStreamingOperation(operation) ? stream.bind(null, operation) : call.bind(null, operation))),
  )
  const close = () => runPromise(connection.close)

  return {
    // SAFETY: built from `surfaces` with the same keys; each method dispatches on its operation's kind like `Bound` says.
    ...(namespaces as Namespaces),
    channel: connection.channel,
    participant: () => runPromise(connection.participant),
    // SAFETY: the overloads are typed views of one implementation that dispatches on a contract object or an id.
    call: call as NotrecodeClient['call'],
    // SAFETY: as for `call`.
    stream: stream as NotrecodeClient['stream'],
    chat: (target, text, options = {}) =>
      runPromise(chatEffect(connection, target, text, options), options.signal === undefined ? {} : { signal: options.signal }),
    effect: connection,
    close,
    [Symbol.asyncDispose]: close,
  }
}
