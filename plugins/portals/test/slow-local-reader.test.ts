import { assert, describe, it } from '@effect/vitest'
import { Deferred, Effect, Fiber, Queue, Stream } from 'effect'
import { clientMux, serveMux, type PortalAnswer, type PortalRequest } from '../src/mux.ts'
import { recordKind, type PortalWsFrame } from '../src/wire.ts'
import { numbered, numberOf, sentBeforeStall } from './slow-reader.ts'

// The same 8 MiB burst as the slow viewer case, in the opposite direction. Count what the
// owner takes off the wire, not what the viewer managed to put in a transport buffer.
const size = 8 * 1024
const indices = Array.from({ length: 1_024 }, (_, index) => index)

const pair = Effect.gen(function* () {
  const toOwner = yield* Queue.bounded<Uint8Array>(1)
  const toViewer = yield* Queue.unbounded<Uint8Array>()
  const accepted = yield* Queue.unbounded<number>()
  const resume = yield* Deferred.make<void>()
  const closed = yield* Deferred.make<void>()
  const received: number[] = []
  const consume = (bytes: Uint8Array) =>
    Effect.sync(() => {
      assert.strictEqual(bytes.length, size)
      received.push(numberOf(bytes))
    })
  const send = (frame: PortalWsFrame) =>
    Effect.gen(function* () {
      yield* Deferred.await(resume)
      if (frame._tag === 'Binary') yield* consume(frame.bytes)
      else if (frame._tag === 'Close') yield* Deferred.succeed(closed, undefined)
      else assert.fail('unexpected text frame')
    })
  const open = (request: PortalRequest): Effect.Effect<PortalAnswer> =>
    Effect.gen(function* () {
      if (request.upgrade) return { _tag: 'Ws' as const, headers: {}, send, receive: Effect.never }
      yield* Deferred.await(resume)
      yield* Stream.runForEach(request.body, consume).pipe(Effect.orDie)

      return { _tag: 'Http' as const, status: 204, headers: {}, body: Stream.empty }
    })
  const receive = Queue.take(toOwner).pipe(
    Effect.tap(record =>
      record[0] === recordKind.body || record[0] === recordKind.wsBinary ? Queue.offer(accepted, record.length) : Effect.void,
    ),
  )
  yield* serveMux({ open, duplex: { receive, send: record => Effect.asVoid(Queue.offer(toViewer, record)) } }).pipe(Effect.forkScoped)
  const client = yield* clientMux({
    duplex: { receive: Queue.take(toViewer), send: record => Effect.asVoid(Queue.offer(toOwner, record)) },
  })
  const release = Effect.gen(function* () {
    // Start measuring only once the upload is flowing. The local app has not consumed a byte yet.
    yield* Queue.take(accepted)
    const held = 1 + (yield* sentBeforeStall(accepted, indices.length - 1))
    assert.deepStrictEqual(received, [])
    yield* Deferred.succeed(resume, undefined)

    return held
  })

  return { client, release, received, closed }
})

describe('a portal whose local app stops reading', () => {
  it.live('holds back the viewer’s HTTP upload and resumes in order', () =>
    Effect.gen(function* () {
      const { client, release, received } = yield* pair
      const body = Stream.fromIterable(indices).pipe(Stream.map(index => numbered(index, size)))
      const upload = yield* client.request({ method: 'POST', path: '/upload', body }).pipe(Effect.forkScoped)
      const held = yield* release
      const response = yield* Fiber.join(upload)
      yield* Stream.runDrain(response.body)
      assert.strictEqual(response.head.status, 204)
      assert.deepStrictEqual(received, indices)
      assert.isBelow(held, indices.length, 'the owner accepted the entire upload before the app read it')
    }).pipe(Effect.scoped),
  )

  it.live('holds back the viewer’s WebSocket frames and delivers them before close', () =>
    Effect.gen(function* () {
      const { client, release, received, closed } = yield* pair
      const socket = yield* client.upgrade({ path: '/ws' })
      if (socket._tag !== 'Upgraded') return yield* Effect.die('the scratch socket refused the upgrade')
      const writer = yield* Effect.gen(function* () {
        for (const index of indices) yield* socket.send({ _tag: 'Binary', bytes: numbered(index, size) })
        yield* socket.send({ _tag: 'Close', code: 1000, reason: 'finished' })
      }).pipe(Effect.forkScoped)
      const held = yield* release
      yield* Fiber.join(writer)
      yield* Deferred.await(closed)
      assert.deepStrictEqual(received, indices)
      assert.isBelow(held, indices.length, 'the owner accepted every frame before the app read one')
    }).pipe(Effect.scoped),
  )
})
