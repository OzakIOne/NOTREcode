import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Scope, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

/**
 * The worker's own `node_modules` cache, run as the worker runs it. A cache build killed mid-`pnpm install` leaves its
 * temporary archive behind (`install.XXXXXXXX`), and nothing ever collected those, so a worker's cache grew by the size
 * of one partial tree per kill. `worker.sh` now prunes the stale ones under the lock it already holds — and only those:
 * the complete archive it hits, a partial a live build is still writing, anything under another name or another type,
 * and every path outside the owned cache stay exactly as they were.
 *
 * The test drives the real script twice: once on an empty cache (the miss that writes the complete tree), then again
 * with the debris a killed build leaves, so both sides of `dependencies.lock` are the production ones. The shard itself
 * is the scratch workspace's stub `vitest`, which prints its line, so "the shard still ran" is read from its output.
 */

const worker = new URL('../worker.sh', import.meta.url)

/**
 * The age the fixture sets on everything the prune must judge by age: long before the twelve hours `worker.sh` bounds a
 * partial with, and fixed rather than relative so the test sets timestamps instead of waiting.
 */
const staleDate = new Date('2020-01-01T00:00:00Z')

/** The stale partial seeded before the second run: old enough that no live build can own it. */
const stalePartial = 'install.a1b2c3d4'
/** A partial the second run itself is too early to own — the case the age bound exists for. */
const freshPartial = 'install.e5f6a7b8'
/** Yet another stale partial, in a directory the worker never owns: nothing may reach it. */
const externalPartial = 'install.f0e1d2c3'

const shardLine = '[scratch] the shard ran'

interface Ran {
  readonly stdout: string
  readonly stderr: string
  readonly exitCode: number
}

/** `worker.sh <project>` on a scratch workspace and a scratch cache home, as the harness runs it over SSH. */
const runWorker = (workspace: string, cacheHome: string) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const script = yield* path.fromFileUrl(worker)
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const child = yield* spawner.spawn(
          ChildProcess.make('bash', [script, 'system'], {
            cwd: workspace,
            env: { ...process.env, XDG_CACHE_HOME: cacheHome, HOME: workspace, CI: '1' },
            extendEnv: true,
            stdin: 'ignore',
          }),
        )
        const [stdout, stderr, exitCode] = yield* Effect.all(
          [Stream.mkString(Stream.decodeText(child.stdout)), Stream.mkString(Stream.decodeText(child.stderr)), child.exitCode],
          { concurrency: 'unbounded' },
        )

        return { stdout, stderr, exitCode: Number(exitCode) } satisfies Ran
      }),
    )
  })

/**
 * Ages a symlink itself. `utimes` follows a link to its target, and only the link's own timestamp decides whether a
 * prune may take it, so the fixture sets it with `touch -h` — the same fixed past date as `staleDate`.
 */
const staleLink = (link: string) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const child = yield* spawner.spawn(ChildProcess.make('touch', ['-h', '-t', '202001010000', link]))
    const exitCode = yield* child.exitCode
    assert.strictEqual(Number(exitCode), 0, `the stale symlink timestamp was not set: ${link}`)
  })

/**
 * The workspace a shard runs in: only what `worker.sh` reads before it execs the shard — a lockfile, the workspace
 * manifest list and the shard command, which here is a stub that prints one line instead of running the suite.
 */
const scratchWorkspace = (root: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    yield* fs.makeDirectory(root, { recursive: true })
    yield* fs.writeFileString(path.join(root, 'pnpm-lock.yaml'), "lockfileVersion: '9.0'\n")
    yield* fs.writeFileString(path.join(root, 'pnpm-workspace.yaml'), 'packages:\n  - .\n')
    yield* fs.writeFileString(path.join(root, 'package.json'), '{"name":"notrecode-test-remote-scratch","version":"0.0.0"}\n')
    // The shard: the last thing `worker.sh` execs, and the line that proves the cache work did not stand in its way.
    yield* fs.makeDirectory(path.join(root, 'node_modules', 'vitest'), { recursive: true })
    yield* fs.writeFileString(path.join(root, 'node_modules', 'vitest', 'vitest.mjs'), `console.log('${shardLine}')\n`)
    // The keep-awake argv: this machine's host tool is none, so the shard runs directly.
    yield* fs.makeDirectory(path.join(root, 'tooling', 'test-remote'), { recursive: true })
    yield* fs.writeFileString(path.join(root, 'tooling', 'test-remote', 'worker.ts'), '// scratch fixture: a host with no sleep inhibitor\n')
    // A hit re-roots pnpm's workspace state; workspace-state.system.test.ts covers that step, here it passes through.
    yield* fs.writeFileString(path.join(root, 'tooling', 'test-remote', 'workspace-state.ts'), 'process.stdin.pipe(process.stdout)\n')

    return root
  })

/** One entry of the cache directory, as the assertions compare them. */
const listing = (cache: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const entries = yield* fs.readDirectory(cache)

    return [...entries].sort()
  })

const live = (name: string, body: () => Effect.Effect<void, unknown, Scope.Scope | NodeServices.NodeServices>, timeout: number) =>
  it.live(name, () => Effect.scoped(Effect.provide(body(), NodeServices.layer)), timeout)

describe('a worker cache after a killed build', () => {
  live(
    'prunes stale incomplete archives without touching complete or live data',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-worker-cache-' })
        const cacheHome = path.join(root, 'cache-home')
        const cache = path.join(cacheHome, 'notrecode', 'test-remote')
        const workspace = yield* scratchWorkspace(path.join(root, 'workspace'))
        // The cache's own parent: the directory a prune would reach by widening `$cache` by one path segment.
        const elsewhere = path.join(cacheHome, 'notrecode', 'elsewhere')
        yield* fs.makeDirectory(elsewhere, { recursive: true })

        // The first run is a miss: it installs, writes the complete archive under the lock, and runs the shard.
        const miss = yield* runWorker(workspace, cacheHome)
        assert.strictEqual(miss.exitCode, 0, `the first run failed: ${miss.stderr}`)
        assert.include(miss.stdout, 'node_modules cache miss')
        assert.include(miss.stdout, shardLine, 'the shard ran on a cache miss')
        const archives = (yield* fs.readDirectory(cache)).filter(entry => /^modules-[0-9a-f]{64}\.tar$/.test(entry))
        assert.lengthOf(archives, 1, `one complete archive: ${archives.join(', ')}`)
        const archive = path.join(cache, archives[0] ?? '')
        const completeBefore = yield* fs.readFile(archive)
        const completeMtime = (yield* fs.stat(archive)).mtime

        // What a killed build leaves: two stale partials (one owned, one not), a partial a live build could still own,
        // names that only look like a partial, a symlink, a directory, and the store the archive was built from.
        const staleExternal = path.join(elsewhere, externalPartial)
        yield* fs.writeFileString(path.join(cache, stalePartial), 'a killed build left this\n')
        yield* fs.utimes(path.join(cache, stalePartial), staleDate, staleDate)
        yield* fs.writeFileString(path.join(cache, freshPartial), 'a build is writing this\n')
        yield* fs.writeFileString(path.join(cache, 'install.abc'), 'not a partial name\n')
        yield* fs.utimes(path.join(cache, 'install.abc'), staleDate, staleDate)
        yield* fs.writeFileString(path.join(cache, 'install.a1b2c3d4e5'), 'one hex digit too many\n')
        yield* fs.utimes(path.join(cache, 'install.a1b2c3d4e5'), staleDate, staleDate)
        yield* fs.writeFileString(staleExternal, 'a partial in a directory this worker does not own\n')
        yield* fs.utimes(staleExternal, staleDate, staleDate)
        const linkTarget = path.join(elsewhere, 'prune-me-nothing-else')
        yield* fs.writeFileString(linkTarget, 'the target a stale-looking symlink points at\n')
        const link = path.join(cache, 'install.99999999')
        yield* fs.symlink(linkTarget, link)
        yield* staleLink(link)
        yield* fs.makeDirectory(path.join(cache, 'install.dddddddd'), { recursive: true })
        yield* fs.utimes(path.join(cache, 'install.dddddddd'), staleDate, staleDate)
        const seeded = yield* listing(cache)

        // The second run is a hit: the lock is taken again, the debris is judged, and the shard still runs.
        const hit = yield* runWorker(workspace, cacheHome)
        assert.strictEqual(hit.exitCode, 0, `the second run failed: ${hit.stderr}`)
        assert.include(hit.stdout, 'node_modules cache hit')
        assert.include(hit.stdout, shardLine, 'pruning the cache did not stand between the lock and the shard')

        // Exactly one entry went: the stale partial, and only it.
        const after = yield* listing(cache)
        assert.deepEqual(
          after,
          seeded.filter(entry => entry !== stalePartial),
          'the stale partial is the only entry the prune removed',
        )
        assert.notInclude(after, stalePartial)
        assert.include(after, freshPartial, 'a partial a live build may still own stays')
        assert.include(after, 'install.abc', 'a shorter name is not a partial')
        assert.include(after, 'install.a1b2c3d4e5', 'a longer name is not a partial')
        assert.include(after, 'install.dddddddd', 'a directory is not a partial')

        // The complete archive it hit is untouched: same bytes, same mtime, no rebuild.
        assert.deepEqual(yield* fs.readFile(archive), completeBefore, 'the complete archive was not rewritten')
        assert.deepEqual((yield* fs.stat(archive)).mtime, completeMtime, 'the complete archive was not retouched')
        assert.include(after, 'store', 'the store the archive was built from is still there')

        // The symlink is a link, and its target and the cache outside this one are untouched.
        assert.strictEqual(yield* fs.readLink(path.join(cache, 'install.99999999')), linkTarget, 'the symlink is still a symlink')
        assert.strictEqual(yield* fs.readFileString(linkTarget), 'the target a stale-looking symlink points at\n', 'the prune followed no symlink')
        assert.strictEqual(
          yield* fs.readFileString(staleExternal),
          'a partial in a directory this worker does not own\n',
          'no path outside the owned cache is pruned',
        )
        assert.deepEqual(
          (yield* fs.readDirectory(elsewhere)).sort(),
          [externalPartial, 'prune-me-nothing-else'],
          'the directory next to the cache is untouched',
        )
      }),
    // Two real worker runs, each with a real `pnpm install` on a dependency-free scratch workspace.
    30_000,
  )
})
