import { contribute, Verdict } from '@notrecode/kernel/contribution'
import { Kernel, type KernelShape } from '@notrecode/kernel/kernel-service'
import { definePlugin, type Plugin } from '@notrecode/kernel/plugin'
import { PairingFailure, pairingDecide, pairingOffer, pairingRequests } from '@notrecode/pairing/contracts'
import { pairingPlugin } from '@notrecode/pairing/plugin'
import { relayCryptoLayer } from '@notrecode/relay/channel'
import { devicesList, devicesRevoke, RelayFailure } from '@notrecode/relay/contracts'
import { installationAddress } from '@notrecode/relay/host'
import { relayPairingMethods } from '@notrecode/relay/pairing-methods'
import { Clock, Duration, Effect, FiberHandle, Layer, Ref, type Schedule } from 'effect'
import type { SqlClient } from 'effect/sql'
import { makePairingHost } from './pairing-host.ts'
import { type RelayBinding, relaySocketLayer } from './relay-socket.ts'

/**
 * Pairing as an opt-in of this deployment profile: off unless `NOTRECODE_PAIRING` is `on`. Turned on, the object runs
 * the relay plugin's device store on its own SQLite, offers the `code` method of the portable pairing plugin, and lets
 * its owner list and revoke the devices it paired. A paired device then calls the Worker over HTTP with its own
 * credential (`./device-auth.ts`), reaching at most the profile's thread operations.
 *
 * The object is the installation side of its own relay room only while an offer is open: a `code` offer opens the host
 * socket through the `RELAY` binding and keeps it until the last offer expires (at most an hour each), so an idle
 * object holds no socket.
 */
export interface PairingProfileEnv {
  readonly NOTRECODE_PAIRING?: string | undefined
  /** This Worker's public relay address (`wss://<worker host>`): what an offer tells a joiner to dial. */
  readonly NOTRECODE_RELAY_URL?: string | undefined
}

/** What the owner's token reaches once pairing is on. Devices never reach these (`./device-auth.ts` caps them). */
export const pairingExposedOperations: ReadonlyArray<string> = [
  'pairing.methods',
  'pairing.offer',
  'pairing.requests',
  'pairing.decide',
  devicesList.id,
  devicesRevoke.id,
]

export const pairingEnabled = (env: PairingProfileEnv): boolean => (env.NOTRECODE_PAIRING ?? '').trim().toLowerCase() === 'on'

/** The longest an offer may stay open here: its host socket keeps two objects awake for that long. */
const longestOfferSeconds = 60 * 60

const notOffered = new PairingFailure({
  message: 'this deployment offers pairing by code only',
  hint: 'Offer with `notre pairing offer code` against this Worker, then compare the code on both sides.',
})

const stored = <A, E extends { readonly message: string }, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.mapError(effect, error => new RelayFailure({ message: error.message, hint: 'Try again; if it keeps failing, redeploy the Worker.' }))

export interface WorkerPairingOptions {
  /** `NOTRECODE_RELAY_URL`, or `undefined`: offers then answer that the relay address is not set. */
  readonly relay: string | undefined
  readonly binding: RelayBinding
  /** How often `pairing.watch` re-reads an offer. Default 1 s. */
  readonly check?: Duration.Input | undefined
  /** How the host socket redials while an offer is open. Default the relay host's own. */
  readonly reconnect?: Schedule.Schedule<unknown> | undefined
}

/** The store, the `code` method and the device readers on the object's SQLite, as one plugin. */
const devicesPlugin = (options: WorkerPairingOptions): Plugin<SqlClient.SqlClient> => {
  const services = Layer.mergeAll(relayCryptoLayer, relaySocketLayer(options.binding))
  return definePlugin({
    id: 'deploy-pairing',
    version: '1.0.0',
    operations: [devicesList, devicesRevoke],
    setup: Effect.gen(function* () {
      const host = yield* makePairingHost({ relay: options.relay ?? '', reconnect: options.reconnect })
      const { rendezvous } = yield* installationAddress(host.identity)
      // Whether the hold below runs, since when, and whether an offer came while it was deciding to stop: one Ref, so an
      // offer minted between its last read of the store and its end is never dropped.
      const holding = yield* Ref.make({ running: false, again: false, since: 0 })
      const holder = yield* FiberHandle.make<void, never>()
      const openFor = Effect.map(Effect.zip(host.openUntil, Clock.currentTimeMillis), ([until, now]) => until - now).pipe(Effect.orElseSucceed(() => 0))
      const check = Duration.fromInputUnsafe(options.check ?? Duration.seconds(1))
      const untilClosed: Effect.Effect<void> = Effect.suspend(() =>
        Effect.gen(function* () {
          const left = yield* openFor
          if (left <= 0) return
          // Re-read every check interval: an offer made meanwhile can only extend it.
          yield* Effect.sleep(Duration.min(Duration.millis(left), check))
          yield* untilClosed
        }),
      )
      const stillWanted = Ref.modify(holding, state => (state.again ? [true, { ...state, again: false }] : [false, { ...state, running: false, again: false }]))
      const hold = (kernel: KernelShape) =>
        Effect.raceFirst(
          host.run(() => Effect.void),
          untilClosed,
        ).pipe(
          Effect.ignore,
          Effect.andThen(stillWanted),
          Effect.repeat({ while: again => again }),
          Effect.asVoid,
          Effect.provideService(Kernel, kernel),
          Effect.provide(services),
        )
      /** Opens the host socket while an offer is open; an offer that comes while it is open keeps it open. */
      const keepOpen = Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis
        const start = yield* Ref.modify(holding, state =>
          state.running ? [false, { ...state, again: true }] : [true, { running: true, again: false, since: now }],
        )
        if (!start) return
        yield* FiberHandle.run(holder, hold(yield* Kernel))
      })
      // Setup has no kernel, so an object that restarted with an offer open dials its room again when its owner next reads
      // the requests: what they do while a joiner waits.
      const resumeIfOpen = Effect.flatMap(openFor, left => (left > 0 ? keepOpen : Effect.void))

      return [
        ...relayPairingMethods({
          url: options.relay,
          appUrl: undefined,
          identity: host.identity,
          rendezvous,
          store: host.store,
          directReaches: Effect.succeed([]),
          carriers: Effect.succeed([]),
          mintLink: () => Effect.fail(notOffered),
          check: options.check ?? Duration.seconds(1),
        }),
        contribute(pairingOffer).admit({
          name: 'offer-lifetime',
          guard: input =>
            Effect.succeed(
              (input.ttlSeconds ?? 0) > longestOfferSeconds
                ? Verdict.deny(`an offer on this deployment lives at most ${String(longestOfferSeconds / 60)} minutes; offer again with a shorter ttlSeconds`)
                : Verdict.allow,
            ),
        }),
        contribute(pairingRequests).observe({ name: 'host-socket', tap: event => (event._tag === 'Succeeded' ? resumeIfOpen : Effect.void) }),
        contribute(pairingDecide).admit({
          name: 'joiner-reachable',
          guard: input =>
            Effect.gen(function* () {
              if (!input.allow) return Verdict.allow
              const request = yield* Effect.orElseSucceed(host.store.request(input.request), () => undefined)
              const state = yield* Ref.get(holding)
              // A joiner that waited before this socket opened lost its channel with the last one: no token could reach it.
              if (request !== undefined && (!state.running || request.createdAt < state.since))
                return Verdict.deny('the device that asked is no longer connected; ask it to pair again with a fresh code')

              return Verdict.allow
            }),
        }),
        contribute(pairingOffer).observe({
          name: 'host-socket',
          tap: event => (event._tag === 'Succeeded' && event.input.method === 'code' && options.relay !== undefined ? keepOpen : Effect.void),
        }),
        contribute(devicesList).impl({
          name: 'deploy',
          strength: 'default',
          run: input => Effect.map(stored(host.store.list(input.includeRevoked ?? false)), devices => ({ devices })),
        }),
        contribute(devicesRevoke).impl({
          name: 'deploy',
          strength: 'default',
          run: input =>
            Effect.gen(function* () {
              const before = yield* stored(host.store.byId(input.id))
              if (before === undefined)
                return yield* new RelayFailure({
                  message: `no device ${input.id}`,
                  hint: 'List the paired devices with devices.list and pass one of their ids.',
                })
              // Through the host, so the device's open relay session closes now, not at the next re-read.
              yield* stored(host.revoke(input.id))

              return (yield* stored(host.store.byId(input.id))) ?? before
            }),
        }),
      ]
    }).pipe(Effect.provide(services)),
  })
}

/** The plugins pairing adds to the profile: the portable contracts and this deployment's store and method. */
export const workerPairingPlugins = (options: WorkerPairingOptions): ReadonlyArray<Plugin<SqlClient.SqlClient>> => [pairingPlugin(), devicesPlugin(options)]
