import type { Response as WorkerResponse, WebSocketPair as WorkerWebSocketPair } from '@cloudflare/workers-types'
import { relayCryptoLayer } from '@notrecode/relay/client'
import { defaultRelayLimits, makeRelayHub, RelayCloseCodes, Rendezvous, type RelayPeer } from '@notrecode/relay/hub'
import { Effect, ManagedRuntime, Option } from 'effect'
import type { Digest, Signature } from 'effect/crypto'

// workerd globals, typed by @cloudflare/workers-types; `declare` emits nothing, so the bundle imports nothing for them.
declare const WebSocketPair: typeof WorkerWebSocketPair
declare const Response: typeof WorkerResponse

const runtime = ManagedRuntime.make(relayCryptoLayer)

/** Frames and bytes one socket may have waiting for the hub before it is closed; the hub only sees what is queued. */
const maxQueuedFrames = 64
const maxQueuedBytes = 2 * 1024 * 1024

/** A socket that already closed throws on send/close in workerd; the hub has nothing left to tell it. */
const quietly = (action: () => void) => {
  try {
    action()
  } catch {
    // The peer is gone; its close event cleans up the room.
  }
}

/**
 * One relay room per rendezvous id: the installation and its devices meet here and the object forwards opaque strings
 * between them through the same hub as the Node relay (`@notrecode/relay/hub`). It stores nothing, never sees a key, a
 * token or a plaintext frame, and keeps the sockets in memory for as long as they are open.
 */
export class RelayRoom {
  readonly #hub = makeRelayHub()

  async fetch(request: Request): Promise<WorkerResponse> {
    const route = Rendezvous.parsePath(request.url)
    if (route === undefined) return Response.json({ _tag: 'NotFound', message: 'open a WebSocket on /v1/rendezvous/<id>?role=client' }, { status: 404 })
    if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') return Response.json({ _tag: 'UpgradeRequired' }, { status: 426 })
    const pair = new WebSocketPair()
    const client = pair[0]
    const server = pair[1]
    server.accept()
    const peer: RelayPeer = {
      send: text => quietly(() => server.send(text)),
      close: (code, reason) => quietly(() => server.close(code, reason)),
    }
    const connection = await runtime.runPromise(
      route.role === 'host' ? Effect.map(this.#hub.connectHost(route.rendezvous, peer), Option.some) : this.#hub.connectClient(route.rendezvous, peer),
    )
    if (Option.isSome(connection)) {
      // One frame at a time per socket, in arrival order: the hub's host challenge is async (Ed25519 verify). The queue is
      // bounded: a frame over the hub's size cap, or too many frames or bytes waiting, closes the socket before it is queued.
      let queue = Promise.resolve()
      let queuedFrames = 0
      let queuedBytes = 0
      let dropped = false
      const drop = (reason: string) => {
        dropped = true
        quietly(() => server.close(RelayCloseCodes.policy, reason))
      }
      const enqueue = (size: number, effect: Effect.Effect<void, never, Signature.Signature | Digest.Digest>) => {
        queuedFrames += 1
        queuedBytes += size
        queue = queue
          .then(() => runtime.runPromise(effect))
          .finally(() => {
            queuedFrames -= 1
            queuedBytes -= size
          })
      }
      server.addEventListener('message', event => {
        if (dropped) return
        const text = typeof event.data === 'string' ? event.data : ''
        if (text.length > defaultRelayLimits.maxFrameBytes) return drop('frame too large')
        if (queuedFrames + 1 > maxQueuedFrames || queuedBytes + text.length > maxQueuedBytes) return drop('too many frames queued')
        enqueue(text.length, connection.value.receive(text))
      })
      // The close and error events always run the hub's cleanup, even for a socket dropped above.
      const cleanup = () => {
        queue = queue.then(() => runtime.runPromise(connection.value.closed))
      }
      server.addEventListener('close', cleanup)
      server.addEventListener('error', cleanup)
    }
    return new Response(null, { status: 101, webSocket: client })
  }
}
