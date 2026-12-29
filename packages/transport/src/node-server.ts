// The transport's node:http server factory (the host package holds the other node:* import, node:os). Every Node HTTP
// server (transport, runtime mounts, federation) binds through `makeNodeHttpServer`, so code elsewhere stays on effect/http.
// oxlint-disable-next-line no-restricted-imports -- NodeHttpServer.make/layer/layerConfig all take a node:http server factory; @effect/platform-node 4.1.5 exports no factory-free variant
import { IncomingMessage, type OutgoingHttpHeader, type OutgoingHttpHeaders, Server, ServerResponse } from 'node:http'
import type * as NodeHttpServer from '@effect/platform-node/NodeHttpServer'
import { Host } from '@notrecode/host/host'
import { Duration, Effect, Option, Schema } from 'effect'
import { HttpServer } from 'effect/http'
import { defaultBodyLimit, withBodyLimit } from './body-limit.ts'
import { onThisMachine } from './same-machine.ts'
import { makeTransportApp, type TransportOptions } from './server.ts'

export interface RunningServer {
  /** `http://host:port`, for `POST /invoke/<id>`. */
  readonly url: string
  /** `ws://host:port`, for `connect`. */
  readonly wsUrl: string
}

/**
 * The `ws` options every browser-facing Node listener passes: no client tracking (the connection registry owns it) and
 * `permessage-deflate` negotiated on the upgrade, so a browser's large JSON frames travel compressed with no client
 * change. Every frame is compressed, small ones too, because `ws` applies its size threshold only when the server gives
 * up its shared compression window (`serverNoContextTakeover`), which this server does not do. Measured on a simulated
 * line (150 ms, 10 Mbit/s, 60 answers in a burst, one host): 52 kB with the page answer after 227 ms; plain small frames
 * 68 to 75 kB and about 181 ms; no compression 321 kB and 377 ms. So the shared window stays. Every browser already offers
 * the extension; a client that does not negotiate it, or one on this machine (`onThisMachine`), receives plain text.
 */
export const browserWebSocketOptions = {
  clientTracking: false,
  perMessageDeflate: true,
} satisfies NonNullable<NodeHttpServer.Options['websocket']>

/**
 * A Node `HttpServer` listening per `options`; closing the scope stops it. The platform module is imported on demand: it
 * imports the fetch client as a namespace for its test layer, so a static import here would put the fetch client in every
 * chunk that shares one with this file -- the CLI profile chunk included, which then loads it to bind nothing.
 */
export const makeNodeHttpServer = (options: NodeHttpServer.Options) => Effect.map(makeNodeListener(options), listener => listener.server)

/**
 * How long a server that hands its port over still answers on the connections it had accepted: long enough for a request
 * already on its way, short enough that a page moves to the next server at once.
 */
export const handoverGrace = Duration.seconds(1)

/** `makeNodeHttpServer`, for a server that may hand its port to a next one. */
export const makeNodeListener = Effect.fn('transport listen')(function* (options: NodeHttpServer.Options) {
  const module = yield* Effect.promise(() => import('@effect/platform-node/NodeHttpServer'))
  const host = yield* Host
  // Read at each upgrade: a tailnet or a Wi-Fi address may come after the server started.
  const machine = Effect.map(Effect.all([host.networkAddresses, host.hostname]), ([addresses, hostname]) => ({
    addresses: addresses.map(entry => entry.address),
    hostname,
  }))
  const node = stoppableServer()
  // Registered before the platform's own upgrade listener, which negotiates with the offer this one leaves. One connection
  // sends its frames strictly in order, and each compressed one waits for a worker thread and then for the event loop, so
  // on a busy server every answer ahead of a page adds its own wait; on this machine the bytes it saves cost nothing.
  node.on('upgrade', (request: IncomingMessage) => {
    // oxlint-disable-next-line effect-antislop/no-domain-effect-run -- Node's upgrade event is a sync callback: `ws` reads the offer as soon as it returns
    const here = Effect.runSync(machine)
    if (onThisMachine({ peer: request.socket.remoteAddress, headers: request.headers }, here)) delete request.headers['sec-websocket-extensions']
  })
  const platform = yield* module.make(() => node, options)
  const limited = withBodyLimit(defaultBodyLimit)
  const server = HttpServer.make({
    address: platform.address,
    serve: (app, middleware) => (middleware === undefined ? platform.serve(limited(app)) : platform.serve(limited(app), middleware)),
  })

  return {
    server,
    /**
     * The listening socket's descriptor: a process that inherits it accepts from the same queue (`listen({ fd })`), so the
     * port is never closed between the two. `None` where the runtime does not tell it (Windows, Bun).
     */
    descriptor: Effect.sync(() => Option.map(decodeHandle(node), listening => listening._handle.fd)),
    /** Said before the scope closes: the port is let go at once, and accepted connections get `handoverGrace` to ask. */
    handOver: Effect.sync(() => {
      node.handsOver = true
    }),
  }
})

/** Node keeps a listening socket's descriptor on its handle and has no public reader for it. */
const decodeHandle = Schema.decodeUnknownOption(Schema.Struct({ _handle: Schema.Struct({ fd: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)) }) }))

type Connection = IncomingMessage['socket']

/**
 * A server whose stop waits only on the requests it is answering. Node's `close` ends the connections idle at that
 * moment and waits on every other one, so a client interrupted mid-call held an in-process `notre serve` for the 4 s undici
 * keeps a socket: the connections it had dialed but never sent a request on, and the keep-alive one an answer in flight
 * leaves behind. On stop, a connection that never carried a request is dropped, and an answer written once the server
 * stopped listening says `Connection: close`, so Node ends its connection as soon as it is sent. A server that hands its
 * port over does the same `handoverGrace` later, so a request on its way to it is answered rather than reset.
 */
const stoppableServer = () => {
  const requested = new WeakSet<Connection>()
  const connections = new Set<Connection>()
  // Built for every request whose headers arrived, an upgrade included: a WebSocket keeps its close handshake. Every
  // argument is forwarded and the connection read back from the message: Bun's node:http builds it from a private token
  // and seven more arguments, not from the socket, and a message built from the first argument alone has no method or URL.
  class RequestedMessage extends IncomingMessage {
    constructor(...args: ConstructorParameters<typeof IncomingMessage>) {
      super(...args)
      requested.add(this.socket)
    }
  }
  class StoppingResponse<Request extends IncomingMessage = IncomingMessage> extends ServerResponse<Request> {
    override writeHead(statusCode: number, statusMessage?: string, headers?: OutgoingHttpHeaders | OutgoingHttpHeader[]): this
    override writeHead(statusCode: number, headers?: OutgoingHttpHeaders | OutgoingHttpHeader[]): this
    override writeHead(
      statusCode: number,
      messageOrHeaders?: string | OutgoingHttpHeaders | OutgoingHttpHeader[],
      headers?: OutgoingHttpHeaders | OutgoingHttpHeader[],
    ): this {
      if (!server.listening) this.shouldKeepAlive = false
      return typeof messageOrHeaders === 'object' ? super.writeHead(statusCode, messageOrHeaders) : super.writeHead(statusCode, messageOrHeaders, headers)
    }
  }
  class StoppableServer extends Server {
    handsOver = false
    override close(callback?: (error?: Error) => void): this {
      super.close(callback)
      // The immediate runs after the loop read its sockets: a request that arrived while this process was busy is answered.
      if (this.handsOver) setTimeout(() => setImmediate(() => this.dropQuiet()), Duration.toMillis(handoverGrace))
      else this.dropQuiet()
      return this
    }
    /** `close` calls it on the way: a server that hands over keeps its idle connections for the grace. */
    override closeIdleConnections(): void {
      if (!this.handsOver) super.closeIdleConnections()
    }
    private dropQuiet(): void {
      super.closeIdleConnections()
      for (const connection of connections) if (!requested.has(connection)) connection.destroy()
    }
  }
  const server = new StoppableServer({ IncomingMessage: RequestedMessage, ServerResponse: StoppingResponse })
  server.on('connection', connection => {
    connections.add(connection)
    connection.once('close', () => connections.delete(connection))
  })
  return server
}

/** Binds the transport on Node. Listens on 127.0.0.1 and a free port unless told otherwise; closing the scope stops it. */
export const serve = Effect.fn('transport serve')(function* (
  options: TransportOptions & { readonly port?: number | undefined; readonly host?: string | undefined },
) {
  const app = yield* makeTransportApp(options)
  // Without client tracking the lazily created WebSocketServer closes at once; with it, its release (registered at the first
  // upgrade, so it runs before the serve finalizer that closes upgraded sockets) waits for open connections forever.
  const server = yield* makeNodeHttpServer({ port: options.port ?? 0, host: options.host ?? '127.0.0.1', websocket: browserWebSocketOptions })
  yield* server.serve(app)

  const url = HttpServer.formatAddress(server.address)
  const running: RunningServer = { url, wsUrl: url.replace(/^http/, 'ws') }
  return running
})
