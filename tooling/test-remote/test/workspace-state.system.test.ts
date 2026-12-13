import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Scope, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

/**
 * A worker's cached node_modules is built in one run's folder and unpacked in the next run's. pnpm's workspace state
 * names the folder it was built in, so before worker.sh re-rooted it the first `pnpm exec` a test spawned saw a stale
 * workspace and reinstalled the tree under the files still running (2026-12-13, m1: "Cannot find package
 * '@effect/platform-node'" in every cache-hit batch). The test runs the real script on a miss in one folder and a hit in
 * another, sharing one cache, then spawns pnpm in the second folder the way a test would.
 *
 * The scratch folders sit inside this package so the real `workspace-state.ts` the script runs resolves `effect` from
 * the repository; their own `pnpm-workspace.yaml` keeps pnpm inside them.
 */

const worker = new URL('../worker.sh', import.meta.url)
const rerooter = new URL('../workspace-state.ts', import.meta.url)
const shardLine = '[scratch] the shard ran'

const run = (input: {
  readonly command: string
  readonly args: ReadonlyArray<string>
  readonly cwd: string
  readonly env: Record<string, string | undefined>
}) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const child = yield* spawner.spawn(
          ChildProcess.make(input.command, [...input.args], { cwd: input.cwd, env: input.env, extendEnv: true, stdin: 'ignore' }),
        )
        const [stdout, stderr, exitCode] = yield* Effect.all(
          [Stream.mkString(Stream.decodeText(child.stdout)), Stream.mkString(Stream.decodeText(child.stderr)), child.exitCode],
          { concurrency: 'unbounded' },
        )

        return { stdout, stderr, exitCode: Number(exitCode) }
      }),
    )
  })

/** Only what worker.sh reads before it execs the shard, plus the real re-rooting step it runs on a hit. */
const scratchWorkspace = (root: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    yield* fs.makeDirectory(path.join(root, 'tooling', 'test-remote'), { recursive: true })
    yield* fs.writeFileString(path.join(root, 'pnpm-lock.yaml'), "lockfileVersion: '9.0'\n")
    yield* fs.writeFileString(path.join(root, 'pnpm-workspace.yaml'), 'packages:\n  - .\n')
    yield* fs.writeFileString(path.join(root, 'package.json'), '{"name":"notrecode-test-remote-scratch","version":"0.0.0"}\n')
    yield* fs.writeFileString(path.join(root, 'tooling', 'test-remote', 'worker.ts'), '// scratch fixture: a host with no sleep inhibitor\n')
    yield* fs.copyFile(yield* path.fromFileUrl(rerooter), path.join(root, 'tooling', 'test-remote', 'workspace-state.ts'))
    yield* fs.makeDirectory(path.join(root, 'node_modules', 'vitest'), { recursive: true })
    yield* fs.writeFileString(path.join(root, 'node_modules', 'vitest', 'vitest.mjs'), `console.log('${shardLine}')\n`)

    return root
  })

const live = (name: string, body: () => Effect.Effect<void, unknown, Scope.Scope | NodeServices.NodeServices>, timeout: number) =>
  it.live(name, () => Effect.scoped(Effect.provide(body(), NodeServices.layer)), timeout)

describe('a cached node_modules unpacked in a new run folder', () => {
  live(
    'names the new folder in pnpm workspace state, so a pnpm a test spawns does not reinstall the tree',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const script = yield* path.fromFileUrl(worker)
        const runtime = path.join(yield* path.fromFileUrl(new URL('..', import.meta.url)), '.runtime')
        yield* fs.makeDirectory(runtime, { recursive: true })
        const root = yield* fs.makeTempDirectoryScoped({ directory: runtime, prefix: 'workspace-state-' })
        const cacheHome = path.join(root, 'cache-home')
        const first = yield* scratchWorkspace(path.join(root, 'first'))
        const second = yield* scratchWorkspace(path.join(root, 'second'))
        const env = (home: string) => ({ ...process.env, XDG_CACHE_HOME: cacheHome, HOME: home, CI: '1' })

        const miss = yield* run({ command: 'bash', args: [script, 'system'], cwd: first, env: env(first) })
        assert.strictEqual(miss.exitCode, 0, `the miss failed: ${miss.stderr}`)
        assert.include(miss.stdout, 'node_modules cache miss')

        const hit = yield* run({ command: 'bash', args: [script, 'system'], cwd: second, env: env(second) })
        assert.strictEqual(hit.exitCode, 0, `the hit failed: ${hit.stderr}`)
        assert.include(hit.stdout, 'node_modules cache hit')
        assert.include(hit.stdout, shardLine)

        const state = yield* fs.readFileString(path.join(second, 'node_modules', '.pnpm-workspace-state-v1.json'))
        const physicalSecond = yield* fs.realPath(second)
        assert.include(state, JSON.stringify(physicalSecond), 'the state names the folder the tree was unpacked in')
        assert.notInclude(state, yield* fs.realPath(first), 'no path still points at the folder the tree was built in')

        const spawned = yield* run({ command: 'pnpm', args: ['exec', 'node', '-e', 'console.log("ran")'], cwd: second, env: env(second) })
        assert.strictEqual(spawned.exitCode, 0, spawned.stderr)
        assert.strictEqual(spawned.stdout.trim(), 'ran', `pnpm exec reinstalled before running: ${spawned.stdout}`)
      }),
    // Two real worker runs (one `pnpm install` on a dependency-free scratch workspace) and one `pnpm exec`.
    60_000,
  )
})
