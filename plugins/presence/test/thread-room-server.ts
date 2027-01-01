import * as NodeServices from '@effect/platform-node/NodeServices'
import { layerSqlite } from '@notrecode/events-bus'
import { CurrentInvocation, withInvocation } from '@notrecode/kernel/invocation'
import { makeKernel } from '@notrecode/kernel/kernel'
import { makePresencePlugin, presenceWatch, presenceRoomWatch } from '@notrecode/presence'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { Console, Effect, Layer, Stream } from 'effect'

const [filename, session] = globalThis.process.argv.slice(2)
if (!filename || !session) throw new Error('Pass the scratch database and session')
const who = { participant: { kind: 'human' as const, id: 'alice' }, scope: {}, correlationId: session }
const thread = 't1'
const room = { scope: 'thread', owner: thread, kind: 'thread', id: thread }
await Effect.runPromise(
  Effect.gen(function* () {
    const kernel = yield* makeKernel([makePresencePlugin()])
    yield* kernel.invoke(presenceWatch, { thread, session }).pipe(withInvocation(who))
    yield* kernel.stream(presenceRoomWatch, { room }).pipe(
      Stream.provideService(CurrentInvocation, who),
      Stream.map(state => state.people.map(p => p.session).sort()),
      Stream.takeUntil(sessions => sessions.length === 2),
      Stream.runForEach(sessions => Console.log(JSON.stringify(sessions))),
    )
  }).pipe(Effect.scoped, Effect.provide(layerSqlite().pipe(Layer.provideMerge(SqlitePlatform.node({ filename })))), Effect.provide(NodeServices.layer)),
)
