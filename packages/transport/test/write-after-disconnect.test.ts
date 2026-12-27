import * as NodeSocket from '@effect/platform-node/NodeSocket'
import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { CallerSession, type CallerSessionShape } from '@notrecode/kernel/invocation'
import { makeKernel } from '@notrecode/kernel/kernel'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { Deferred, Effect, Exit, Fiber, Queue, Ref, Schema, Scope, Stream } from 'effect'
import { Socket } from 'effect/socket'
import { connect } from '../src/client.ts'
import { makeConnectionRegistry, type SessionRecord } from '../src/connections.ts'
import { Unauthenticated } from '../src/errors.ts'
import { decodeServerFrame, encodeClientFrame } from '../src/protocol.ts'
import { type Authenticated, layerStaticTokens, serve } from '../src/index.ts'

/**
 * A press whose page goes away: the frame reached the server whole, and the socket closed before the work ended. A
 * mutation that arrived runs to its end, because a person's write must not vanish with the tab that made it; a read or a
 * stream ends with its connection. Every case waits on the server's own end of the connection (`ConnectionRegistry`),
 * never on the client's close returning: a write can finish before the server has read the close at all.
 *
 * What a write keeps is its own session, not the connection's: the session it was handed stays current while that call
 * runs, and refuses once it ended and its caller left. Every other call keeps the connection's session, strict as before.
 */
const leavingWrite = defineOperation({ id: 'test.leaving.write', kind: 'mutation', input: Schema.Struct({}), output: Schema.String })

const leavingJoined = defineOperation({ id: 'test.leaving.joined', kind: 'mutation', input: Schema.Struct({}), output: Schema.String })

const leavingHang = defineOperation({ id: 'test.leaving.hang', kind: 'mutation', input: Schema.Struct({}), output: Schema.String })

const leavingCheck = defineOperation({ id: 'test.leaving.check', kind: 'mutation', input: Schema.Struct({}), output: Schema.String })

const leavingRead = defineOperation({ id: 'test.leaving.read', kind: 'stream', input: Schema.Struct({}), output: Schema.Number })

const leavingTail = defineOperation({ id: 'test.leaving.tail', kind: 'mutation', input: Schema.Struct({}), output: Schema.String })

const alice: Authenticated = { participant: { id: 'alice', kind: 'human' }, scope: { project: 'p1' } }

/** What one case reads: the write started, the gate that holds it, and the row it reaches at its end. */
const harness = (options: { readonly maxInFlight?: number } = {}) =>
  Effect.gen(function* () {
    const registry = yield* makeConnectionRegistry()
    const closed = yield* Queue.unbounded<SessionRecord>()
    registry.subscribeClosed(record => Queue.offerUnsafe(closed, record))
    const gate = yield* Deferred.make<void>()
    const started = yield* Deferred.make<void>()
    const startedAgain = yield* Deferred.make<void>()
    const joinedStarted = yield* Deferred.make<void>()
    const ended = yield* Deferred.make<void>()
    const endedAgain = yield* Deferred.make<void>()
    const rows = yield* Ref.make<ReadonlyArray<string>>([])
    const readEnded = yield* Deferred.make<void>()
    const readCompleted = yield* Ref.make(false)
    const hangStarted = yield* Deferred.make<void>()
    const hangInterrupted = yield* Deferred.make<void>()
    const kept = yield* Deferred.make<CallerSessionShape>()
    const checkedWhileRunning = yield* Deferred.make<Exit.Exit<unknown, unknown>>()
    const recheckGate = yield* Deferred.make<void>()
    // A second gate, for the writes a case keeps apart from the first pair: their end is not the first pair's end.
    const gate2 = yield* Deferred.make<void>()
    const tailStarted = yield* Ref.make(0)
    const tailBoth = yield* Deferred.make<void>()
    const tailSession = yield* Deferred.make<CallerSessionShape>()
    const readSession = yield* Deferred.make<CallerSessionShape>()
    /** Armed by a case: from then on this credential's recheck holds, so a case can end the page under a check. */
    const hold = yield* Deferred.make<void>()
    const recheckEntered = yield* Deferred.make<void>()
    const tailDone = yield* Ref.make(0)
    const tailBothDone = yield* Deferred.make<void>()
    const tailInterrupted = yield* Deferred.make<void>()
    const plugin = definePlugin({
      id: 'leaving-caller',
      version: '1.0.0',
      operations: [leavingWrite, leavingJoined, leavingHang, leavingCheck, leavingRead, leavingTail],
      setup: Effect.succeed([
        contribute(leavingWrite).impl({
          name: 'held',
          run: () =>
            Effect.gen(function* () {
              const counted = yield* Ref.updateAndGet(rows, current => [...current, 'asked'])
              if (counted.length > 1) yield* Deferred.succeed(startedAgain, undefined)
              else yield* Deferred.succeed(started, undefined)
              yield* Deferred.await(gate)
              yield* Ref.update(rows, current => [...current, 'write'])
              yield* Deferred.succeed(ended, undefined)
              if (counted.length > 1) yield* Deferred.succeed(endedAgain, undefined)

              return 'written'
            }),
        }),
        contribute(leavingJoined).impl({
          name: 'held',
          run: () =>
            Effect.gen(function* () {
              yield* Deferred.succeed(joinedStarted, undefined)
              yield* Deferred.await(gate)
              yield* Ref.update(rows, current => [...current, 'joined'])
              yield* Deferred.succeed(ended, undefined)

              return 'written'
            }),
        }),
        contribute(leavingHang).impl({
          name: 'never',
          run: () =>
            Deferred.succeed(hangStarted, undefined).pipe(
              Effect.andThen(Effect.never),
              Effect.onInterrupt(() => Deferred.succeed(hangInterrupted, undefined)),
            ),
        }),
        // A write that keeps the session it was handed, and asks it a query once its caller has surely left.
        contribute(leavingCheck).impl({
          name: 'keeps',
          run: () =>
            Effect.gen(function* () {
              const session = yield* CallerSession
              if (session === undefined) return 'no session'
              yield* Deferred.succeed(kept, session)
              yield* Deferred.await(gate)
              yield* Deferred.succeed(checkedWhileRunning, yield* Effect.exit(session.check(leavingRead.id)))
              yield* Deferred.succeed(ended, undefined)

              return 'checked'
            }),
        }),
        contribute(leavingRead).impl({
          name: 'endless',
          // A query carries the connection's own session: what a plugin would keep and ask later. The service is provided on
          // the stream, so it is read on the stream, not where the stream is built.
          run: () =>
            Stream.make(1).pipe(
              Stream.tap(() =>
                Effect.gen(function* () {
                  const session = yield* CallerSession
                  if (session !== undefined) yield* Deferred.succeed(readSession, session)
                }),
              ),
              Stream.concat(Stream.never),
              Stream.ensuring(Deferred.succeed(readEnded, undefined)),
              Stream.onEnd(Ref.set(readCompleted, true)),
            ),
        }),
        // A second write of one page, held on a gate of its own, so a case can watch what the page's session answers while
        // this call still runs.
        contribute(leavingTail).impl({
          name: 'tail',
          run: () =>
            Effect.gen(function* () {
              const session = yield* CallerSession
              if (session !== undefined) yield* Deferred.succeed(tailSession, session)
              const counted = yield* Ref.updateAndGet(tailStarted, count => count + 1)
              if (counted === 2) yield* Deferred.succeed(tailBoth, undefined)
              yield* Deferred.await(gate2).pipe(Effect.onInterrupt(() => Deferred.succeed(tailInterrupted, undefined)))
              yield* Ref.update(rows, current => [...current, 'write'])
              const done = yield* Ref.updateAndGet(tailDone, count => count + 1)
              if (done === 2) yield* Deferred.succeed(tailBothDone, undefined)

              return 'written'
            }),
        }),
      ]),
    })
    const kernel = yield* makeKernel([plugin])
    const heldRecheck = Effect.gen(function* () {
      if (!(yield* Deferred.isDone(hold))) return
      yield* Deferred.succeed(recheckEntered, undefined)
      yield* Deferred.await(recheckGate)
    })
    const tokens = new Map([
      ['alice-token', alice],
      // A credential that holds only once the test lets it: `exposed` waits there, inside the admission window.
      ['held-token', { ...alice, recheck: heldRecheck }],
      // A credential revoked after Hello: every call on its connection is refused from the next one on.
      ['revoked-token', { ...alice, recheck: Effect.fail(new Unauthenticated({ reason: 'this token was revoked' })) }],
    ])
    // The server lives in a scope of its own, so a case can end it while it still holds a write nobody waits for.
    const serverScope = yield* Scope.make()
    const server = yield* serve({
      expose: ['@default', leavingWrite.id, leavingJoined.id, leavingHang.id, leavingCheck.id, leavingRead.id, leavingTail.id],
      port: 0,
      connections: registry,
      ...(options.maxInFlight === undefined ? {} : { maxInFlight: options.maxInFlight }),
    }).pipe(Effect.provideService(Kernel, kernel), Effect.provide(layerStaticTokens(tokens)), Scope.provide(serverScope))
    yield* Effect.addFinalizer(() => Scope.close(serverScope, Exit.void).pipe(Effect.ignore, Effect.timeoutOption('5 seconds'), Effect.asVoid))
    const make = yield* Effect.service(Socket.WebSocketConstructor)

    /** One connection of its own, as a page's tab opens one: its socket, what the server says, and the server's close. */
    const open = (token = 'alice-token') =>
      Effect.gen(function* () {
        const socket = make(server.wsUrl)
        const heard = yield* Queue.unbounded<string>()
        socket.addEventListener('message', event => Queue.offerUnsafe(heard, String(event.data)))
        yield* Effect.callback<void>(resume => socket.addEventListener('open', () => resume(Effect.void), { once: true }))
        socket.send(encodeClientFrame({ _tag: 'Hello', token, protocol: { min: 5, max: 5 } }))
        const welcome = yield* Queue.take(heard).pipe(Effect.timeout('5 seconds'))
        assert.strictEqual((yield* decodeServerFrame(welcome))._tag, 'Welcome')

        return {
          send: socket.send.bind(socket),
          close: Effect.sync(() => socket.close(1000)),
          /** Frames a page's tab writes and leaves in one turn: what the server may read either way. */
          sendThenClose: (frames: ReadonlyArray<string>) =>
            Effect.sync(() => {
              for (const frame of frames) socket.send(frame)
              socket.close(1000)
            }),
        }
      })

    return {
      registry,
      server,
      serverScope,
      open,
      gate,
      started,
      startedAgain,
      joinedStarted,
      ended,
      endedAgain,
      rows,
      readEnded,
      readCompleted,
      hangStarted,
      hangInterrupted,
      kept,
      checkedWhileRunning,
      recheckGate,
      gate2,
      tailBoth,
      tailBothDone,
      tailInterrupted,
      tailSession,
      readSession,
      hold,
      recheckEntered,
      closed,
    }
  })

/** The server's own end of one connection: the read loop is over and its scope has closed. */
const serverEnded = (closed: Queue.Queue<SessionRecord>) =>
  Queue.take(closed).pipe(
    Effect.timeoutOrElse({ duration: '5 seconds', orElse: () => Effect.die(new Error('the server never ended the connection')) }),
    Effect.tap(record => Effect.sync(() => assert.isNotNull(record.closedAt, `the registry closed ${record.id} after the close`))),
    Effect.asVoid,
  )

/** The deferred the case waits for, or a failure naming the step that never came. */
const arrived = (deferred: Deferred.Deferred<void>, step: string) =>
  Deferred.await(deferred).pipe(Effect.timeoutOrElse({ duration: '5 seconds', orElse: () => Effect.die(new Error(`the server never reached ${step}`)) }))

/**
 * The refusal of `check` once the server has taken a call that ended out of what it still runs: a bounded run of turns,
 * never a sleep. A session that is still allowed after a thousand of them is a session nobody refuses.
 */
const refusedSoon = (session: CallerSessionShape, operation: string) =>
  Effect.gen(function* () {
    for (let turn = 0; turn < 1000; turn += 1) {
      if (Exit.isFailure(yield* Effect.exit(session.check(operation)))) return
      yield* Effect.yieldNow
    }
    return yield* Effect.die(new Error(`${operation} was still allowed after a thousand turns`))
  })

/** Whether `deferred` stays unset for a moment: a call that must never run. */
const stayedUnset = (deferred: Deferred.Deferred<void>) =>
  Deferred.await(deferred).pipe(
    Effect.timeout('300 millis'),
    Effect.as(false),
    Effect.orElseSucceed(() => true),
  )

describe('a write whose caller left', () => {
  it.layer(NodeSocket.layerWebSocketConstructor, { excludeTestServices: true })(it => {
    it.effect('runs a mutation to its end after the caller left, once the server has ended the connection', () =>
      Effect.gen(function* () {
        const { open, closed, gate, started, ended, rows } = yield* harness()
        const connection = yield* open()
        connection.send(encodeClientFrame({ _tag: 'Invoke', id: 'w1', operation: leavingWrite.id, input: {} }))
        yield* arrived(started, 'the write')
        yield* connection.close
        yield* serverEnded(closed)
        yield* Deferred.succeed(gate, undefined)
        yield* arrived(ended, 'the end of the write')
        assert.deepStrictEqual(
          (yield* Ref.get(rows)).filter(row => row === 'write'),
          ['write'],
          'the write reached its end',
        )
      }),
    )

    it.effect('runs a mutation the client joined and left in one breath', () =>
      Effect.gen(function* () {
        const { open, closed, gate, joinedStarted, ended } = yield* harness()
        const connection = yield* open()
        const call = { _tag: 'Invoke', id: 'j1', operation: leavingJoined.id, input: {} }
        yield* connection.sendThenClose([encodeClientFrame({ _tag: 'Joined', id: 'batch1', calls: [call] })])
        yield* serverEnded(closed)
        yield* Deferred.succeed(gate, undefined)
        yield* arrived(joinedStarted, 'the joined write')
        yield* arrived(ended, 'the end of the joined write')
      }),
    )

    it.effect('runs a mutation whose frame and close arrive in the same tick', () =>
      Effect.gen(function* () {
        const { open, closed, gate, ended } = yield* harness()
        const connection = yield* open()
        yield* connection.sendThenClose([encodeClientFrame({ _tag: 'Invoke', id: 'w2', operation: leavingWrite.id, input: {} })])
        yield* serverEnded(closed)
        yield* Deferred.succeed(gate, undefined)
        yield* arrived(ended, 'the end of the write')
      }),
    )

    it.effect('ends a read with the connection, as before', () =>
      Effect.gen(function* () {
        const { open, closed, readEnded, readCompleted } = yield* harness()
        const connection = yield* open()
        connection.send(encodeClientFrame({ _tag: 'Stream', id: 's1', operation: leavingRead.id, input: {} }))
        yield* connection.close
        yield* serverEnded(closed)
        yield* arrived(readEnded, 'the end of the read')
        assert.isFalse(yield* Ref.get(readCompleted), 'the read was interrupted, not completed')
      }),
    )

    it.effect('refuses a write still queued when the server owner ended the session', () =>
      Effect.gen(function* () {
        const { open, closed, joinedStarted, registry } = yield* harness()
        const connection = yield* open()
        connection.send(encodeClientFrame({ _tag: 'Joined', id: 'batch2', calls: [{ _tag: 'Invoke', id: 'j2', operation: leavingJoined.id, input: {} }] }))
        const session = registry.snapshot()[0]
        assert.isDefined(session, 'the connection is open')
        assert.isTrue(registry.disconnect(session.id), 'the owner ends that session')
        yield* serverEnded(closed)
        assert.isTrue(yield* stayedUnset(joinedStarted), 'a write the owner ended never runs')
      }),
    )

    it.effect('refuses a write still queued when the credential was revoked and the caller left', () =>
      Effect.gen(function* () {
        const { open, closed, joinedStarted } = yield* harness()
        const connection = yield* open('revoked-token')
        yield* connection.sendThenClose([
          encodeClientFrame({ _tag: 'Joined', id: 'batch3', calls: [{ _tag: 'Invoke', id: 'j3', operation: leavingJoined.id, input: {} }] }),
        ])
        yield* serverEnded(closed)
        assert.isTrue(yield* stayedUnset(joinedStarted), 'a revoked credential runs no write, even one already received')
      }),
    )

    it.effect('refuses a write the owner ended while it waited on the credential', () =>
      Effect.gen(function* () {
        const { open, closed, started, registry, recheckGate, hold, recheckEntered } = yield* harness()
        const connection = yield* open('held-token')
        yield* Deferred.succeed(hold, undefined)
        connection.send(encodeClientFrame({ _tag: 'Invoke', id: 'w3', operation: leavingWrite.id, input: {} }))
        yield* arrived(recheckEntered, 'the credential check of the write')
        // The call waits in `exposed`, on its credential: the owner ends the session inside that window.
        const session = registry.snapshot()[0]
        assert.isDefined(session, 'the connection is open while the call waits')
        assert.isTrue(registry.disconnect(session.id), 'the owner ends it there')
        yield* serverEnded(closed)
        yield* Deferred.succeed(recheckGate, undefined)
        assert.isTrue(yield* stayedUnset(started), 'a write the owner ended before it ran never runs')
      }),
    )

    it.effect('counts every write it keeps, and takes no more than the server allows', () =>
      Effect.gen(function* () {
        const {
          open,
          closed,
          gate,
          started,
          startedAgain,
          ended,
          endedAgain,
          hangStarted,
          hangInterrupted,
          gate2,
          tailBoth,
          tailBothDone,
          tailInterrupted,
          rows,
        } = yield* harness({ maxInFlight: 2 })
        // Two writes of one connection both outlive it: the server counts two places, not one after the other.
        const first = yield* open()
        first.send(encodeClientFrame({ _tag: 'Invoke', id: 'k1', operation: leavingWrite.id, input: {} }))
        first.send(encodeClientFrame({ _tag: 'Invoke', id: 'k2', operation: leavingWrite.id, input: {} }))
        yield* arrived(started, 'the first write')
        yield* arrived(startedAgain, 'the second write')
        yield* first.close
        yield* serverEnded(closed)
        // A third connection's write, past what the server keeps, ends with its socket as every call did before.
        const second = yield* open()
        second.send(encodeClientFrame({ _tag: 'Invoke', id: 'k3', operation: leavingHang.id, input: {} }))
        yield* arrived(hangStarted, 'the hanging write')
        yield* second.close
        yield* arrived(hangInterrupted, 'the hanging write ended with its socket')
        // This connection's own end, or the next case would take the record it left and read its own close too early.
        yield* serverEnded(closed)
        // Both kept writes finish, and their places go back: two further writes of another connection are kept again, and
        // each reaches its own end. A count that never came back leaves no room for them, and they end with their socket.
        yield* Deferred.succeed(gate, undefined)
        yield* arrived(ended, 'the end of the first kept write')
        yield* arrived(endedAgain, 'the end of the second kept write')
        const third = yield* open()
        third.send(encodeClientFrame({ _tag: 'Invoke', id: 'k4', operation: leavingTail.id, input: {} }))
        third.send(encodeClientFrame({ _tag: 'Invoke', id: 'k5', operation: leavingTail.id, input: {} }))
        yield* arrived(tailBoth, 'both writes after the places came back')
        yield* third.close
        yield* serverEnded(closed)
        // Kept, because the two places the writes above held came back: neither ends with its socket, and both run to
        // their end once the gate opens. A count that never came back leaves no room, and the close interrupts them here.
        assert.isTrue(yield* stayedUnset(tailInterrupted), 'both writes after the places came back are kept')
        yield* Deferred.succeed(gate2, undefined)
        yield* arrived(tailBothDone, 'the end of both writes after the places came back')
        assert.strictEqual((yield* Ref.get(rows)).filter(row => row === 'write').length, 4, 'four writes reached their end')
      }),
    )

    it.effect('ends the server scope even with a write that never returns and no caller left', () =>
      Effect.gen(function* () {
        const { open, closed, hangStarted, serverScope } = yield* harness()
        const connection = yield* open()
        connection.send(encodeClientFrame({ _tag: 'Invoke', id: 'h1', operation: leavingHang.id, input: {} }))
        yield* arrived(hangStarted, 'the hanging write')
        yield* connection.close
        yield* serverEnded(closed)
        // Nothing waits for that write when the server itself ends: its scope closes and takes the write with it.
        const ended = yield* Scope.close(serverScope, Exit.void).pipe(
          Effect.timeout('5 seconds'),
          Effect.as(true),
          Effect.orElseSucceed(() => false),
        )
        assert.isTrue(ended, 'closing the server ends although a write still runs')
      }),
    )

    it.effect("keeps a write's own session while it runs, and refuses it once it ended", () =>
      Effect.gen(function* () {
        const { open, closed, kept, checkedWhileRunning, gate } = yield* harness()
        const connection = yield* open()
        connection.send(encodeClientFrame({ _tag: 'Invoke', id: 'c1', operation: leavingCheck.id, input: {} }))
        const session = yield* Deferred.await(kept).pipe(Effect.timeout('5 seconds'))
        assert.isDefined(session)
        yield* connection.close
        yield* serverEnded(closed)
        yield* Deferred.succeed(gate, undefined)
        // Still running with nobody left: its own session answers for a query, as it did before the close.
        const whileRunning = yield* Deferred.await(checkedWhileRunning).pipe(Effect.timeout('5 seconds'))
        assert.isTrue(Exit.isSuccess(whileRunning), 'a running write keeps its session')
        // Ended and left: the same session refuses a write now, and a query with it.
        const after = yield* Effect.exit(session.check(leavingWrite.id))
        assert.isTrue(Exit.isFailure(after), 'the session of a call that ended refuses once its caller left')
      }),
    )

    // WebMCP asks the session a page's mutation was handed, later, from another connection (`pages.ts:152` keeps it and
    // checks the pairing with it). A page that left answers for nothing, as on main.
    it.effect("refuses a pairing kept from a page's mutation once that page connection ended", () =>
      Effect.gen(function* () {
        const { open, closed, kept, gate, ended } = yield* harness()
        const page = yield* open()
        page.send(encodeClientFrame({ _tag: 'Invoke', id: 'p1', operation: leavingCheck.id, input: {} }))
        const pairing = yield* Deferred.await(kept).pipe(Effect.timeout('5 seconds'))
        yield* page.close
        yield* serverEnded(closed)
        yield* Deferred.succeed(gate, undefined)
        yield* arrived(ended, 'the end of the write that kept the pairing')
        const refusal = yield* Effect.exit(pairing.check(leavingCheck.id))
        assert.isTrue(Exit.isFailure(refusal), 'the pairing of a page that ended and left is refused')
      }),
    )

    // The connection is over when its scope closes, whatever a write it still owes keeps running: a pairing the page kept
    // answers for nothing from that moment, while the write's own session keeps answering for itself.
    it.effect('refuses a pairing as soon as the page is gone, while another write of that page still runs', () =>
      Effect.gen(function* () {
        const { open, closed, kept, gate, ended, tailSession } = yield* harness()
        const page = yield* open()
        page.send(encodeClientFrame({ _tag: 'Invoke', id: 'p1', operation: leavingCheck.id, input: {} }))
        const pairing = yield* Deferred.await(kept).pipe(Effect.timeout('5 seconds'))
        yield* Deferred.succeed(gate, undefined)
        yield* arrived(ended, 'the end of the write that kept the pairing')
        // A second write of the same page, held on a gate of its own: it never ends, so nothing below can be explained by
        // the page being idle rather than gone.
        page.send(encodeClientFrame({ _tag: 'Invoke', id: 'p2', operation: leavingTail.id, input: {} }))
        const own = yield* Deferred.await(tailSession).pipe(Effect.timeout('5 seconds'))
        yield* page.close
        yield* serverEnded(closed)
        yield* refusedSoon(pairing, leavingWrite.id)
        assert.isTrue(Exit.isSuccess(yield* Effect.exit(own.check(leavingRead.id))), 'the write still running keeps its session')
      }),
    )

    // The last look at the connection is the same rule as the first: a page that leaves while its credential is being
    // checked does not lend its session out for the rest of that check.
    it.effect('refuses a session whose page leaves during its credential check', () =>
      Effect.gen(function* () {
        const { open, closed, readSession, hold, recheckEntered, recheckGate } = yield* harness()
        const page = yield* open('held-token')
        // The query carries the connection's own session, and this credential does not hold yet, so it runs.
        page.send(encodeClientFrame({ _tag: 'Stream', id: 's2', operation: leavingRead.id, input: {} }))
        const session = yield* Deferred.await(readSession).pipe(Effect.timeout('5 seconds'))
        yield* Deferred.succeed(hold, undefined)
        const asking = yield* Effect.forkChild(Effect.exit(session.check(leavingWrite.id)))
        yield* arrived(recheckEntered, 'the credential check of the session')
        yield* page.close
        yield* serverEnded(closed)
        yield* Deferred.succeed(recheckGate, undefined)
        assert.isTrue(Exit.isFailure(yield* Fiber.join(asking)), 'a session whose page left during the check is refused')
      }),
    )

    // A page that is cut (a reload) still cancels what it asked to cancel before then: its `Cancel` frame left before the
    // close, so the write it names is interrupted, not kept.
    it.effect('cancels a write the page asked to cancel in a frame before its connection ended', () =>
      Effect.gen(function* () {
        const { open, closed, hangStarted, hangInterrupted } = yield* harness()
        const connection = yield* open()
        connection.send(encodeClientFrame({ _tag: 'Invoke', id: 'h2', operation: leavingHang.id, input: {} }))
        yield* arrived(hangStarted, 'the hanging write')
        yield* connection.sendThenClose([encodeClientFrame({ _tag: 'Cancel', id: 'h2' })])
        yield* serverEnded(closed)
        yield* arrived(hangInterrupted, 'the write the page cancelled before it left')
      }),
    )

    // A read open when the page goes away ends with its connection: the source is torn down, and nothing is left subscribed.
    it.effect('ends a stream with the connection and leaves nothing subscribed', () =>
      Effect.gen(function* () {
        const { open, closed, readEnded, readCompleted, registry } = yield* harness()
        const connection = yield* open()
        connection.send(encodeClientFrame({ _tag: 'Stream', id: 's3', operation: leavingRead.id, input: {} }))
        yield* connection.close
        yield* serverEnded(closed)
        yield* arrived(readEnded, 'the end of the stream')
        assert.isFalse(yield* Ref.get(readCompleted), 'the stream was interrupted, not completed')
        assert.strictEqual(registry.snapshot().length, 0, 'no session is left open for that connection')
      }),
    )

    it.effect('still cancels a running mutation when the client asks before it closes', () =>
      Effect.gen(function* () {
        const { server, hangStarted, hangInterrupted } = yield* harness()
        const socketScope = yield* Scope.make()
        yield* Effect.addFinalizer(() => Scope.close(socketScope, Exit.void).pipe(Effect.ignore))
        const client = yield* connect(server.wsUrl, { token: 'alice-token' }).pipe(Scope.provide(socketScope))
        const call = yield* Effect.forkChild(client.invoke(leavingHang, {}))
        yield* arrived(hangStarted, 'the hanging write')
        yield* Fiber.interrupt(call)
        // The `Cancel` leaves before the socket does: the write the server received is cancelled, not kept.
        yield* Scope.close(socketScope, Exit.void)
        yield* arrived(hangInterrupted, 'the interruption of a running mutation')
      }),
    )
  })
})
