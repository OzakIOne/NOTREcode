import type { WebSocketRoute } from '@playwright/test'

/**
 * The page's connections, as Playwright hands them to a test: `page.on('websocket')` hears the frames of the real
 * connection, and `page.routeWebSocket` stands between the page and the server, to hold, drop, change or cut them.
 */

type Payload = string | Uint8Array<ArrayBuffer>
/** A frame as Playwright tells it; the connection itself when it closes. */
type Told = { readonly payload: Parameters<WebSocket['send']>[0] } | Heard
type Listener = (value: Told) => void

/** What the page's client holds: the part of a `WebSocket` its transport uses. */
export interface PageSocket extends Pick<EventTarget, 'addEventListener' | 'removeEventListener'> {
  readonly readyState: number
  readonly send: (data: Payload) => void
  readonly close: (code?: number, reason?: string) => void
  /**
   * Cuts the page from its connection as a browser's reload does: nothing it sends from now on reaches the server (its
   * teardown's `Cancel` among them). The frames it wrote before are in the socket already, in order, and leave as they
   * always do; the close goes out after them, which the socket itself orders.
   */
  readonly cut: () => Promise<void>
}

export interface SocketRoute {
  readonly matches: string | RegExp | ((url: URL) => boolean)
  readonly handle: (route: WebSocketRoute) => void
}

const matches = (route: SocketRoute, url: string) =>
  typeof route.matches === 'function' ? route.matches(new URL(url)) : route.matches instanceof RegExp ? route.matches.test(url) : route.matches === url

const message = (data: Payload) => Object.assign(new Event('message'), { data })
const closed = (code: number, reason: string) => Object.assign(new Event('close'), { code, reason, wasClean: code === 1000 })

/** The frames of one connection, told to a test that listens (`page.on('websocket')`). */
export class Heard {
  readonly #listeners = new Map<string, Array<Listener>>()
  readonly url: () => string
  constructor(url: string) {
    this.url = () => url
  }
  on(event: 'framesent' | 'framereceived' | 'close', listener: Listener): this {
    this.#listeners.set(event, [...(this.#listeners.get(event) ?? []), listener])
    return this
  }
  tell(event: 'framesent' | 'framereceived' | 'close', value: Told): void {
    for (const listener of this.#listeners.get(event) ?? []) listener(value)
  }
}

const dialed = (url: string, protocols: ReadonlyArray<string>, heard: (socket: Heard) => void): PageSocket => {
  const socket = new WebSocket(url, [...protocols])
  const frames = new Heard(url)
  heard(frames)
  socket.addEventListener('message', (event: MessageEvent) => frames.tell('framereceived', { payload: event.data }))
  socket.addEventListener('close', () => frames.tell('close', frames))
  /** Once the page is gone: what it still sends reaches nothing, as a browser's dead page sends nothing. */
  let gone: Promise<void> | undefined
  const forward = socket.send.bind(socket)
  const closeSocket = socket.close.bind(socket)

  return {
    get readyState() {
      return socket.readyState
    },
    addEventListener: socket.addEventListener.bind(socket),
    removeEventListener: socket.removeEventListener.bind(socket),
    send: data => {
      if (gone !== undefined) return
      frames.tell('framesent', { payload: data })
      forward(data)
    },
    // A page's own close is a close: it reaches the socket at once, as it always did.
    close: (code?: number, reason?: string) => {
      if (gone !== undefined) return
      gone = Promise.resolve()
      closeSocket(code, reason)
    },
    // A cut is a close without the frames a live page would still write: the page is gone first, so its teardown reaches
    // nothing, and the socket closes with what it already holds (`page-socket-cut.test.ts` shows every frame arriving, in
    // order, in front of the close).
    cut: () => {
      if (gone !== undefined) return gone
      closeSocket(1000, 'the page went away')

      return (gone = Promise.resolve())
    },
  }
}

/** A connection a test answers for: open at once unless the test joins it to the server, whose own opening it then has. */
class RoutedSocket implements PageSocket {
  // The document's own kind of target, which takes its events: this module can load before the process has a document.
  readonly #heard = new EventTarget()
  readonly addEventListener: PageSocket['addEventListener'] = (...listener) => this.#heard.addEventListener(...listener)
  readonly removeEventListener: PageSocket['removeEventListener'] = (...listener) => this.#heard.removeEventListener(...listener)
  #state = 0
  #server: PageSocket | undefined
  #fromPage: ((data: Payload) => void) | undefined
  #fromServer: ((data: Payload) => void) | undefined

  get readyState(): number {
    return this.#state
  }

  constructor(options: {
    readonly url: string
    readonly protocols: ReadonlyArray<string>
    readonly handle: SocketRoute['handle']
    readonly dial: () => PageSocket
  }) {
    const { url, protocols, handle, dial } = options
    const toServer = (data: Payload) => {
      const server = this.#server
      if (server === undefined) return
      if (server.readyState === 1) server.send(data)
      else server.addEventListener('open', () => server.send(data), { once: true })
    }
    const toPage = (data: Payload) => {
      if (this.#state === 1) this.#heard.dispatchEvent(message(data))
    }
    const route = {
      url: () => url,
      protocols: () => [...protocols],
      onMessage: (handler: (data: Payload) => void) => void (this.#fromPage = handler),
      send: toPage,
      close: async (end: { readonly code?: number; readonly reason?: string } = {}) => {
        this.#server?.close()
        this.#end(end.code ?? 1000, end.reason ?? '')
      },
      connectToServer: () => {
        const server = dial()
        this.#server = server
        this.#fromPage ??= toServer
        this.#fromServer ??= toPage
        server.addEventListener('open', () => this.#opened())
        // SAFETY: the page's socket is a WebSocket, which dispatches a MessageEvent for 'message' and a CloseEvent for
        // 'close'; the page socket type only carries the plain EventTarget signature.
        server.addEventListener('message', (event: Event) => this.#fromServer?.((event as MessageEvent).data))
        // SAFETY: as above: the 'close' listener of a WebSocket always receives a CloseEvent.
        server.addEventListener('close', (event: Event) => this.#end((event as CloseEvent).code, (event as CloseEvent).reason))
        return {
          url: () => url,
          send: toServer,
          onMessage: (handler: (data: Payload) => void) => void (this.#fromServer = handler),
          close: async (end: { readonly code?: number; readonly reason?: string } = {}) => server.close(end.code, end.reason),
        }
      },
    }
    // The page listens to its socket once it holds it: the test's answer comes a turn later, as a network's does.
    setTimeout(() => {
      // SAFETY: `route` has the members the browser tests use, each with Playwright's own signature; a test asking for another one fails on it.
      handle(route as unknown as WebSocketRoute)
      if (this.#server === undefined) this.#opened()
    }, 0)
  }

  #opened(): void {
    if (this.#state !== 0) return
    this.#state = 1
    this.#heard.dispatchEvent(new Event('open'))
  }
  #end(code: number, reason: string): void {
    if (this.#state === 3) return
    this.#state = 3
    this.#heard.dispatchEvent(closed(code, reason))
  }
  #cut = false
  send(data: Payload): void {
    if (this.#cut) return
    this.#fromPage?.(data)
  }
  close(code?: number, reason?: string): void {
    if (this.#state === 3) return
    this.#server?.close(code, reason)
    this.#end(code ?? 1005, reason ?? '')
  }
  async cut(): Promise<void> {
    this.#cut = true
    await Promise.resolve()
    this.close(1000, 'the page went away')
  }
}

/** Opens the page's connection to `url`, through the test's route when it has one for it. The last route given wins. */
export const dial = (options: {
  readonly url: string
  readonly protocols: ReadonlyArray<string>
  readonly routes: ReadonlyArray<SocketRoute>
  readonly heard: (socket: Heard) => void
}): PageSocket => {
  const { url, protocols, routes, heard } = options
  const real = (): PageSocket => dialed(url, protocols, heard)
  const route = routes.findLast(at => matches(at, url))

  return route === undefined ? real() : new RoutedSocket({ url, protocols, handle: route.handle, dial: real })
}
