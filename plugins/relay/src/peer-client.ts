import type { FederationPeerClient } from '@notrecode/runtime-contracts/services'
import { makeRelayHttpClient } from './peer.ts'

/** The client the runtime hands federation (`notrecode.peerClient`): `relays://` peers through their relay, others as before. */
export const peerClient: FederationPeerClient['Service'] = options => makeRelayHttpClient({ underlying: options.client, identity: options.identity })
