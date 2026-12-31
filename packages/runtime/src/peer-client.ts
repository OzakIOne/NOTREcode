import type { FederationPeerClient, PeerClientModule } from '@notrecode/runtime-contracts/services'
import { Effect, Option } from 'effect'
import { HttpClient, HttpClientError, type HttpClientRequest } from 'effect/http'
import { loadPluginEffect } from './plugin-load.ts'

/** The peer client a plugin's manifest declares (`notrecode.peerClient`), its module loaded only when called. */
export interface DeclaredPeerClient {
  readonly plugin: string
  readonly load: () => Promise<PeerClientModule>
}

const relayUrl = /^relays?:\/\//u

const unreachable = (request: HttpClientRequest.HttpClientRequest) =>
  new HttpClientError.HttpClientError({
    reason: new HttpClientError.TransportError({
      request,
      description:
        'this peer is reached through a relay, and no installed plugin can do that. Install the relay plugin (notre plugins add @notrecode/relay), then restart notrecode',
    }),
  })

/** Plain HTTP for every peer; one behind a relay fails with the plugin that is missing instead of an unknown URL scheme. */
const plainHttpOnly = (client: HttpClient.HttpClient) =>
  HttpClient.make(request => (relayUrl.test(request.url) ? Effect.fail(unreachable(request)) : client.execute(request)))

/**
 * The HTTP client federation calls its peers with. `declared` is read, and its module imported, only when the federation
 * plugin builds its first client, so a boot without federation evaluates none of it. A build with no such plugin, or one
 * whose module cannot be loaded, still reaches every plain HTTP peer.
 */
export const makePeerClient =
  (declared: Effect.Effect<Option.Option<DeclaredPeerClient>>): FederationPeerClient['Service'] =>
  options =>
    Effect.gen(function* () {
      const found = yield* declared
      if (Option.isNone(found)) return plainHttpOnly(options.client)
      const module = yield* loadPluginEffect(found.value.plugin, found.value.load).pipe(
        Effect.map(Option.some),
        Effect.catch(missing =>
          Effect.as(Effect.logWarning(`${missing.message}; peers behind a relay cannot be reached (${missing.hint})`), Option.none<PeerClientModule>()),
        ),
      )

      return Option.isNone(module) ? plainHttpOnly(options.client) : yield* module.value.peerClient(options)
    })
