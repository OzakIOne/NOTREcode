import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Queue, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

it.live('two presence servers sharing one home see both sessions through the thread room', () =>
  Effect.gen(function* () {
    const home = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped()
    const path = yield* Path.Path
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const start = Effect.fn('presence server start')(function* (session: string) {
      const child = yield* spawner.spawn(
        ChildProcess.make(globalThis.process.execPath, [new URL('./thread-room-server.ts', import.meta.url).pathname, path.join(home, 'home.db'), session], {
          env: { HOME: home, NOTRECODE_HOME: home },
          stdout: 'pipe',
          stderr: 'inherit',
        }),
      )
      const lines = yield* Queue.unbounded<string>()
      yield* child.stdout.pipe(
        Stream.decodeText,
        Stream.splitLines,
        Stream.runForEach(line => Queue.offer(lines, line)),
        Effect.ensuring(Queue.offer(lines, 'server exited')),
        Effect.forkScoped,
      )

      return { lines, exit: child.exitCode }
    })
    const first = yield* start('desktop')
    assert.strictEqual(yield* Queue.take(first.lines), '["desktop"]')
    const second = yield* start('phone')
    for (const server of [first, second]) {
      assert.strictEqual(yield* Queue.take(server.lines), '["desktop","phone"]')
      assert.strictEqual(yield* server.exit, 0)
    }
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
)
