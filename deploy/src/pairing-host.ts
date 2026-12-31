import { loadInstallationIdentity } from '@notrecode/federation/installation-identity'
import { runRelayHost, type RelayHostOptions } from '@notrecode/relay/host'
import { makeDeviceStore, migrations } from '@notrecode/relay/store'
import { migrate } from '@notrecode/storage'
import { Clock, type Duration, Effect, PubSub, Ref, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import { WorkerAuth } from './device-auth.ts'
import { workerExposedOperations } from './worker-app.ts'

/** Joiners one offer may hold at once, as `research/worker-pairing-2026-12-27.md` sets them. */
const waitingPerOffer = 8

const decodeLatest = Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ until: Schema.NullOr(Schema.Number) })))

/**
 * Pairing for one installation's Durable Object, on the relay plugin's own host and device store: no second store and no
 * second handshake. One yes admits one device (`singleUse`), a device reaches at most what the Worker serves, and a
 * device revoked here loses its open sessions at once, not at the next re-read of its row.
 */
export const makePairingHost = Effect.fn('deploy pairing host')(function* (options: {
  /** The relay room's base URL the object dials, such as `wss://relay.internal` behind the `RELAY` binding. */
  readonly relay: string
  /** How often an open session re-reads its row, for a revocation made by another instance of the object. Default 30 s. */
  readonly revocationCheck?: Duration.Input | undefined
  readonly reconnect?: RelayHostOptions['reconnect']
  readonly requestDecisionCheck?: Duration.Input | undefined
}) {
  yield* migrate({ plugin: 'relay', migrations })
  const sql = yield* SqlClient.SqlClient
  const store = makeDeviceStore(sql, { waiting: waitingPerOffer, singleUse: true })
  const identity = yield* loadInstallationIdentity
  const revoked = yield* PubSub.sliding<string>(64)
  const sessions = yield* Ref.make(0)

  /** The installation's side of its room for as long as the effect runs. */
  const run = (emit: Parameters<typeof runRelayHost>[1]) =>
    runRelayHost(
      {
        relay: options.relay,
        identity,
        store,
        sessions,
        revoked,
        exposureOf: device => WorkerAuth.ceiling(device.expose, workerExposedOperations),
        revocationCheck: options.revocationCheck,
        reconnect: options.reconnect,
        requestDecisionCheck: options.requestDecisionCheck,
      },
      emit,
    )

  /** Stamps the device revoked, then closes every session it holds here; its token and key stop working on reconnect. */
  const revoke = (id: string) => Effect.andThen(store.revoke(id), PubSub.publish(revoked, id))

  /**
   * When the last `code` offer expires, or 0 with none left. Read from the store, not from memory, so an object that
   * restarted while an offer was open finds it again. A spent offer still counts until it expires: the joiner it admitted
   * collects its token over this socket after the approval.
   */
  const openUntil = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis
    const rows = yield* sql`SELECT MAX(expires_at) AS until FROM relay_pairings WHERE kind IN ('code', 'spent') AND expires_at > ${now}`.pipe(
      Effect.flatMap(decodeLatest),
    )

    return rows[0]?.until ?? 0
  })

  return { identity, store, sessions, run, revoke, openUntil }
})
