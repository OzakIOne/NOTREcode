import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import { makeNodeHttpServer } from '@maocode/transport'
import { Config, Console, Effect } from 'effect'
import { HttpServer } from 'effect/http'
import { makeRelayApp, type RelayAppOptions } from './relay-app.ts'

interface RelayServer {
  /** `http://host:port`. */
  readonly url: string
  /** `ws://host:port`: what an installation's `relay.url` points at. */
  readonly wsUrl: string
  readonly rooms: Effect.Effect<number>
  /** WebSockets accepted since start, per role. */
  readonly connections: Effect.Effect<{ readonly host: number; readonly client: number }>
}

/**
 * A relay on Node, for local tests and a VPS: the same hub the Durable Object runs. Listens on 127.0.0.1 and a free port
 * unless told otherwise; closing the scope stops it.
 */
export const serveRelay = Effect.fn('relay serve')(function* (
  options: RelayAppOptions & { readonly port?: number | undefined; readonly host?: string | undefined } = {},
) {
  const relay = makeRelayApp(options)
  const server = yield* makeNodeHttpServer({ port: options.port ?? 0, host: options.host ?? '127.0.0.1', websocket: { clientTracking: false } })
  yield* server.serve(relay.app)
  const url = HttpServer.formatAddress(server.address)
  const running: RelayServer = { url, wsUrl: url.replace(/^http/, 'ws'), rooms: relay.hub.rooms, connections: relay.connections }
  return running
})

/**
 * `node plugins/relay/src/node.ts`: a standalone relay for a VPS. `NOTRECODE_RELAY_HOST` (default 127.0.0.1, put TLS in
 * front of it) and `NOTRECODE_RELAY_PORT` (default 8787). Prints one `READY {"url":…}` line.
 */
if (import.meta.main)
  Effect.gen(function* () {
    const host = yield* Config.String('NOTRECODE_RELAY_HOST').pipe(Config.withDefault('127.0.0.1'))
    const port = yield* Config.Int('NOTRECODE_RELAY_PORT').pipe(Config.withDefault(8787))
    const relay = yield* serveRelay({ host, port })
    yield* Console.log(`READY ${JSON.stringify({ url: relay.url, wsUrl: relay.wsUrl })}`)
    return yield* Effect.never
  }).pipe(Effect.scoped, NodeRuntime.runMain)
