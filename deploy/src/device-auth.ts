import { DeviceRules, makeDeviceStore } from '@notrecode/relay/store'
import { Authenticate, type Authenticated, Unauthenticated } from '@notrecode/transport/server'
import { sameToken } from '@notrecode/runtime-contracts/tokens'
import { Clock, Effect, Layer } from 'effect'
import { Digest } from 'effect/crypto'
import { SqlClient } from 'effect/sql'

/**
 * What one device reaches on this deployment: its pairing's grant within `exposure`. A grant of `@default`, or an empty
 * one, is the deployment's default, which is all of `exposure`; any other entry counts only if `exposure` names it.
 */
const deviceCeiling = (expose: ReadonlyArray<string>, exposure: ReadonlyArray<string>): ReadonlySet<string> =>
  new Set(expose.length === 0 || expose.includes('@default') ? exposure : expose.filter(id => exposure.includes(id)))

const ownerOf = (owner: ReadonlyMap<string, Authenticated>, token: string): Authenticated | undefined => {
  // In constant time per entry, so a near-miss costs what a miss costs (the table holds the owner's token alone).
  for (const [expected, found] of owner) if (sameToken(token, expected)) return found
  return undefined
}

/** The Worker's credentials with pairing off: the owner's token alone, compared in constant time. */
const layerOwnerToken = (owner: ReadonlyMap<string, Authenticated>) =>
  Layer.succeed(Authenticate, {
    authenticate: token => {
      const found = ownerOf(owner, token)
      return found === undefined
        ? Effect.fail(new Unauthenticated({ reason: 'unknown token; check the token the client connects with' }))
        : Effect.succeed(found)
    },
  })

/**
 * The Worker's credentials once pairing is on: the owner's token from the deployment's secret, and every device the
 * relay store paired, looked up by the sha-256 of the bearer it presents. A device reaches at most `exposure`, and only
 * what its own pairing granted; it is recorded as its own did, never as the service or the owner.
 *
 * Every call re-reads the device's row (`recheck`), so a revoke or an expiry refuses the next call on an open stream too.
 */
const layerDeviceTokens = (options: {
  /** The owner's token and what it authenticates as. An empty token is never in the table: it refuses everybody. */
  readonly owner: ReadonlyMap<string, Authenticated>
  /** The most a device may reach on this deployment: the profile's exposed thread operations. */
  readonly exposure: ReadonlyArray<string>
}) =>
  Layer.effect(
    Authenticate,
    Effect.gen(function* () {
      const store = makeDeviceStore(yield* SqlClient.SqlClient)
      const digest = yield* Digest.Digest
      const refused = (reason: string) => new Unauthenticated({ reason })
      const admits = (id: string) =>
        Effect.gen(function* () {
          const device = yield* store.byId(id).pipe(Effect.mapError(error => refused(`${error.message}; ask the owner to check the device list`)))
          const refusal = device === undefined ? 'revoked' : DeviceRules.refusal(device, yield* Clock.currentTimeMillis)
          if (refusal === 'revoked') return yield* Effect.fail(refused('this device was revoked; pair it again'))
          if (refusal === 'expired') return yield* Effect.fail(refused("this device's access expired; pair it again"))
          if (refusal === 'unconfirmed') return yield* Effect.fail(refused('this device waits for the owner to compare its code; ask them to decide'))
        })

      return Authenticate.of({
        authenticate: token =>
          Effect.gen(function* () {
            const owner = ownerOf(options.owner, token)
            if (owner !== undefined) return owner
            const found = yield* store.byToken(token).pipe(
              Effect.provideService(Digest.Digest, digest),
              Effect.mapError(error => refused(error.message)),
            )
            if (found === undefined) return yield* Effect.fail(refused('unknown token; check the token the client connects with'))
            yield* admits(found.id)
            const ceiling = deviceCeiling(found.expose, options.exposure)

            return { participant: { id: found.did, kind: 'human' as const }, scope: {}, granted: ceiling, ceiling, recheck: admits(found.id) }
          }),
      })
    }),
  )

/** The Worker's credentials: what a device reaches, and the token tables with pairing off and on. */
export const WorkerAuth = { ceiling: deviceCeiling, ownerToken: layerOwnerToken, deviceTokens: layerDeviceTokens }
