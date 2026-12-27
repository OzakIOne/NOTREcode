import { assert, describe, it } from '@effect/vitest'
import { Deferred, Effect, Fiber, Layer, Option, Schedule } from 'effect'
import { Socket } from 'effect/socket'
import { TestClock } from 'effect/testing'
import { WebServerFailure } from '../src/contracts.ts'
import { makeServerLinks } from '../src/server-links.ts'

/**
 * A paired machine that goes silent without closing its socket (a suspended laptop, a Tailscale path that drops packets,
 * a frozen `notre serve`): QA 2026-12-11 blackholed build-box for 31 s and this server's link kept reading `online`, so an
 * open fleet thread kept "Working" with no offline line. The link must notice the silence on its own.
 */

type Listener = (event: Socket.WebSocketEvent) => void

const welcome = JSON.stringify({
  _tag: 'Welcome',
  participant: { id: 'owner', kind: 'human' },
  generation: { id: 1, identity: 'g1', plugins: [], changes: { added: [], removed: [], changed: [] }, diagnostics: [] },
  protocol: 2,
})

/** Welcomes each dial and answers pings until it goes silent. */
const silentAfterWelcome = (silent: () => boolean) => answering(() => 'welcome', silent)

type Answer = 'welcome' | 'refused' | 'closed'

/** An in-memory paired server: `answer` is asked once per dial, and a silent one stops answering after it. */
const answering = (answer: () => Answer, silent: () => boolean = () => false) =>
  Layer.succeed(Socket.WebSocketConstructor)(() => {
    const listeners = new Map<string, Set<Listener>>()
    const emit = (type: string, event: Socket.WebSocketEvent) => queueMicrotask(() => listeners.get(type)?.forEach(listener => listener(event)))
    const socket: Socket.WebSocketLike & { readyState: number } = {
      readyState: 1,
      addEventListener: (type, listener) => void listeners.set(type, new Set([...(listeners.get(type) ?? []), listener])),
      removeEventListener: (type, listener) => void listeners.get(type)?.delete(listener),
      close: () => {
        socket.readyState = 3
        emit('close', { code: 1000 })
      },
      send: data => {
        if (typeof data !== 'string' || silent()) return
        if (data.includes('"Hello"')) {
          const said = answer()
          if (said === 'closed') socket.close()
          else emit('message', { data: said === 'welcome' ? welcome : JSON.stringify({ _tag: 'Rejected', reason: 'unknown token' }) })
        }
        const ping = /"_tag":"Ping","id":"([^"]+)"/u.exec(data)
        if (ping !== null) emit('message', { data: JSON.stringify({ _tag: 'Pong', id: ping[1] }) })
      },
    }
    return socket
  })

const buildBox = { name: 'build-box', url: 'http://build-box.test:7340', token: 'secret:SERVER_BuildBox' }

/** A stored token that counts how often it is read; the secret stores answer once `ready` is done. */
const countedToken = (ready: Effect.Effect<void> = Effect.void) => {
  let reads = 0
  return {
    reads: () => reads,
    read: () =>
      Effect.suspend(() => {
        reads += 1
        return Effect.as(ready, 't')
      }),
  }
}

describe('server links', () => {
  it.live('a paired server that goes silent without closing its socket stops reading online', () =>
    Effect.gen(function* () {
      let silent = false
      const links = yield* makeServerLinks({
        servers: [buildBox],
        tokenOf: () => Effect.succeed('t'),
        webSocket: silentAfterWelcome(() => silent),
        heartbeat: { interval: '30 millis', timeout: '30 millis' },
      })
      yield* links.client(buildBox)
      assert.strictEqual((yield* links.status(buildBox)).status, 'online')
      silent = true
      const status = yield* links.status(buildBox).pipe(
        Effect.map(link => link.status),
        Effect.repeat({ schedule: Schedule.spaced('20 millis'), until: status => status !== 'online' }),
        Effect.timeoutOption('2 seconds'),
      )
      assert.deepStrictEqual(status._tag === 'Some' ? status.value : 'still online after 2 s', 'connecting')
    }).pipe(Effect.scoped),
  )

  it.live('a token that cannot be read is read once per retry window and keeps its re-pair hint', () =>
    Effect.gen(function* () {
      let reads = 0
      const links = yield* makeServerLinks({
        servers: [buildBox],
        tokenOf: () =>
          Effect.suspend(() => {
            reads += 1
            return Effect.fail(new WebServerFailure({ message: 'the token build-box was paired with cannot be read', hint: 'Pair it again.' }))
          }),
        webSocket: silentAfterWelcome(() => false),
      })
      const failures = yield* Effect.forEach([1, 2, 3], () => Effect.flip(links.client(buildBox)))
      assert.strictEqual(reads, 1)
      assert.deepStrictEqual(
        failures.map(failure => failure.hint),
        ['Pair it again.', 'Pair it again.', 'Pair it again.'],
      )
    }).pipe(Effect.scoped),
  )

  // 2026-12-18: a paired server whose token was gone had the page redial it every 10 s, each read running the keychain and
  // bw CLIs for 1-25 s on a loaded machine.
  it.effect('a token that cannot be read is left alone past the offline window', () =>
    Effect.gen(function* () {
      let reads = 0
      const links = yield* makeServerLinks({
        servers: [buildBox],
        tokenOf: () =>
          Effect.suspend(() => {
            reads += 1
            return Effect.fail(new WebServerFailure({ message: 'the token build-box was paired with cannot be read', hint: 'Pair it again.' }))
          }),
        webSocket: silentAfterWelcome(() => false),
      })
      yield* Effect.flip(links.client(buildBox))
      yield* TestClock.adjust('1 minute')
      yield* Effect.flip(links.client(buildBox))
      assert.strictEqual(reads, 1)
      yield* TestClock.adjust('5 minutes')
      yield* Effect.flip(links.client(buildBox))
      assert.strictEqual(reads, 2)
    }).pipe(Effect.scoped),
  )

  // 2026-12-27: a paired machine that did not take its dials had its token read from the secret stores every 10 s for half a
  // day, 0.8 s and several programs each time.
  it.effect('a server that does not answer is dialed again with the token already read', () =>
    Effect.gen(function* () {
      const tokens = countedToken()
      const links = yield* makeServerLinks({ servers: [buildBox], tokenOf: tokens.read, webSocket: answering(() => 'closed') })
      yield* Effect.forEach([1, 2, 3], () => Effect.andThen(Effect.flip(links.client(buildBox)), TestClock.adjust('1 minute')))
      assert.strictEqual(tokens.reads(), 1)
    }).pipe(Effect.scoped),
  )

  it.effect('a refused token says so, is dialed with again, and is read again after its own window', () =>
    Effect.gen(function* () {
      const tokens = countedToken()
      let answer: Answer = 'refused'
      let dials = 0
      const links = yield* makeServerLinks({
        servers: [buildBox],
        tokenOf: tokens.read,
        webSocket: answering(() => {
          dials += 1
          return answer
        }),
      })
      const failure = yield* Effect.flip(links.client(buildBox))
      assert.include(failure.message, 'refused the token')
      assert.include(failure.hint, 'Pair it again')
      assert.strictEqual((yield* Effect.flip(links.client(buildBox))).message, failure.message)
      yield* TestClock.adjust('1 minute')
      yield* Effect.flip(links.client(buildBox))
      assert.deepStrictEqual({ dials, reads: tokens.reads() }, { dials: 2, reads: 1 })
      yield* TestClock.adjust('4 minutes')
      yield* Effect.flip(links.client(buildBox))
      assert.deepStrictEqual({ dials, reads: tokens.reads() }, { dials: 3, reads: 2 })
      // A refusal that passes (a server still starting) needs no new token.
      answer = 'welcome'
      yield* TestClock.adjust('10 seconds')
      yield* links.client(buildBox)
      assert.deepStrictEqual({ dials, reads: tokens.reads() }, { dials: 4, reads: 2 })
    }).pipe(Effect.scoped),
  )

  it.effect('a token stored again is read at the next call, without a wait', () =>
    Effect.gen(function* () {
      const tokens = countedToken()
      let answer: Answer = 'refused'
      const links = yield* makeServerLinks({ servers: [buildBox], tokenOf: tokens.read, webSocket: answering(() => answer) })
      yield* Effect.flip(links.client(buildBox))
      answer = 'welcome'
      yield* links.tokenStored('SERVER_Other')
      yield* Effect.flip(links.client(buildBox))
      assert.strictEqual(tokens.reads(), 1)
      yield* links.tokenStored('SERVER_BuildBox')
      yield* links.client(buildBox)
      assert.strictEqual(tokens.reads(), 2)
    }).pipe(Effect.scoped),
  )

  it.effect('a token read that outlasts its caller is finished and kept', () =>
    Effect.gen(function* () {
      const stores = yield* Deferred.make<void>()
      const tokens = countedToken(Deferred.await(stores))
      const links = yield* makeServerLinks({ servers: [buildBox], tokenOf: tokens.read, webSocket: answering(() => 'welcome') })
      const listed = yield* Effect.forkChild(links.client(buildBox).pipe(Effect.timeoutOption('1500 millis')))
      yield* TestClock.adjust('1500 millis')
      assert.isTrue(Option.isNone(yield* Fiber.join(listed)))
      yield* Deferred.succeed(stores, undefined)
      yield* links.client(buildBox)
      assert.strictEqual(tokens.reads(), 1)
    }).pipe(Effect.scoped),
  )
})
