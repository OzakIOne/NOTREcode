import { assert, it } from '@effect/vitest'
import { CurrentInvocation } from '@notrecode/kernel/invocation'
import { nodeFederationLayer } from '@notrecode/federation/platform'
import { as, invocationOf } from '@notrecode/federation-test/harness'
import { Effect, Option, Queue, Result, Schema, Stream } from 'effect'
import { presenceRoomJoin, presenceRoomSet, presenceRoomLeave, presenceRoomWatch } from '../src/contracts/rooms.ts'
import { presenceOverview, presenceSetStatus, presenceTyping } from '../src/contracts/views.ts'
import { presenceIdOf } from '../src/contracts/heartbeat.ts'
import { startShared } from './shared-installations.ts'

it.live(
  'a reader sends a cursor to the host room and leaves it there',
  () =>
    Effect.gen(function* () {
      const { a, b, alice, bob, thread, resource } = yield* startShared(['messages.list'])
      const room = { scope: 'thread', kind: 'thread', id: resource, owner: resource }
      const local = { ...room, id: thread.id, owner: thread.id }
      const read = a.kernel
        .stream(presenceRoomWatch, { room: local })
        .pipe(Stream.provideService(CurrentInvocation, invocationOf(alice)), Stream.runHead, Effect.map(Option.getOrThrow))
      const session = 'tab'
      const joined = yield* b.kernel.invoke(presenceRoomJoin, { room, session }).pipe(as(bob))
      assert.deepStrictEqual(joined.room, room)
      const value = { x: 2, y: 3 }
      yield* b.kernel.invoke(presenceRoomSet, { room, session, value }).pipe(as(bob))
      const host = yield* read
      assert.strictEqual(host.people[0]?.participant, presenceIdOf(bob))
      assert.deepStrictEqual(host.people[0]?.value, value)
      yield* b.kernel.invoke(presenceRoomLeave, { room, session }).pipe(as(bob))
      assert.deepStrictEqual((yield* read).people, [])
    }).pipe(Effect.scoped, Effect.provide(nodeFederationLayer)),
  20000,
)

it.live(
  'without owner read access a visible call is refused but hidden calls never reach the gate',
  () =>
    Effect.gen(function* () {
      const { b, bob, resource } = yield* startShared(['messages.send'])
      const room = { scope: 'panel', kind: 'board', id: 'board', owner: resource }
      const join = b.kernel.invoke(presenceRoomJoin, { room }).pipe(as(bob))
      const refused = yield* Effect.result(join)
      if (Result.isSuccess(refused)) return assert.fail('the send grant cannot read a room')
      assert.strictEqual(refused.failure._tag, 'OperationDenied')
      yield* b.kernel.invoke(presenceSetStatus, { status: 'invisible' }).pipe(as(bob))
      assert.deepStrictEqual((yield* join).people, [])
      yield* b.kernel.invoke(presenceRoomSet, { room, value: null }).pipe(as(bob))
      yield* b.kernel.invoke(presenceRoomLeave, { room }).pipe(as(bob))
    }).pipe(Effect.scoped, Effect.provide(nodeFederationLayer)),
  20000,
)

it.live(
  'a hidden guest sends no room calls, even when the host would refuse the value',
  () =>
    Effect.gen(function* () {
      const { a, b, alice, bob, thread, resource } = yield* startShared(['messages.list', 'messages.watch', 'messages.send'])
      const room = { scope: 'panel', kind: 'board', id: 'board', owner: resource }
      for (const status of ['hide-where', 'invisible'] as const) {
        yield* b.kernel.invoke(presenceSetStatus, { status }).pipe(as(bob))
        yield* b.kernel.invoke(presenceRoomJoin, { room, value: { x: 1, y: 2 } }).pipe(as(bob))
        yield* b.kernel.invoke(presenceRoomSet, { room, value: 'invalid' }).pipe(as(bob))
        const host = yield* a.kernel
          .stream(presenceRoomWatch, { room: { ...room, owner: thread.id } })
          .pipe(Stream.provideService(CurrentInvocation, invocationOf(alice)), Stream.runHead)
        assert.deepStrictEqual(Option.getOrThrow(host).people, [])
        yield* b.kernel.invoke(presenceRoomLeave, { room }).pipe(as(bob))
      }
    }).pipe(Effect.scoped, Effect.provide(nodeFederationLayer)),
  20000,
)

const draft = Schema.decodeUnknownSync(Schema.Struct({ draft: Schema.Struct({ id: Schema.String }) }))
const cursor = Schema.decodeUnknownSync(
  Schema.Struct({ _tag: Schema.Literal('Cursor'), participant: Schema.Struct({ id: Schema.String }), session: Schema.String }),
)
it.live(
  'the host sees the co-editor typing and receives the draft caret',
  () =>
    Effect.gen(function* () {
      const { a, b, alice, bob, thread, resource } = yield* startShared(['messages.list', 'messages.watch', 'messages.send'])
      const session = 'bob-tab'
      const room = { scope: 'thread', kind: 'thread', owner: resource, id: resource }
      yield* b.kernel.invoke(presenceRoomJoin, { room, session }).pipe(as(bob))
      yield* b.kernel.invoke(presenceTyping, { thread: resource, typing: true }).pipe(as(bob))
      const overview = yield* a.kernel.stream(presenceOverview, {}).pipe(Stream.provideService(CurrentInvocation, invocationOf(alice)), Stream.runHead)
      assert.isTrue(
        Option.getOrThrow(overview).threads.some(row => row.thread === thread.id && row.watchers.some(w => w.participant === presenceIdOf(bob) && w.typing)),
      )
      const draftId = draft(yield* b.kernel.invokeEncoded('drafts.open', { thread: resource, purpose: 'composer' }).pipe(as(bob))).draft.id
      const events = yield* Queue.unbounded<Schema.Json>()
      yield* a.kernel.streamEncoded('drafts.watch', { draftId, session: 'alice-tab' }).pipe(
        Stream.provideService(CurrentInvocation, invocationOf(alice)),
        Stream.runForEach(event => Queue.offer(events, event)),
        Effect.forkScoped,
      )
      yield* Queue.take(events)
      yield* b.kernel.invokeEncoded('drafts.cursor', { draftId, session, anchor: 'AQ==', head: 'AQ==' }).pipe(as(bob))
      const caret = cursor(yield* Queue.take(events))
      assert.strictEqual(caret.participant.id, bob.id)
      assert.strictEqual(caret.session, session)
    }).pipe(Effect.scoped, Effect.provide(nodeFederationLayer)),
  20000,
)
