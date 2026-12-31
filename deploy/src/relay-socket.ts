import type { Response as WorkerResponse, WebSocket as WorkerSocket } from '@cloudflare/workers-types'
import { Rendezvous } from '@notrecode/relay/hub'
import { Layer } from 'effect'
import { Socket } from 'effect/socket'

/** What the socket reads of the room's upgrade answer: its status and the socket workerd hands back with it. */
export interface RelayBinding {
  getByName(name: string): { fetch(request: Request): Promise<Pick<WorkerResponse, 'status'> & { readonly webSocket?: WorkerSocket | null }> }
}

/** Effect constructs the socket synchronously. The binding delivers the socket later, in the upgrade response. */
const dial = (binding: RelayBinding, url: string): Socket.WebSocketLike => {
  const route = Rendezvous.parsePath(url)
  if (route === undefined) throw new Error('Use the relay rendezvous URL from the pairing offer.')
  const events = new EventTarget()
  let socket: WorkerSocket | undefined
  let closed = false

  const close = (code = 1000, reason = '') => {
    if (closed) return
    closed = true
    if (socket !== undefined && socket.readyState < 2) socket.close(code, reason)
    events.dispatchEvent(Object.assign(new Event('close'), { code, reason }))
  }
  const fail = () => {
    if (closed) return
    events.dispatchEvent(new Event('error'))
    close()
  }

  const upgrade = async () => {
    const { rendezvous, role } = route
    const request = new Request(`https://relay.internal/v1/rendezvous/${rendezvous}?role=${role}`, { headers: { Upgrade: 'websocket' } })
    const response = await binding.getByName(rendezvous).fetch(request)
    const peer = response.webSocket
    if (response.status !== 101 || !peer) return fail()
    // The Effect scope can end while fetch is in flight. Accept and release that late socket without reopening it.
    if (closed) {
      peer.accept()
      peer.close(1000)
      return
    }
    socket = peer
    peer.addEventListener('message', event => {
      if (!closed) events.dispatchEvent(Object.assign(new Event('message'), { data: event.data }))
    })
    peer.addEventListener('error', fail)
    peer.addEventListener('close', event => close(event.code, event.reason))
    peer.accept()
    if (!closed) events.dispatchEvent(new Event('open'))
  }
  void upgrade().catch(fail)

  return {
    get readyState() {
      return closed ? 3 : (socket?.readyState ?? 0)
    },
    addEventListener: (type, listener, options) => events.addEventListener(type, listener, options),
    removeEventListener: (type, listener) => events.removeEventListener(type, listener),
    send: data => {
      if (closed || socket?.readyState !== 1) throw new Error('Reconnect to the relay room before sending a frame.')
      socket.send(data)
    },
    close,
  }
}

/** Host and device use the same binding. Only the parsed room and role cross it, never an outbound network URL. */
export const relaySocketLayer = (binding: RelayBinding) => Layer.succeed(Socket.WebSocketConstructor, url => dial(binding, url))
