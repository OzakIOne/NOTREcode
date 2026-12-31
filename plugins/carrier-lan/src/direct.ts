import { CarrierDialFailed, type DirectCarrier, type DirectReach } from '@notrecode/runtime-contracts/relay-carrier'
import { Effect } from 'effect'
import type { LanCarriers } from './carrier.ts'

/** The path a reach answers on, as the records report it: the address the records end up going through. */
const blocked = (message: string, hint: string) => new CarrierDialFailed({ kind: 'lan', message, hint })

/**
 * The LAN carrier as the relay's path ladder reads it: the installation listens while it serves and lists its addresses in
 * the offers it mints; a joiner dials every address the offer carries. A reach lists at least one address, or there is
 * nothing to dial.
 */
export const lanDirectCarrier = (carriers: LanCarriers): DirectCarrier => ({
  kind: 'lan',
  listen: options =>
    carriers.listen({ identity: options.identity, rendezvous: options.rendezvous }).pipe(
      Effect.mapError(error => blocked(error.message, error.hint)),
      Effect.map(listening => ({
        reach: { kind: 'lan', addresses: listening.reach.addresses } satisfies DirectReach,
        accept: listening.accept,
      })),
    ),
  dial: options =>
    options.reach.addresses.length === 0
      ? Effect.fail(
          blocked(
            'the offer lists a LAN reach with no address',
            'Ask the other installation to serve again (`notre serve`); the path ladder falls back to the relay.',
          ),
        )
      : carriers
          .dial({ installation: options.installation, rendezvous: options.rendezvous, reach: { addresses: options.reach.addresses } })
          .pipe(Effect.mapError(error => blocked(error.message, error.hint))),
})
