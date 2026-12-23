import { assert, describe, it } from '@effect/vitest'
import { Deferred, Effect, FileSystem, Option, Path, Schema } from 'effect'
import { Socket } from 'effect/socket'
import { CoordinatorMessageJson, fleetWireVersions, type WorkerMessage, WorkerMessageJson } from '../src/protocol.ts'
import { makeTestCoordinator } from '../src/testing.ts'
import { live } from './cluster.ts'

/**
 * `Welcome` is the first frame a worker reads: a worker fails on anything else, and the rejoin token that `Welcome`
 * carried is already spent, so the machine needs a fresh enrollment. A caller polling the fleet's processes while a
 * worker joins (`processes.list` asks every connected worker) must not reach it before its handshake has ended.
 */
describe('fleet handshake', () => {
  // 10 s: a real coordinator that keeps a rejoin file, and a hand-written WebSocket worker.
  it.live(
    'a worker reads Welcome first, even while another caller is asking it for its processes',
    () =>
      live(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-welcome-first-' })
          // The rejoin file is what a hosted coordinator keeps; writing it is the wait between the session and its Welcome.
          const coordinator = yield* makeTestCoordinator({ leaseTtlMs: 10_000, heartbeatMs: 1_000, rejoinFile: path.join(root, 'rejoin-tokens.json') })
          const token = yield* coordinator.issueEnrollmentToken(60_000, { workerId: 'joining-1' })
          const socket = yield* Socket.makeWebSocket(coordinator.url)
          const writer = yield* socket.writer
          const pull = yield* Socket.readerString(socket)
          const first = yield* Deferred.make<string>()
          yield* Effect.forkScoped(
            Effect.forever(
              Effect.flatMap(pull, texts =>
                Effect.sync(() => {
                  for (const text of texts) {
                    const frame = Schema.decodeUnknownOption(CoordinatorMessageJson)(text)
                    Deferred.doneUnsafe(first, Effect.succeed(Option.isSome(frame) ? frame.value._tag : 'undecodable'))
                  }
                }),
              ),
            ).pipe(Effect.ignore),
          )
          yield* Effect.forkScoped(
            Effect.forever(Effect.andThen(coordinator.processCall({ workerId: 'joining-1', op: 'list', input: {} }).pipe(Effect.ignore), Effect.yieldNow)),
          )
          const hello: WorkerMessage = {
            _tag: 'Hello',
            token,
            workerId: 'joining-1',
            capabilities: { cpus: 1, slots: 1, tools: ['node'], platform: 'test', streams: true, processes: true },
            cachedBlobs: [],
            wireVersions: [...fleetWireVersions],
          }
          yield* writer.write(Schema.encodeSync(WorkerMessageJson)(hello))

          const tag = yield* Deferred.await(first).pipe(Effect.timeoutOption('5 seconds'))
          if (Option.isNone(tag)) return assert.fail('the coordinator never answered the Hello')
          assert.strictEqual(tag.value, 'Welcome')
        }),
      ),
    10_000,
  )
})
