import { assert, describe, it } from '@effect/vitest'
// The test reads the WebSocket wire itself — the handshake and the frames a page's socket writes — which the platform's
// `ws` server hides behind its own API, so it needs these three directly.
// oxlint-disable-next-line no-restricted-imports -- the handshake's accept key.
import { createHash } from 'node:crypto'
// oxlint-disable-next-line no-restricted-imports -- the socket that answers the handshake, frame by frame.
import { createServer, type Server } from 'node:http'
// oxlint-disable-next-line no-restricted-imports -- the port the server listened on.
import type { AddressInfo } from 'node:net'
import { Effect } from 'effect'
import { documentInProcess } from '../src/live/document.ts'
import { dial, type PageSocket } from '../src/live/sockets.ts'

/**
 * A page that goes away, as a load takes it: the frames it already handed to its socket must still reach the server, in
 * order, and only then does the connection close — while nothing it does after that reaches the server at all.
 *
 * The server here is real and small: it answers the WebSocket handshake, then records each frame it receives and the code
 * of the close. No protocol of ours on top of it, so a frame is a frame.
 */
const recordingServer = async () => {
  const received: Array<string> = []
  const closeCodes: Array<number> = []
  let announce: (code: number) => void = () => {}
  const closed = new Promise<number>(resolve => {
    announce = resolve
  })
  const server: Server = createServer()
  server.on('upgrade', (request, socket) => {
    const key = String(request.headers['sec-websocket-key'] ?? '')
    const accept = createHash('sha1').update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64')
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`)
    let buffer: Buffer<ArrayBufferLike> = Buffer.alloc(0)
    socket.on('data', chunk => {
      buffer = Buffer.concat([buffer, chunk])
      for (;;) {
        const frame = takeFrame(buffer)
        if (frame === undefined) return
        buffer = frame.rest
        // A close frame carries the code the page's socket sent: the server answers it and stops.
        if (frame.opcode === 0x8) {
          const code = frame.payload.length >= 2 ? frame.payload.readUInt16BE(0) : 1005
          closeCodes.push(code)
          announce(code)
          socket.write(Buffer.from([0x88, 0x00]))
          socket.end()

          return
        }
        if (frame.opcode === 0x1) received.push(frame.payload.toString('utf8'))
      }
    })
    socket.on('error', () => {})
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  // SAFETY: the server is listening, so its address is an `AddressInfo` and not a socket path.
  const { port } = server.address() as AddressInfo

  return {
    url: `ws://127.0.0.1:${port}`,
    received,
    closeCodes,
    closed,
    stop: () => new Promise<void>(resolve => server.close(() => resolve())),
  }
}

/** One frame of the wire, as the server sees it: opaque payload, no fragmentation support (a page sends whole frames). */
const takeFrame = (buffer: Buffer): { readonly opcode: number; readonly payload: Buffer; readonly rest: Buffer } | undefined => {
  if (buffer.length < 2) return undefined
  const opcode = buffer[0]! & 0x0f
  const masked = (buffer[1]! & 0x80) !== 0
  let length = buffer[1]! & 0x7f
  let at = 2
  if (length === 126) {
    if (buffer.length < at + 2) return undefined
    length = buffer.readUInt16BE(at)
    at += 2
  } else if (length === 127) {
    if (buffer.length < at + 8) return undefined
    length = Number(buffer.readBigUInt64BE(at))
    at += 8
  }
  if (masked) {
    if (buffer.length < at + 4 + length) return undefined
    const payload = Buffer.allocUnsafe(length)
    for (let index = 0; index < length; index += 1) payload[index] = buffer[at + 4 + index]! ^ buffer[at + (index % 4)]!

    return { opcode, payload, rest: buffer.subarray(at + 4 + length) }
  }
  if (buffer.length < at + length) return undefined

  return { opcode, payload: buffer.subarray(at, at + length), rest: buffer.subarray(at + length) }
}

const opened = (socket: PageSocket) =>
  new Promise<void>((resolve, reject) => {
    socket.addEventListener('open', () => resolve(), { once: true })
    socket.addEventListener('error', () => reject(new Error('the socket never opened')), { once: true })
  })

const pageSocket = (url: string) => dial({ url, protocols: [], routes: [], heard: () => {} })

describe('a page socket that is cut', () => {
  it.effect('delivers every frame it took, in order, then closes with 1000', () =>
    Effect.gen(function* () {
      // The page's own socket: happy-dom's, as the in-process live page opens it.
      yield* documentInProcess
      const server = yield* Effect.promise(() => recordingServer())
      yield* Effect.addFinalizer(() => Effect.promise(() => server.stop()))
      const socket = pageSocket(server.url)
      yield* Effect.promise(() => opened(socket))
      // Several frames, one of them megabytes: what a page writes just before it is taken away.
      const frames = ['the first frame', `x${'y'.repeat(3 * 1024 * 1024)}`, 'the last frame']
      for (const frame of frames) socket.send(frame)
      yield* Effect.promise(() => socket.cut())
      // Nothing the page does once it is gone reaches the server.
      socket.send('after the cut')
      const code = yield* Effect.promise(() => server.closed)

      assert.strictEqual(code, 1000, 'the connection closed with the code the cut sends')
      assert.deepStrictEqual(server.received, frames, 'every frame arrived, in the order the page wrote them')
    }),
  )

  it.effect('takes a cut after an ordinary close, and one while the socket is still connecting', () =>
    Effect.gen(function* () {
      yield* documentInProcess
      const server = yield* Effect.promise(() => recordingServer())
      yield* Effect.addFinalizer(() => Effect.promise(() => server.stop()))
      const closed = pageSocket(server.url)
      yield* Effect.promise(() => opened(closed))
      closed.close(1000, 'the page said goodbye')
      yield* Effect.promise(() => closed.cut())
      // A page that is taken away before its socket ever opened: the cut ends without an error too.
      const connecting = pageSocket(server.url)
      yield* Effect.promise(() => connecting.cut())
      yield* Effect.promise(() => server.closed)
      assert.isTrue(server.closeCodes.length >= 1, 'a close reached the server')
    }),
  )
})
