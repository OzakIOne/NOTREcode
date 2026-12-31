import { contributeEach, type EachContribution } from '@notrecode/kernel/contribution'
import type { OperationDenied } from '@notrecode/kernel/errors'
import { CurrentInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import type { AnyOperation } from '@notrecode/kernel/operation'
import { Effect, Option, Schema, Stream } from 'effect'
import { InvalidRecord } from './errors.ts'
import type { PeerError } from './peer-contracts.ts'
import type { Json } from './redaction.ts'
import { roomWrites, type ForwardedThreadCall } from './remote-thread-contracts.ts'
import { ResourceIds } from './resources.ts'

export const presenceFollowOperation = 'presence.changed'
export const presenceThreadOperations: ReadonlySet<string> = new Set([...roomWrites, 'presence.typing', presenceFollowOperation])

const RoomAddress = Schema.Struct({ scope: Schema.String, owner: Schema.String, kind: Schema.String, id: Schema.String })
const decodeRoom = Schema.decodeUnknownOption(RoomAddress)
const decodeRoomInput = Schema.decodeUnknownOption(Schema.Struct({ room: RoomAddress }))
const decodeVisibility = Schema.decodeUnknownOption(Schema.Struct({ where: Schema.Boolean, status: Schema.String }))
export class RoomForward {
  // The envelope authorizes exactly one owner. Only the canonical thread room also uses that owner as its id.
  static onHost(input: Json | undefined, owner: string) {
    const room = Option.getOrUndefined(decodeRoom(input))
    if (!room) return undefined
    return { ...room, owner, id: room.scope === 'thread' && room.kind === 'thread' && room.id === room.owner ? owner : room.id }
  }

  static visible(answer: Json | undefined) {
    const choice = Option.getOrUndefined(decodeVisibility(answer))
    return choice?.where === true && choice.status === 'visible'
  }
}
const ThreadInput = Schema.Struct({ thread: Schema.String })
const decodeThreadInput = Schema.decodeUnknownOption(ThreadInput)

const JsonObject = Schema.Record(Schema.String, Schema.Json)
const decodeJsonObject = Schema.decodeUnknownOption(JsonObject)

/** A host presence answer in this installation's terms: the thread is the resource id, never the host's own id. */
const presenceInResourceTerms = (json: Json, resource: string): Json => {
  const fields = Option.getOrUndefined(decodeJsonObject(json))
  if (fields === undefined || fields['thread'] !== ResourceIds.parse(resource)?.thread) return json
  return { ...fields, thread: resource }
}

export interface PresenceRouteOptions {
  readonly routeOf: (resource: string) => Effect.Effect<'local' | 'remote'>
  /** Whether the caller holds a share of the thread that lets them write in it and follow it live. */
  readonly coEditor: (resource: string) => Effect.Effect<boolean, never, Kernel>
  readonly callPeer: (call: ForwardedThreadCall) => Effect.Effect<Json, PeerError | OperationDenied, Kernel>
  readonly watchPeer: (call: ForwardedThreadCall) => Effect.Effect<Stream.Stream<Json, PeerError | OperationDenied, Kernel>, never, Kernel>
}

/** The routes for one installation: an around per presence operation of a thread, ahead of the local plugin's impl. */
export const remotePresenceContributions = (options: PresenceRouteOptions): ReadonlyArray<EachContribution> => {
  /** The resource a call naming `thread` routes to, or undefined to keep it here. */
  const resourceOf = (thread: string | undefined, room = false): Effect.Effect<string | undefined, never, Kernel> =>
    Effect.gen(function* () {
      if (thread === undefined || (yield* options.routeOf(thread)) !== 'remote') return undefined

      return room || (yield* options.coEditor(thread)) ? thread : undefined
    })

  const visible = Effect.gen(function* () {
    const kernel = yield* Kernel
    return yield* kernel.invokeEncoded('presence.visibility', {}).pipe(
      Effect.map(RoomForward.visible),
      Effect.orElseSucceed(() => false),
    )
  })

  /**
   * A peer failure as the presence operation's own error: the host's typed one when it sent one, a storage failure
   * naming the host otherwise. A refusal stays the caller's own kernel error.
   */
  const failureOf = (operation: AnyOperation) => {
    const decode = operation.error === undefined ? undefined : Schema.decodeUnknownOption(Schema.toCodecJson(operation.error))
    const typed = (value: Json) => (decode === undefined ? undefined : Option.getOrUndefined(decode(value)))
    return (error: PeerError | OperationDenied) => {
      if (error._tag === 'OperationDenied') return error
      const sent = error._tag === 'PeerCallFailed' ? typed(error.error) : undefined
      return (
        sent ??
        typed({
          _tag: 'PresenceStorageFailure',
          message: `${operation.id} could not be answered by the installation hosting the thread (${error._tag})`,
          hint: 'check that the owner installation is running and shares this thread with you (`notre threads remote list`), then retry',
        }) ??
        error
      )
    }
  }

  const decodeOutput = (operation: AnyOperation) => {
    const decode = Schema.decodeUnknownEffect(Schema.toCodecJson(operation.output))
    return (json: Json) =>
      decode(json).pipe(
        Effect.mapError(error =>
          failureOf(operation)(
            new InvalidRecord({
              reason: `the host answered ${operation.id} with a value this installation cannot read: ${error.message}`,
              hint: 'both installations must run the same presence contract; update the lagging one',
            }),
          ),
        ),
      )
  }

  /** The call's input as it travels, encoded only once the call is known to leave for the host. */
  const encoderOf = (operation: AnyOperation) => Schema.encodeSync(Schema.toCodecJson(operation.input))

  return [
    contributeEach({
      select: operation => presenceThreadOperations.has(operation.id),
      build: operation => {
        const call = (resource: string, input: Json): ForwardedThreadCall => ({ thread: resource, operation: operation.id, input })
        if (operation.kind === 'subscription')
          return {
            phase: 'around',
            name: `remote-${operation.id}`,
            band: 'outermost',
            wrap: next => input =>
              Stream.unwrap(
                Effect.gen(function* () {
                  // SAFETY: the kernel hands a subscription's around a stream; `Next` covers both kinds.
                  const local = () => next(input) as Stream.Stream<unknown, unknown, Kernel>
                  const resource = yield* resourceOf(Option.getOrUndefined(decodeThreadInput(input))?.thread)
                  if (resource === undefined) return local()
                  const stream = yield* options.watchPeer(call(resource, encoderOf(operation)(input)))

                  return stream.pipe(
                    Stream.mapError(failureOf(operation)),
                    Stream.map(json => presenceInResourceTerms(json, resource)),
                    Stream.mapEffect(decodeOutput(operation)),
                  )
                }),
              ),
          }
        return {
          phase: 'around',
          name: `remote-${operation.id}`,
          band: 'outermost',
          wrap: next => input =>
            Effect.gen(function* () {
              // SAFETY: every presence operation but a subscription is unary, so the kernel hands its around an effect.
              const local = (request = input) => next(request) as Effect.Effect<unknown, unknown, Kernel>
              const room = Option.getOrUndefined(decodeRoomInput(input))?.room
              const resource = yield* resourceOf(room?.owner ?? Option.getOrUndefined(decodeThreadInput(input))?.thread, room !== undefined)
              if (resource === undefined) return yield* local()
              if ((yield* CurrentInvocation).channel === 'automation' || !(yield* visible)) {
                if (room !== undefined) return yield* decodeOutput(operation)({ room, people: [] })
                if (operation.id === 'presence.typing' && typeof input === 'object' && input !== null) return yield* local({ ...input, typing: false })
                return yield* local()
              }
              const answer = yield* options
                .callPeer(call(resource, encoderOf(operation)(input)))
                .pipe(
                  Effect.withSpan('presence room forward', { attributes: { operation: operation.id, owner: resource } }),
                  Effect.mapError(failureOf(operation)),
                )
              const fields = Option.getOrUndefined(decodeJsonObject(answer))
              return yield* decodeOutput(operation)(fields && room !== undefined ? { ...fields, room } : presenceInResourceTerms(answer, resource))
            }),
        }
      },
    }),
  ]
}
