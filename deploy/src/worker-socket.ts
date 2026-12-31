import type { Response as WorkerResponse, WebSocket as WorkerSocket, WebSocketPair as WorkerWebSocketPair } from '@cloudflare/workers-types'
import { serveSocket } from '@notrecode/transport/server'
import { Effect } from 'effect'
import { HttpServerResponse } from 'effect/http'
import * as Socket from 'effect/socket/Socket'

// workerd globals, typed by @cloudflare/workers-types; `declare` emits nothing, so the bundle imports nothing for them.
declare const WebSocketPair: typeof WorkerWebSocketPair
declare const Response: typeof WorkerResponse

let nextConnection = 0

/** The kept end as the socket Effect reads: its events relayed through a plain EventTarget, which Effect's types take. */
const socketOf = (peer: WorkerSocket): Socket.WebSocketLike => {
  const events = new EventTarget()
  peer.addEventListener('message', event => events.dispatchEvent(Object.assign(new Event('message'), { data: event.data })))
  peer.addEventListener('error', () => events.dispatchEvent(new Event('error')))
  peer.addEventListener('close', event => events.dispatchEvent(Object.assign(new Event('close'), { code: event.code, reason: event.reason })))
  peer.accept()
  return {
    get readyState() {
      return peer.readyState
    },
    addEventListener: (type, listener, options) => events.addEventListener(type, listener, options),
    removeEventListener: (type, listener) => events.removeEventListener(type, listener),
    send: data => peer.send(data),
    close: (code, reason) => peer.close(code, reason),
  }
}

/**
 * The transport's WebSocket inside a Durable Object. workerd hands a socket over as a pair, not through the HTTP
 * server's `upgrade`, so the object keeps one end and answers 101 with the other. The kept end speaks the same frame
 * protocol a paired machine's link dials on `notre serve` (first-frame token, exposure, live streams): the connection
 * runs detached from the request and ends when the socket closes, and the object stays awake while it is open.
 */
export const serveWorkerSocket = Effect.fn('worker socket serve')(function* (expose: ReadonlyArray<string>) {
  const pair = new WebSocketPair()
  const client = pair[0]
  const socket = yield* Socket.fromWebSocket(Effect.succeed(socketOf(pair[1])), { disableReconnects: true })
  yield* serveSocket({ socket, connectionId: `w${++nextConnection}`, expose, transport: 'websocket' }).pipe(
    // A peer that drops mid-frame ends its own connection; nothing else on the object waits on it.
    Effect.ignore,
    Effect.forkDetach,
  )

  return HttpServerResponse.raw(new Response(null, { status: 101, webSocket: client }))
})
