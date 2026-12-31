import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, it } from '@effect/vitest'
import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import { CurrentInvocation, withInvocation } from '@notrecode/kernel/invocation'
import {
  makePresencePlugin,
  presenceWatch,
  presenceList,
  presenceRoomJoin,
  presenceRoomWatch,
  presenceLeave,
  presenceRoomSet,
  presenceRoomLeave,
  presenceSetStatus,
} from '@notrecode/presence'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { Effect, FileSystem, Path, Stream, Option } from 'effect'

it.effect('thread room and list share leases in both directions even without run tracking', () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const filename = path.join(yield* fs.makeTempDirectoryScoped(), 'home.db')
    yield* Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([makePresencePlugin({ includeRuns: false })])
      const who = (id: string) => ({ participant: { kind: 'human' as const, id }, scope: {}, correlationId: id })
      const alice = withInvocation(who('alice'))
      const thread = 't1'
      const room = { scope: 'thread', owner: thread, kind: 'thread', id: thread }
      const check = Effect.gen(function* () {
        const view = yield* kernel.invoke(presenceList, { thread }).pipe(withInvocation(who('bob')))
        const state = Option.getOrThrow(
          yield* kernel.stream(presenceRoomWatch, { room }).pipe(Stream.provideService(CurrentInvocation, who('bob')), Stream.runHead),
        )
        const key = ({ participant, session }: { participant: string; session: string }) => [participant, session]
        assert.deepStrictEqual(state.people.map(key), view.watchers.map(key))

        return state.people
      })
      yield* kernel.invoke(presenceWatch, { thread, session: 'tab' }).pipe(alice)
      const value = { x: 1, y: 2 }
      yield* kernel.invoke(presenceRoomSet, { room, session: 'tab', value }).pipe(alice)
      assert.deepStrictEqual((yield* check)[0]?.value, value)
      yield* kernel.invoke(presenceRoomJoin, { room, session: 'phone' }).pipe(alice)
      assert.strictEqual((yield* check).length, 2)
      yield* kernel.invoke(presenceSetStatus, { status: 'invisible' }).pipe(alice)
      assert.deepStrictEqual(yield* check, [])
      yield* kernel.invoke(presenceSetStatus, { status: 'visible' }).pipe(alice)
      yield* kernel.invoke(presenceLeave, { thread, session: 'tab' }).pipe(alice)
      assert.strictEqual((yield* check)[0]?.session, 'phone')
      yield* kernel.invoke(presenceRoomLeave, { room, session: 'phone' }).pipe(alice)
      assert.deepStrictEqual(yield* check, [])
    }).pipe(Effect.provide(SqlitePlatform.node({ filename })))
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
)
