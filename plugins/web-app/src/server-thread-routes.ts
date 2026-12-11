import { AgentLoopFailure, agentEvents, agentInterrupt, agentRun, agentSteer } from '@maocode/agent-loop/contracts'
import {
  callerRootedAtOwner,
  contribute,
  type Contribution,
  type InvokeError,
  OperationDenied,
  type OperationDef,
  StreamStopped,
  type UnaryKind,
} from '@maocode/kernel'
import { MembersFailure, threadsAccess } from '@maocode/members/contracts'
import type { WebServer } from '@maocode/runtime-contracts/servers'
import { JournalError, runsApprove, runsGet, runsList, runsReject, runsWatch } from '@maocode/runs/contracts'
import { messagesList, messagesSend, messagesWatch, threadsGet, ThreadsStorageFailure } from '@maocode/threads/contracts'
import { encodedOperation } from '@maocode/transport/client'
import { Duration, Effect, Option, Schema, Stream } from 'effect'
import type { ServerLinks } from './server-links.ts'
import { ServerThreadIds } from './server-threads.ts'

/** Fields that name a thread or a run of the server that answered; payload fields pass through as that server wrote them. */
const idKeys = new Set(['thread', 'threadId', 'parent', 'runId', 'parentRunId'])
const opaqueKeys = new Set(['input', 'output', 'pin'])

type Json = Schema.Json

const walk = (json: Json, field: (key: string, value: Json) => Json): Json => {
  if (Array.isArray(json)) return json.map(each => walk(each, field))
  if (json === null || typeof json !== 'object') return json
  return Object.fromEntries(Object.entries(json).map(([key, value]) => [key, opaqueKeys.has(key) ? value : field(key, value)]))
}

/** An input in the server's own terms: each `server:<name>/<id>` of that server becomes its plain id. */
const strip = (server: string, json: Json): Json =>
  walk(json, (key, value) => {
    if (!idKeys.has(key) || typeof value !== 'string') return strip(server, value)
    const parsed = ServerThreadIds.parse(value)
    return parsed?.server === server ? parsed.id : value
  })

/** An answer in this server's terms: every thread and run id the server named becomes `server:<name>/<id>`. */
const qualify = (server: string, json: Json): Json =>
  walk(json, (key, value) => {
    if (!idKeys.has(key) || typeof value !== 'string') return qualify(server, value)
    return value.startsWith('server:') || value.startsWith('mao://') ? value : ServerThreadIds.of(server, value)
  })

const isJson = Schema.is(Schema.Json)
const isDenied = Schema.is(OperationDenied)

/**
 * A refusal the paired server answered, in words that name it: its transport's "not exposed" means that machine does not
 * serve the operation (an older maocode, a plugin off there), never this server.
 */
const deniedThere = (server: WebServer, denied: OperationDenied) =>
  denied.by === 'transport'
    ? new OperationDenied({
        operationId: denied.operationId,
        reason: `${server.name} does not serve ${denied.operationId}`,
        by: server.name,
        hint: `Update maocode on ${server.name}, or turn on the plugin there that serves ${denied.operationId}.`,
      })
    : new OperationDenied({ operationId: denied.operationId, reason: `${denied.reason} (on ${server.name})`, by: server.name, hint: denied.hint })
const asJson = <E>(value: unknown, failure: () => E): Effect.Effect<Json, E> => (isJson(value) ? Effect.succeed(value) : Effect.fail(failure()))

interface Contract<I, O, E> {
  readonly id: string
  readonly input: Schema.Codec<I, unknown>
  readonly output: Schema.Codec<O, unknown>
  readonly error?: Schema.Codec<E, unknown> | undefined
}

/** What a failed forward becomes when the server's own typed error cannot be read: the operation's storage failure. */
type Fallback<E> = (failure: { readonly message: string; readonly hint: string }) => E

const unreachable = (server: WebServer) => ({
  message: `${server.name} did not answer`,
  hint: `Start \`mao serve\` on ${server.name}; the thread opens again once it answers.`,
})

const unreadable = (server: WebServer, operation: string) => ({
  message: `${server.name} answered ${operation} with something this server cannot read`,
  hint: `Both machines must run the same version: update maocode on the older one, then retry.`,
})

export interface ServerThreadRouteOptions {
  readonly servers: ReadonlyArray<WebServer>
  readonly links: ServerLinks
  /** How long one read waits for the server, a redial included, before the view shows it did not answer. Default 15 s. */
  readonly readTimeout?: Duration.Input | undefined
}

/**
 * Opening a paired server's thread here (plans/work/fleet-threads-web.md, slice 2): each read the thread view makes
 * names a `server:<name>/<id>` thread or run, and goes to that server over its link with the owner's token, its answer
 * read back in this server's ids. Streams ride the link's reconnects and resume from their cursor. The person must be
 * the owner: anyone else is refused before a byte leaves.
 */
export const serverThreadRoutes = (options: ServerThreadRouteOptions): ReadonlyArray<Contribution> => {
  const readTimeout = Duration.fromInputUnsafe(options.readTimeout ?? '15 seconds')

  const serverOf = (id: string | undefined): WebServer | undefined => {
    const parsed = id === undefined ? undefined : ServerThreadIds.parse(id)
    return parsed === undefined ? undefined : options.servers.find(server => server.name === parsed.server)
  }

  const ownerOnly = (operation: string) =>
    Effect.flatMap(callerRootedAtOwner, owner =>
      owner
        ? Effect.void
        : Effect.fail(
            new OperationDenied({
              operationId: operation,
              reason: "a paired server's threads are the owner's",
              by: 'web-app',
              hint: 'Open it from the owner’s own session on this server.',
            }),
          ),
    )

  /** `write`: the call may have run when the link drops mid-way, so it is never sent twice; the person sees and retries. */
  const forward =
    <I, O, E>(contract: Contract<I, O, E>, fallback: Fallback<E>, kind: 'read' | 'write' = 'read') =>
    (server: WebServer, input: I): Effect.Effect<O, E | InvokeError> =>
      Effect.gen(function* () {
        yield* ownerOnly(contract.id)
        const encoded = yield* Schema.encodeUnknownEffect(Schema.toCodecJson(contract.input))(input).pipe(
          Effect.mapError(() => fallback(unreadable(server, contract.id))),
        )
        const client = yield* options.links.client(server).pipe(Effect.mapError(failure => fallback({ message: failure.message, hint: failure.hint })))
        const call = client
          .invokeById(contract.id, strip(server.name, yield* asJson(encoded, () => fallback(unreadable(server, contract.id)))), { readOnly: kind === 'read' })
          .pipe(
            Effect.catch(error =>
              Effect.gen(function* () {
                if (error._tag === 'OperationFailed' && contract.error !== undefined) {
                  const typed = yield* Effect.option(
                    Schema.decodeUnknownEffect(Schema.toCodecJson(contract.error))(isJson(error.error) ? qualify(server.name, error.error) : error.error),
                  )
                  if (Option.isSome(typed)) return yield* Effect.fail(typed.value)
                }
                if (error._tag === 'OperationDenied') return yield* Effect.fail(deniedThere(server, error))
                return yield* Effect.fail(fallback(error._tag === 'OperationFailed' ? unreadable(server, contract.id) : unreachable(server)))
              }),
            ),
          )
        // A write is never cut: it may be running there, and the person must see its answer, not a guess.
        const answer =
          kind === 'write'
            ? yield* call
            : yield* call.pipe(Effect.timeoutOrElse({ duration: readTimeout, orElse: () => Effect.fail(fallback(unreachable(server))) }))
        return yield* Schema.decodeUnknownEffect(Schema.toCodecJson(contract.output))(qualify(server.name, answer)).pipe(
          Effect.mapError(() => fallback(unreadable(server, contract.id))),
        )
      }).pipe(Effect.withSpan(kind === 'read' ? 'server thread read' : 'server thread act', { attributes: { server: server.name, operation: contract.id } }))

  const watch =
    <I, O, E>(contract: Contract<I, O, E>, fallback: Fallback<E>) =>
    (server: WebServer, input: I): Stream.Stream<O, E | InvokeError> =>
      Stream.unwrap(
        Effect.gen(function* () {
          yield* ownerOnly(contract.id)
          const encoded = yield* Schema.encodeUnknownEffect(Schema.toCodecJson(contract.input))(input).pipe(
            Effect.mapError(() => fallback(unreadable(server, contract.id))),
          )
          const client = yield* options.links.client(server).pipe(Effect.mapError(failure => fallback({ message: failure.message, hint: failure.hint })))
          const forwarded = strip(server.name, yield* asJson(encoded, () => fallback(unreadable(server, contract.id))))
          return client.stream(encodedOperation(contract.id, 'subscription'), forwarded).pipe(
            Stream.mapError(error => (isDenied(error) ? deniedThere(server, error) : fallback(unreachable(server)))),
            Stream.mapEffect(answer =>
              Schema.decodeUnknownEffect(Schema.toCodecJson(contract.output))(qualify(server.name, answer)).pipe(
                Effect.mapError(() => fallback(unreadable(server, contract.id))),
              ),
            ),
          )
        }),
      )

  const threadFailure: Fallback<ThreadsStorageFailure> = failure => new ThreadsStorageFailure(failure)
  const runFailure =
    (operation: string): Fallback<JournalError> =>
    failure =>
      new JournalError({ operation, message: failure.message, hint: failure.hint })

  const getThere = forward(threadsGet, threadFailure)
  const listThere = forward(messagesList, threadFailure)
  const watchThere = watch(messagesWatch, threadFailure)
  const runsListThere = forward(runsList, runFailure(runsList.id))
  const runsGetThere = forward(runsGet, runFailure(runsGet.id))
  const runsWatchThere = watch(runsWatch, runFailure(runsWatch.id))
  const eventsThere = watch(agentEvents, failure => new StreamStopped(failure))
  const accessThere = forward(threadsAccess, failure => new MembersFailure({ reason: 'storage', ...failure }))
  const agentFailure: Fallback<AgentLoopFailure> = failure => new AgentLoopFailure(failure)
  const sendThere = forward(messagesSend, threadFailure, 'write')
  const runThere = forward(agentRun, agentFailure, 'write')
  const steerThere = forward(agentSteer, agentFailure, 'write')
  const interruptThere = forward(agentInterrupt, agentFailure, 'write')
  const approveThere = forward(runsApprove, runFailure(runsApprove.id), 'write')
  const rejectThere = forward(runsReject, runFailure(runsReject.id), 'write')

  /** One operation routed by the field that names its thread or run: anything else goes on to this server's own. */
  const routeBy = <I, O, E>(
    operation: OperationDef<I, O, E, UnaryKind>,
    idOf: (input: I) => string | undefined,
    there: (server: WebServer, input: I) => Effect.Effect<O, E | InvokeError>,
  ) =>
    contribute(operation).around({
      name: 'server-threads',
      band: 'outermost',
      wrap: next => input => {
        const server = serverOf(idOf(input))
        return server === undefined ? next(input) : there(server, input)
      },
    })

  return [
    // Acting there spends that machine's accounts under the owner's session there (owner, 2026-12-11): its own rights
    // (`threads.access` answered there) decide, and a refusal keeps its words.
    routeBy(threadsAccess, input => input.thread, accessThere),
    routeBy(messagesSend, input => input.thread, sendThere),
    routeBy(agentRun, input => input.threadId, runThere),
    routeBy(agentSteer, input => input.runId, steerThere),
    routeBy(agentInterrupt, input => input.runId, interruptThere),
    routeBy(runsApprove, input => input.runId, approveThere),
    routeBy(runsReject, input => input.runId, rejectThere),
    contribute(threadsGet).around({
      name: 'server-threads',
      band: 'outermost',
      wrap: next => input => {
        const server = serverOf(input.thread)
        if (server === undefined) return next(input)
        // The id is the one this server lists; the folder is that machine's, so nothing here opens it.
        return Effect.map(getThere(server, input), thread => ({ ...thread, id: input.thread, project: null }))
      },
    }),
    routeBy(messagesList, input => input.thread, listThere),
    contribute(messagesWatch).around({
      name: 'server-threads',
      band: 'outermost',
      wrap: next => input => {
        const server = serverOf(input.thread)
        return server === undefined ? next(input) : watchThere(server, input)
      },
    }),
    routeBy(runsList, input => input.threadId, runsListThere),
    routeBy(runsGet, input => input.runId, runsGetThere),
    contribute(runsWatch).around({
      name: 'server-threads',
      band: 'outermost',
      wrap: next => input => {
        const server = serverOf(input.runId)
        return server === undefined ? next(input) : runsWatchThere(server, input)
      },
    }),
    contribute(agentEvents).around({
      name: 'server-threads',
      band: 'outermost',
      wrap: next => input => {
        const server = serverOf(input.runId) ?? serverOf(input.threadId)
        if (server === undefined) return next(input)
        // agent.events carries no error a caller can act on: progress stops, and messages.watch still has the thread.
        // A server that serves no agent loop, or refuses, ends progress the same way: the thread itself still reads.
        return eventsThere(server, input).pipe(Stream.catch(() => Stream.empty))
      },
    }),
  ]
}
