import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { type Cause, Deferred, Effect, Fiber, FileSystem, Path, Queue, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

/**
 * A host takes at most `NOTRECODE_TEST_REMOTE_SLOTS` runs at once, whoever sends them: the laptops of two people, or two
 * threads on one, each start their own fleet worker there, so only a lock on the host itself can count them. The test
 * holds the only slot with `flock`, starts the real `worker.sh`, reads that it waits, frees the slot and reads that the
 * shard then runs — no sleep, each step waits on the line before it.
 */

const worker = new URL('../worker.sh', import.meta.url)
const shardLine = '[scratch] the shard ran'

const scratchWorkspace = (root: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    yield* fs.makeDirectory(path.join(root, 'node_modules', 'vitest'), { recursive: true })
    yield* fs.writeFileString(path.join(root, 'pnpm-lock.yaml'), "lockfileVersion: '9.0'\n")
    yield* fs.writeFileString(path.join(root, 'pnpm-workspace.yaml'), 'packages:\n  - .\n')
    yield* fs.writeFileString(path.join(root, 'package.json'), '{"name":"maocode-test-remote-slots","version":"0.0.0"}\n')
    yield* fs.writeFileString(path.join(root, 'node_modules', 'vitest', 'vitest.mjs'), `console.log('${shardLine}')\n`)
    yield* fs.makeDirectory(path.join(root, 'tooling', 'test-remote'), { recursive: true })
    yield* fs.writeFileString(path.join(root, 'tooling', 'test-remote', 'worker.ts'), '// scratch fixture: a host with no sleep inhibitor\n')
  })

describe('the runs one host takes at once', () => {
  it.live(
    'waits for a free slot, then runs the shard',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
        const root = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-worker-slots-' })
        const workspace = path.join(root, 'workspace')
        yield* scratchWorkspace(workspace)
        const cache = path.join(root, 'cache-home', 'maocode', 'test-remote')
        yield* fs.makeDirectory(cache, { recursive: true })

        // The other run: holds slot 1 until its stdin closes, and says when it has it.
        const release = yield* Queue.unbounded<Uint8Array, Cause.Done>()
        const holder = yield* spawner.spawn(
          ChildProcess.make('flock', [path.join(cache, 'slot-1'), 'sh', '-c', 'echo held; cat >/dev/null'], {
            stdin: Stream.fromQueue(release),
          }),
        )
        yield* holder.stdout.pipe(
          Stream.decodeText,
          Stream.splitLines,
          Stream.filter(line => line === 'held'),
          Stream.runHead,
        )

        const script = yield* path.fromFileUrl(worker)
        const run = yield* spawner.spawn(
          ChildProcess.make('bash', [script, 'unit'], {
            cwd: workspace,
            env: { XDG_CACHE_HOME: path.join(root, 'cache-home'), HOME: workspace, CI: '1', NOTRECODE_TEST_REMOTE_SLOTS: '1' },
            extendEnv: true,
            stdin: 'ignore',
          }),
        )
        const waiting = yield* Deferred.make<void>()
        const stderr = yield* run.stderr.pipe(
          Stream.decodeText,
          Stream.splitLines,
          Stream.tap(line => (line.includes('waiting for a slot') ? Deferred.succeed(waiting, undefined) : Effect.void)),
          Stream.runCollect,
          Effect.forkScoped,
        )
        const stdout = yield* run.stdout.pipe(Stream.decodeText, Stream.mkString, Effect.forkScoped)
        yield* Deferred.await(waiting)
        yield* Queue.end(release)
        const exitCode = yield* run.exitCode
        const out = yield* Fiber.join(stdout)
        const err = yield* Fiber.join(stderr)
        assert.strictEqual(Number(exitCode), 0, `the run failed: ${err.join('\n')}`)
        assert.include(out, shardLine, 'the shard ran once the slot was free')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // One real `pnpm install` on a dependency-free scratch workspace.
    30_000,
  )
})
