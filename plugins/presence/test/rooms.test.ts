import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { CurrentInvocation, type Invocation, withInvocation } from '@notrecode/kernel/invocation'
import type { KernelShape } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { makeMembersPlugin } from '@notrecode/members'
import { membersAdd, orgsCreate, threadsUnshare } from '@notrecode/members/contracts'
import {
  makePresencePlugin,
  presenceRoomJoin,
  presenceRoomKind,
  presenceRoomKinds,
  presenceRoomLeave,
  presenceRoomSet,
  presenceRoomWatch,
  type Room,
  type RoomState,
} from '@notrecode/presence'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { threadsPlugin } from '@notrecode/threads'
import { threadsCreate } from '@notrecode/threads/contracts'
import { Effect, Fiber, FileSystem, Layer, Path, Queue, Schema, Stream } from 'effect'
import { TestClock } from 'effect/testing'

const as = (id: string): Invocation => ({ participant: { id, kind: 'human' }, scope: {}, correlationId: `corr-${id}` })
const root = as('root')
const alice = as('alice')
const bob = as('bob')

const database = Layer.unwrap(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path

    return SqlitePlatform.node({ filename: path.join(yield* fs.makeTempDirectoryScoped(), 'rooms.db') })
  }),
).pipe(Layer.provideMerge(NodeServices.layer))

/** A room of the generic kind: its value is a point or null. */
const board = (id: string): Room => ({ scope: 'thread', owner: 't1', kind: 'point', id })

/** A plugin that declares a room kind the way a feature does: its value Schema, its rule in words, its rate. */
const cards = definePlugin({
  id: 'cards-fixture',
  version: '1.0.0',
  operations: [],
  setup: Effect.succeed([
    ...presenceRoomKind({
      kind: 'card',
      plugin: 'cards-fixture',
      expects: 'an object {"place": text}',
      value: Schema.Struct({ place: Schema.String }),
      maxPerSecond: 5,
    }),
  ]),
})

/** Follows a room as `who`: the first state is read after the subscription, so every later change reaches `states`. */
const follow = Effect.fn('follow a room')(function* (kernel: KernelShape, room: Room, who: Invocation) {
  const states = yield* Queue.unbounded<RoomState>()
  const fiber = yield* kernel.stream(presenceRoomWatch, { room }).pipe(
    Stream.provideService(CurrentInvocation, who),
    Stream.runForEach(state => Queue.offer(states, state)),
    Effect.forkChild,
  )
  const first = yield* Queue.take(states)

  return { first, states, fiber }
})

describe('presence rooms', () => {
  it.effect('50 sets in one second reach a second session as at most 10, the last one included', () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(0)
      const kernel = yield* makeKernelWithBus([makePresencePlugin()])
      const room = board('desk')
      yield* kernel.invoke(presenceRoomJoin, { room, value: { x: 0, y: 0 } }).pipe(withInvocation(alice))
      const watched = yield* follow(kernel, room, bob)
      assert.deepStrictEqual(watched.first.people.map(person => person.value), [{ x: 0, y: 0 }])

      // One set every 20 ms for one second: the sends are at most one per 100 ms (ten a second), and the last value waits for its slot.
      for (let i = 0; i < 50; i++) {
        yield* kernel.invoke(presenceRoomSet, { room, value: { x: i, y: 0 } }).pipe(withInvocation(alice))
        yield* TestClock.adjust(20)
      }
      const sent = yield* Queue.size(watched.states)
      assert.isAtMost(sent, 10, 'at most ten changes reached the second session')
      assert.isAtLeast(sent, 1)
      const last = yield* Effect.forEach(Array.from({ length: sent }), () => Queue.take(watched.states))
      assert.deepStrictEqual(last[sent - 1]?.people[0]?.value, { x: 49, y: 0 }, 'the last value is the one that went out last')
      yield* Fiber.interrupt(watched.fiber)
    }).pipe(Effect.scoped, Effect.provide(database)),
  )

  it.effect('a value that fails its room kind is refused, and the refusal names what to send', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([makePresencePlugin(), cards])
      const room: Room = { scope: 'thread', owner: 't1', kind: 'card', id: 'hand' }
      yield* kernel.invoke(presenceRoomJoin, { room, value: { place: 'desk' } }).pipe(withInvocation(alice))
      const refused = yield* Effect.flip(kernel.invoke(presenceRoomSet, { room, value: { place: 7 } }).pipe(withInvocation(alice)))
      assert.strictEqual(refused._tag, 'PresenceValueRefused')
      assert.include(refused._tag === 'PresenceValueRefused' ? refused.hint : '', 'an object {"place": text}')

      const declared = yield* kernel.invoke(presenceRoomKinds, {})
      const card = declared.find(kind => kind.kind === 'card')
      assert.strictEqual(card?.plugin, 'cards-fixture')
      assert.strictEqual(card?.maxPerSecond, 5)
    }).pipe(Effect.scoped, Effect.provide(database)),
  )

  it.effect('an undeclared room kind takes a point or null, and refuses anything else', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([makePresencePlugin()])
      const room = board('free')
      yield* kernel.invoke(presenceRoomJoin, { room, value: { x: 1, y: 2 } }).pipe(withInvocation(alice))
      const cleared = yield* kernel.invoke(presenceRoomSet, { room, value: null }).pipe(withInvocation(alice))
      assert.deepStrictEqual(cleared.people.map(person => person.value), [null])
      const refused = yield* Effect.flip(kernel.invoke(presenceRoomSet, { room, value: 'a sentence' }).pipe(withInvocation(alice)))
      assert.strictEqual(refused._tag, 'PresenceValueRefused')
    }).pipe(Effect.scoped, Effect.provide(database)),
  )

  it.effect('a watch without read rights on the room owner is refused', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([threadsPlugin, makeMembersPlugin({ owners: ['root'] }), makePresencePlugin()])
      yield* kernel.invoke(orgsCreate, { id: 'acme', name: 'Acme' }).pipe(withInvocation(root))
      yield* kernel.invoke(membersAdd, { org: 'acme', participant: 'alice', role: 'member' }).pipe(withInvocation(root))
      yield* kernel.invoke(membersAdd, { org: 'acme', participant: 'bob', role: 'member' }).pipe(withInvocation(root))
      const thread = yield* kernel.invoke(threadsCreate, { title: 'Secret' }).pipe(withInvocation(alice))
      yield* kernel.invoke(threadsUnshare, { thread: thread.id }).pipe(withInvocation(alice))
      const room: Room = { scope: 'thread', owner: thread.id, kind: 'point', id: 'desk' }

      const watch = yield* Effect.flip(Stream.runHead(kernel.stream(presenceRoomWatch, { room }).pipe(Stream.provideService(CurrentInvocation, bob))))
      assert.strictEqual(watch._tag, 'PresenceDenied')
      const join = yield* Effect.flip(kernel.invoke(presenceRoomJoin, { room }).pipe(withInvocation(bob)))
      assert.strictEqual(join._tag, 'PresenceDenied', 'joining a room one cannot read is refused too')
    }).pipe(Effect.scoped, Effect.provide(database)),
  )

  it.effect('a right revoked while a watch runs ends that watch', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([threadsPlugin, makeMembersPlugin({ owners: ['root'] }), makePresencePlugin()])
      yield* kernel.invoke(orgsCreate, { id: 'acme', name: 'Acme' }).pipe(withInvocation(root))
      yield* kernel.invoke(membersAdd, { org: 'acme', participant: 'alice', role: 'member' }).pipe(withInvocation(root))
      yield* kernel.invoke(membersAdd, { org: 'acme', participant: 'bob', role: 'member' }).pipe(withInvocation(root))
      const thread = yield* kernel.invoke(threadsCreate, { title: 'Shared' }).pipe(withInvocation(alice))
      const room: Room = { scope: 'thread', owner: thread.id, kind: 'point', id: 'desk' }
      const watched = yield* follow(kernel, room, bob)
      assert.strictEqual(watched.first.room.owner, thread.id)

      yield* kernel.invoke(threadsUnshare, { thread: thread.id }).pipe(withInvocation(alice))
      const ended = yield* Effect.flip(Fiber.join(watched.fiber))
      assert.strictEqual(ended._tag, 'PresenceDenied', 'the watch ends with PresenceDenied once the right is gone')
    }).pipe(Effect.scoped, Effect.provide(database)),
  )

  it.effect('leaving a room removes the person from every watch of it', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([makePresencePlugin()])
      const room = board('left')
      yield* kernel.invoke(presenceRoomJoin, { room, value: { x: 3, y: 4 } }).pipe(withInvocation(alice))
      const watched = yield* follow(kernel, room, bob)
      assert.deepStrictEqual(watched.first.people.map(person => person.participant), ['alice'])

      yield* kernel.invoke(presenceRoomLeave, { room }).pipe(withInvocation(alice))
      const after = yield* Queue.take(watched.states)
      assert.deepStrictEqual(after.people, [], 'the other watch sees the room without alice, and her value is gone')
      yield* Fiber.interrupt(watched.fiber)
    }).pipe(Effect.scoped, Effect.provide(database)),
  )
})
