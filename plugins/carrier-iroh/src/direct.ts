import { CarrierDialFailed, CarrierUnavailable, type DirectCarrier, type DirectReach } from '@notrecode/runtime-contracts/relay-carrier'
import { Effect } from 'effect'
import type { IrohCarriers, IrohReach } from './carrier.ts'
import type { IrohCarrierFailed, IrohUnavailable } from './errors.ts'

/** Each iroh failure keeps its meaning in the relay's vocabulary: absent on this platform, or a dial that did not connect. */
const relayError = (error: IrohUnavailable | IrohCarrierFailed) =>
  error._tag === 'IrohUnavailable'
    ? new CarrierUnavailable({ kind: 'iroh', message: error.message, hint: error.hint })
    : new CarrierDialFailed({ kind: 'iroh', message: error.message, hint: error.hint })

/** What an offer lists: the bound addresses, and the iroh relay only when the endpoint has one (`relays: []` has none). */
const reachOf = (reach: IrohReach): DirectReach =>
  reach.relayUrl === null ? { kind: 'iroh', addresses: reach.addresses } : { kind: 'iroh', addresses: reach.addresses, relayUrl: reach.relayUrl }

/**
 * The iroh carrier as the relay's path ladder reads it: the installation listens while it serves and lists the bound
 * addresses (and its iroh relay) in its offers; a joiner dials the installation's did through them. The relay races it
 * against its own WebSocket and runs the same handshake on whichever connects first.
 */
export const irohDirectCarrier = (carriers: IrohCarriers): DirectCarrier => ({
  kind: 'iroh',
  listen: options =>
    carriers.listen({ identity: options.identity }).pipe(
      Effect.mapError(relayError),
      Effect.map(listening => ({
        reach: reachOf(listening.reach),
        accept: Effect.mapError(listening.accept, error => new CarrierDialFailed({ kind: 'iroh', message: error.message, hint: error.hint })),
      })),
    ),
  dial: options =>
    carriers
      .dial({ identity: options.identity, did: options.installation, addresses: options.reach.addresses, relayUrl: options.reach.relayUrl })
      .pipe(Effect.mapError(relayError)),
})
