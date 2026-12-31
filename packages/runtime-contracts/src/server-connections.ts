import type { ConnectionRegistry } from '@notrecode/transport'
import { Context, Schema } from 'effect'

/**
 * The transport's connection registry for this process, when the process serves one. The runtime creates the registry
 * once per server profile and provides it, so the transport, the relay host and the server-clients plugin all see the
 * same sessions. A process that runs no server has no such service. It lives here, so a module that provides or reads it
 * imports no plugin.
 */
export class ServerConnections extends Context.Service<ServerConnections, ConnectionRegistry>()('notrecode/ServerConnections') {}

const HttpIdleMillis = Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1_000, maximum: 3_600_000 }))).annotate({
  description: "How long an HTTP client's record survives without a call before `server.clients` drops it. Default 60 000.",
})

/** The server-clients plugin's config, as far as the registry needs it before any plugin loads. */
const RegistryOptions = Schema.Struct({ httpIdleMillis: HttpIdleMillis })

/** How long the registry keeps an HTTP client that went quiet: the option the server-clients plugin offers. */
export const HttpIdle = {
  option: HttpIdleMillis,
  /** The value set in the plugin's own config, for the registry; `undefined` when none is or the plugin would refuse it, and the registry's own default holds. */
  from: (config: Schema.Json | undefined): number | undefined => {
    const decoded = Schema.decodeUnknownOption(RegistryOptions)(config ?? {})
    return decoded._tag === 'Some' ? decoded.value.httpIdleMillis : undefined
  },
}
