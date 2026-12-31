import { Participants } from '@notrecode/kernel/invocation'
import { OperationFailed, type WireError } from '@notrecode/kernel/errors'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { type Kind, type OperationDef } from '@notrecode/kernel/operation'
import { Effect, Option, Schema } from 'effect'
import { PoolNotFound, PoolRefused, PoolsError, PoolsFailure } from './contracts.ts'

type AnyPoolsError = typeof PoolsError.Type

/** One layer of a remote failure: this plugin's own error, a reason or message, or a wrapper (`PeerCallFailed { error }`). */
const Layer = Schema.Union([
  PoolsError,
  Schema.Struct({ reason: Schema.String }),
  Schema.Struct({ message: Schema.String }),
  Schema.Struct({ error: Schema.Json }),
])
const decodeLayer = Schema.decodeUnknownOption(Layer)

/** The pools error, else the first reason or message, inside a remote failure; `peers.call` nests the host's error. */
const unwrap = (value: Schema.Json, depth: number): AnyPoolsError | string | undefined => {
  if (depth > 4) return undefined
  return Option.getOrUndefined(
    Option.map(decodeLayer(value), (layer): AnyPoolsError | string | undefined => {
      if (layer instanceof PoolNotFound || layer instanceof PoolRefused || layer instanceof PoolsFailure) return layer
      if ('reason' in layer) return layer.reason
      if ('message' in layer) return layer.message
      return unwrap(layer.error, depth + 1)
    }),
  )
}

/** `peers.call` is registered by federation only: without it the kernel's unknown-operation error names no way out. */
const isAbsent = (error: WireError) => error._tag === 'ResolutionError' && error.kind === 'UnknownOperation'

const federationOff = new PoolsFailure({
  message: 'reaching a pool on another installation needs federation',
  hint: 'Enable federation (`notre plugins enable federation`), then retry.',
})

const fromWire = (error: WireError): AnyPoolsError | Exclude<WireError, OperationFailed> => {
  if (!(error instanceof OperationFailed)) return error
  const found = Option.getOrUndefined(Option.map(Schema.decodeUnknownOption(Schema.Json)(error.error), json => unwrap(json, 0)))
  if (found !== undefined && typeof found !== 'string') return found
  return new PoolsFailure({
    message: found ?? `${error.operationId} failed on the peer`,
    hint: 'Check that the coordinator is reachable and that this participant accepted the pool invitation (capabilities.list), then retry.',
  })
}

const encodeFailure = (operation: string) => (cause: Schema.SchemaError) =>
  new PoolsFailure({ message: `could not encode ${operation}: ${cause.message}`, hint: 'Report this: the input passed its own Schema.' })

const decodeFailure = (operation: string) => (cause: Schema.SchemaError) =>
  new PoolsFailure({
    message: `${operation} answered something this version cannot read: ${cause.message}`,
    hint: 'Update NOTREcode on both installations to the same pools version.',
  })

/** Calls to a pool's coordinator or an offer's owner on another installation, and the refusals every operation shares. */
export class Peers {
  /**
   * Calls `operation` on the installation hosting `resource` through federation's `peers.call`, as the current participant,
   * with the operation's own Schemas on both ends. Without federation loaded it fails with what to enable.
   */
  static readonly call = <I, O, E, K extends Kind>(options: { readonly resource: string; readonly operation: OperationDef<I, O, E, K>; readonly input: I }) =>
    Effect.gen(function* () {
      const kernel = yield* Kernel
      const encoded = yield* Schema.encodeEffect(options.operation.input)(options.input).pipe(Effect.mapError(encodeFailure(options.operation.id)))
      const raw = yield* Participants.asPartOf('pools')(
        kernel.invokeEncoded('peers.call', { resource: options.resource, operation: options.operation.id, input: encoded }),
      ).pipe(Effect.mapError(error => (isAbsent(error) ? federationOff : fromWire(error))))
      return yield* Schema.decodeUnknownEffect(options.operation.output)(raw).pipe(Effect.mapError(decodeFailure(options.operation.id)))
    })

  static readonly notFound = (pool: string) =>
    new PoolNotFound({
      pool,
      hint: "List pools with `notre pools list`; create one with `notre pools create <id>`, or join a peer's with `notre pools join notre://…/pool/<id>` after accepting its invitation.",
    })

  static readonly refused = (reason: PoolRefused['reason'], message: string, hint: string) => new PoolRefused({ reason, message, hint })
}
