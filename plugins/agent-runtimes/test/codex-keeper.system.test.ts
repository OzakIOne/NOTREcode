import { assert } from '@effect/vitest'
import { Deferred, Effect, Fiber, Path, Stream } from 'effect'
import { ChildProcessSpawner } from 'effect/process'
import { KeeperClient } from '../src/keeper/client.ts'
import { codexAppServerThread } from '../src/protocol-codex-app-server.ts'
import { keeperOf, live, scratch, spawns } from './harness.ts'

live(
  'a successor steers the original Codex turn without starting another process or submitting another prompt',
  () =>
    Effect.gen(function* () {
      const { home, workspace } = yield* scratch
      const path = yield* Path.Path
      const fixture = yield* path.fromFileUrl(new URL('./fixtures/codex-app-server/fake-app-server.mjs', import.meta.url))
      const options = {
        spawner: yield* ChildProcessSpawner.ChildProcessSpawner,
        binary: process.execPath,
        cwd: workspace,
        environment: { CODEX_HOME: workspace },
        extraArgs: [fixture, '--fake-long-command', '--fake-steer'],
      }
      const keeper = { home, runId: 'codex-handover', cleanup: [], account: null, attachTimeoutMs: 10_000 }
      yield* Effect.addFinalizer(() => KeeperClient.finish(keeper).pipe(Effect.ignore))
      const original = yield* Effect.scoped(Effect.gen(function* () {
        const first = yield* codexAppServerThread({ ...options, keeper: { ...keeper, takenOver: Effect.succeed(true) } })
        const ready = yield* Deferred.make<void>()
        yield* first.turn('initial').pipe(
          Stream.tap(event => event._tag === 'Text' ? Deferred.succeed(ready, undefined) : Effect.void),
          Stream.runDrain,
          Effect.forkScoped,
        )
        yield* Deferred.await(ready)
        return yield* keeperOf(home, keeper.runId)
      }))
      const second = yield* codexAppServerThread({ ...options, keeper: { ...keeper, existing: original } })
      const ready = yield* Deferred.make<void>()
      const turn = yield* second.turn('must not be submitted').pipe(
        Stream.tap(event => event._tag === 'Text' ? Deferred.succeed(ready, undefined) : Effect.void),
        Stream.runCollect,
        Effect.forkScoped,
      )
      yield* Deferred.await(ready)
      assert.isTrue(yield* second.steer('continue'))
      const answer = (yield* Fiber.join(turn)).flatMap(event => event._tag === 'Text' ? [event.text] : []).join('\n')
      assert.include(answer, 'prompt:continue')
      assert.include(answer, 'turn:1')
      assert.include(answer, `pid:${original.childPid}`)
    }),
  spawns(2),
)
