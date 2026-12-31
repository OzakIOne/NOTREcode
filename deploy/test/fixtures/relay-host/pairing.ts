import type { DurableObjectState, Response as WorkerResponse } from '@cloudflare/workers-types'
import { EventBuses } from '@notrecode/events-bus'
import { loadInstallationIdentity } from '@notrecode/federation/installation-identity'
import { pairByCode, relayCryptoLayer, RelaySocket } from '@notrecode/relay/client'
import { installationAddress } from '@notrecode/relay/host'
import { makeDeviceStore } from '@notrecode/relay/store'
import { hostedKernel } from '@notrecode/runtime/hosted'
import { durableObject } from '@notrecode/storage/durable-object'
import { threadsCreate, threadsList } from '@notrecode/threads/contracts'
import { makePortableThreadsPlugin } from '@notrecode/threads/portable'
import { WallClock } from '@notrecode/runtime-contracts/wall-clock'
import { connect } from '@notrecode/transport/client'
import { Deferred, Effect, Layer, Schedule, Stream } from 'effect'
import { SqlClient } from 'effect/sql'
import { makePairingHost } from '../../../src/pairing-host.ts'
import { relaySocketLayer } from '../../../src/relay-socket.ts'
import type { RelayHostEnv } from './worker.ts'

declare const Response: typeof WorkerResponse

// Keep both peers alive for exactly one fixture request. Only the room sees both connections.
const exchange = Effect.gen(function* () {
  const relay = 'wss://relay.internal'
  // The row re-read is pushed far past the fixture's life, so only the revoke itself can close the device's session.
  const pairing = yield* makePairingHost({ relay, revocationCheck: '10 minutes', reconnect: Schedule.recurs(0), requestDecisionCheck: '20 millis' })
  const { identity, store } = pairing
  const ready = yield* Deferred.make<string>()
  const host = pairing.run(event => (event._tag === 'Connected' ? Deferred.succeed(ready, event.rendezvous).pipe(Effect.asVoid) : Effect.void))

  const join = Effect.gen(function* () {
    const rendezvous = yield* Deferred.await(ready)
    const offer = yield* store.createDoor({ expose: [threadsCreate.id], ttlMs: 15 * 60_000, approve: false })
    const shown = yield* Deferred.make<string>()
    const phone = pairByCode({
      door: { relay, rendezvous, installation: identity.did, door: offer.id, expiresAt: offer.expiresAt },
      name: 'phone',
      onCode: code => Deferred.succeed(shown, code).pipe(Effect.asVoid),
    })
    // The test owner compares the two independently derived codes before deciding. Never return either code.
    const owner = Effect.gen(function* () {
      const code = yield* Deferred.await(shown)
      const [request] = yield* store
        .pendingRequests({ door: offer.id })
        .pipe(Effect.repeat({ until: requests => requests.length > 0, schedule: Schedule.spaced('20 millis') }))
      if (request === undefined || request.code !== code) return yield* Effect.fail(new Error('Pair again and compare both codes.'))
      const pendingWithoutDevice = (yield* store.list(true)).length === 0
      const other = yield* store.createRequest({ door: offer.id, did: 'other', name: 'other', sas: 'other' })
      const approval = yield* store.approveRequest(request.id)
      if (approval === undefined) return yield* Effect.fail(new Error('Open a fresh offer and compare the new codes.'))
      if (!other || (yield* store.approveRequest(other.id)) !== undefined) return yield* Effect.fail(new Error('Expected only the chosen request to pair.'))

      return { pendingWithoutDevice, device: approval.device, code, did: request.did }
    })
    const [credentials, decision] = yield* Effect.all([phone, owner], { concurrency: 'unbounded' })
    const stored = yield* store.byToken(credentials.token)
    const client = yield* connect(RelaySocket.url(credentials), { token: credentials.token }).pipe(Effect.provide(RelaySocket.layer(credentials)))
    const thread = yield* client.invoke(threadsCreate, { title: 'From the paired phone' })
    const denied = yield* Effect.flip(client.invoke(threadsList, {}))
    const knock = (door: string, n: number) => store.createRequest({ door, did: `waiting-${n}`, name: 'waiting', sas: `comparison-${n}` })
    const spent = (yield* knock(offer.id, 0)) === undefined
    const waiting = yield* store.createDoor({ expose: [], ttlMs: 15 * 60_000, approve: false })
    const first = yield* knock(waiting.id, 1)
    for (let n = 2; n <= 8; n++) yield* knock(waiting.id, n)
    const ninth = yield* knock(waiting.id, 9)
    const pending = yield* store.pendingRequests({ door: waiting.id })
    const [head] = pending
    const attempts = yield* store.createDoor({ expose: [], ttlMs: 15 * 60_000, approve: false })
    for (let n = 1; n <= 5; n++) {
      const request = yield* knock(attempts.id, n)
      if (!request) return yield* Effect.fail(new Error('Expected five requests before the offer closes.'))
      yield* store.refuseRequest(request.id)
    }
    const refusedAfterFive = (yield* knock(attempts.id, 6)) === undefined

    // Revoked while connected: the open session closes at once, and the same credential is refused on reconnect.
    yield* pairing.revoke(decision.device.id)
    const cutOff = yield* client.status.pipe(
      Stream.filter(status => status === 'closed'),
      Stream.runHead,
      Effect.timeout('3 seconds'),
      Effect.as(true),
      Effect.orElseSucceed(() => false),
    )
    const reconnect = yield* Effect.flip(
      connect(RelaySocket.url(credentials), { token: credentials.token }).pipe(Effect.provide(RelaySocket.layer(credentials))),
    )
    const revoked = yield* store.byId(decision.device.id)

    return {
      rendezvous,
      spent,
      waiting: pending.length,
      stable: first !== undefined && first.id === head?.id && first.code === head.code && ninth === undefined,
      refusedAfterFive,
      pendingWithoutDevice: decision.pendingWithoutDevice,
      sameCode: credentials.sas === decision.code,
      admitted: stored?.id === decision.device.id && stored.did === decision.did && credentials.deviceId === stored.id,
      wroteAsDevice: thread.createdBy.id === decision.did && client.participant.id === decision.did,
      outsideGrant: denied._tag,
      cutOff,
      refusedOnReconnect: reconnect._tag,
      revokedRow: revoked !== undefined && revoked.revokedAt !== null,
    }
  })

  return yield* Effect.raceFirst(host, join)
}).pipe(Effect.timeout('10 seconds'), Effect.scoped)

/** The installation as a Durable Object: the relay plugin owns the whole schema in its SQLite. */
export class PairingObject {
  readonly #instance = WallClock.randomId()
  readonly #state: DurableObjectState
  readonly #env: RelayHostEnv

  constructor(state: DurableObjectState, env: RelayHostEnv) {
    this.#state = state
    this.#env = env
  }

  async fetch(request: Request): Promise<WorkerResponse> {
    const path = new URL(request.url).pathname
    if (path === '/pair/restart') this.#state.abort('fixture restart')
    const storage = durableObject(this.#state.storage)
    const kernel = hostedKernel({ storage, plugins: [makePortableThreadsPlugin()], bus: EventBuses.layerInProcess() })
    const services = Layer.mergeAll(storage, kernel, relayCryptoLayer, relaySocketLayer(this.#env.RELAY))
    if (path === '/pair/restored') {
      const restored = Effect.gen(function* () {
        const { rendezvous } = yield* installationAddress(yield* loadInstallationIdentity)
        const store = makeDeviceStore(yield* SqlClient.SqlClient)
        const [device] = yield* store.list(true)

        return {
          rendezvous,
          admitted: device !== undefined && device.confirmedAt !== null && device.name === 'phone',
          stillRevoked: device !== undefined && device.revokedAt !== null,
        }
      })
      return Response.json({ instance: this.#instance, ...(await Effect.runPromise(restored.pipe(Effect.provide(services)))) })
    }
    return Response.json({ instance: this.#instance, ...(await Effect.runPromise(exchange.pipe(Effect.provide(services)))) })
  }
}
