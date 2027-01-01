import { assert } from '@effect/vitest'
import { Deferred, Effect, Fiber, Path, Stream } from 'effect'
import { ChildProcessSpawner } from 'effect/process'
import { KeeperClient } from '../src/keeper/client.ts'
import { codexAppServerThread } from '../src/protocol-codex-app-server.ts'
import { keeperOf, live, scratch, spawns } from './harness.ts'

// The pending approval is the synchronization point. In the first case Codex has accepted
// the start but sends its reply only when the successor answers the original request.
for (const early of [true, false]) {
  live(
    `a pending approval survives handover ${early ? 'before' : 'after'} the turn/start reply`,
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
          extraArgs: [fixture, '--fake-approval', ...(early ? ['--fake-approval-before-start-reply'] : [])],
        }
        const keeper = { home, runId: `codex-approval-${early ? 'early' : 'late'}`, cleanup: [], account: null, attachTimeoutMs: 10_000 }
        yield* Effect.addFinalizer(() => KeeperClient.finish(keeper).pipe(Effect.ignore))
        const asked = yield* Deferred.make<string>()
        const original = yield* Effect.scoped(
          Effect.gen(function* () {
            const first = yield* codexAppServerThread({
              ...options,
              keeper: { ...keeper, takenOver: Effect.succeed(true) },
              permissions: { edits: false, ask: request => Effect.andThen(Deferred.succeed(asked, request.callId), Effect.never) },
            })
            yield* first.turn('initial').pipe(Stream.runDrain, Effect.forkScoped)
            assert.strictEqual(yield* Deferred.await(asked), 'item_1_2')
            return yield* keeperOf(home, keeper.runId)
          }),
        )
        const decisions: string[] = []
        const second = yield* codexAppServerThread({
          ...options,
          keeper: { ...keeper, existing: original },
          permissions: {
            edits: false,
            ask: request =>
              Effect.sync(() => {
                decisions.push(request.callId)
                return true
              }),
          },
        })
        const events = yield* Stream.runCollect(second.turn('must not be submitted'))
        assert.deepStrictEqual(decisions, ['item_1_2'])
        assert.deepStrictEqual(
          events.flatMap(event => (event._tag === 'ToolCall' ? [event.callId] : [])),
          decisions,
        )
        const answers = events.flatMap(event => (event._tag === 'Text' ? [event.text] : []))
        assert.deepStrictEqual(answers.slice(0, -1), early ? ['original turn accepted'] : [])
        const answer = answers.at(-1) ?? ''
        assert.include(answer, 'prompt:initial thread:thr_1 threads:1 resumes:0 turn:1')
        assert.include(answer, `pid:${original.childPid}`)
        assert.include(answer, 'decision:accept')
      }),
    spawns(2),
  )
}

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
      const original = yield* Effect.scoped(
        Effect.gen(function* () {
          const first = yield* codexAppServerThread({ ...options, keeper: { ...keeper, takenOver: Effect.succeed(true) } })
          const ready = yield* Deferred.make<void>()
          yield* first.turn('initial').pipe(
            Stream.tap(event => (event._tag === 'Text' ? Deferred.succeed(ready, undefined) : Effect.void)),
            Stream.runDrain,
            Effect.forkScoped,
          )
          yield* Deferred.await(ready)
          return yield* keeperOf(home, keeper.runId)
        }),
      )
      const second = yield* codexAppServerThread({ ...options, keeper: { ...keeper, existing: original } })
      const ready = yield* Deferred.make<void>()
      const turn = yield* second.turn('must not be submitted').pipe(
        Stream.tap(event => (event._tag === 'Text' ? Deferred.succeed(ready, undefined) : Effect.void)),
        Stream.runCollect,
        Effect.forkScoped,
      )
      yield* Deferred.await(ready)
      assert.isTrue(yield* second.steer('continue'))
      const answer = (yield* Fiber.join(turn)).flatMap(event => (event._tag === 'Text' ? [event.text] : [])).join('\n')
      assert.include(answer, 'prompt:continue')
      assert.include(answer, 'turn:1')
      assert.include(answer, `pid:${original.childPid}`)
    }),
  spawns(2),
)
