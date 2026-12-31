import * as NodeCrypto from '@effect/platform-node/NodeCrypto'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Layer } from 'effect'
import { FetchHttpClient } from 'effect/http'
import { KeyIdentities } from '@notrecode/runtime-contracts/key-identity'

/**
 * Every platform service federation needs on Node, provided once by an entry point: Ed25519 keys and secure random from
 * `NodeCrypto`, the HTTP client, and the node platform services.
 */
export const nodeFederationLayer = Layer.mergeAll(KeyIdentities.layer.pipe(Layer.provideMerge(NodeCrypto.layer)), FetchHttpClient.layer, NodeServices.layer)
