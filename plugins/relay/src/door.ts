import { Option, Schema } from 'effect'
import { Base64Url } from 'effect/encoding'
import { DirectReach } from '@notrecode/runtime-contracts/relay-carrier'

/**
 * What a `code` offer hands the person who joins: a reusable **door** that names the installation and where to ask, and
 * carries **no secret**. The joiner opens a `request`-mode channel to that rendezvous, the handshake fixes the 8-character
 * code both sides show, and the owner lets the device in with `pairing.decide`. A leaked door is therefore worth nothing
 * without the owner: it only says where to knock, and five refused or expired requests burn it.
 */
export const PairingDoor = Schema.Struct({
  /** The relay to dial. */
  relay: Schema.String,
  /** The installation's rendezvous id on that relay. */
  rendezvous: Schema.String,
  /** The installation did to pin: a relay that swaps its key fails the handshake. */
  installation: Schema.String.check(Schema.isStartingWith('did:key:z')),
  /** The pending `code` offer (a door) this value was minted from. */
  door: Schema.String,
  /** When the door stops answering; the joiner gives up at that instant instead of waiting forever. */
  expiresAt: Schema.Number,
  /**
   * The direct carriers the installation listened on when it minted the door (iroh's bound addresses, its iroh relay), in
   * ladder order. A joiner races them against the relay and keeps the first that connects; absent means relay only.
   */
  direct: Schema.optionalKey(Schema.Array(DirectReach)),
})
export type PairingDoor = typeof PairingDoor.Type

/** The prefix a pasted door starts with: a link and a code are never mistaken for one. */
const prefix = 'notre-door-1:'

const utf8 = new TextEncoder()
const fromUtf8 = new TextDecoder()

const decodeDoor = Schema.decodeUnknownOption(Schema.fromJsonString(PairingDoor))

export const PairingDoors = {
  /** `notre-door-1:<base64url of the fields>`: one line a person pastes into `notre join`. */
  format: (door: PairingDoor): string => `${prefix}${Base64Url.encode(utf8.encode(JSON.stringify(door)))}`,
  /** The fields of a pasted door; `None` for anything else, including a door that lost a field. */
  parse: (text: string): Option.Option<PairingDoor> => {
    const trimmed = text.trim()
    if (!trimmed.startsWith(prefix)) return Option.none()
    const decoded = Base64Url.decode(trimmed.slice(prefix.length))
    if (decoded._tag === 'Failure') return Option.none()
    return decodeDoor(fromUtf8.decode(decoded.success))
  },
}
