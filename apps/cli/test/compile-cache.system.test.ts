import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { runChild } from '@maocode/kernel-test/child'
import { Effect, FileSystem, Path } from 'effect'

const root = new URL('../../../', import.meta.url)

/**
 * From a source checkout Node strips TypeScript (amaro, wasm) and compiles every module on every run, which is most of
 * what a `mao` start spends there: 678 ms of strip in a `threads list`, 1 180 ms in a `mao tui`. Node's module compile
 * cache keeps the compiled bytes on disk keyed by each file's content hash, so it drops the strip and most of the compile
 * and an edited file recompiles.
 *
 * A source run enables it (`main.ts`, before it loads any chunk) under its own `source` key, and a shipped bundle enables
 * it under the build id `apps/cli/build.ts` stamps into it, so an update starts from an empty directory and the previous
 * build's entries are the ones a run deletes. A first-ever run is unchanged: it writes the cache it will read.
 */
describe('a run’s compile cache', () => {
  it.live(
    'a source run fills <home>/cache/node-compile/source and names it in the boot trace, and a stamped build fills its own build',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const project = yield* path.fromFileUrl(root)
          const scratch = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-compile-cache-' })
          const main = path.join(project, 'apps/cli/src/main.ts')
          const work = path.join(scratch, 'project')
          yield* fs.makeDirectory(work)

          /**
           * An entry that runs `main.ts` as the arguments given, the way a build's entry runs it: argv loses this file so
           * the entry still reads the run's own arguments, and the two variables Node reads before any JavaScript runs are
           * dropped, because a runner's `NODE_COMPILE_CACHE` would move the directory and any
           * `NODE_DISABLE_COMPILE_CACHE` (present at all, whatever its value) would disable the cache this test measures.
           * `build` is the stamp `apps/cli/build.ts` defines into the bundle; a source run has none.
           */
          const wrapper = (name: string, build?: string) =>
            Effect.map(
              fs.writeFileString(
                path.join(scratch, name),
                [
                  ...(build === undefined ? [] : [`globalThis.MAO_BUILD_ID = '${build}'`]),
                  'delete process.env.NODE_COMPILE_CACHE',
                  'delete process.env.NODE_DISABLE_COMPILE_CACHE',
                  'process.argv.splice(1, 1)',
                  'await import(process.argv[1])',
                  '',
                ].join('\n'),
              ),
              () => path.join(scratch, name),
            )
          const source = yield* wrapper('source.mjs')
          const stamped = yield* wrapper('stamped.mjs', 'compile-cache-test')
          const run = (entry: string, args: ReadonlyArray<string>, home: string, env: Record<string, string> = {}) =>
            runChild({
              command: 'node',
              args: [entry, main, ...args],
              cwd: work,
              env: { NOTRECODE_HOME: home, NOTRECODE_SHARED_SERVER: 'off', ...env },
            })

          // 1. A source run fills `<home>/cache/node-compile/source`, under the installation it ran on.
          const home = path.join(scratch, 'home')
          yield* fs.makeDirectory(home)
          const cache = path.join(home, 'cache', 'node-compile', 'source')
          const help = yield* run(source, ['--help'], home)
          assert.strictEqual(help.exitCode, 0, help.stderr)
          assert.include(help.stdout, 'mao help <group>', 'the run answered its help, so it loaded the CLI’s modules')
          assert.isTrue(yield* fs.exists(cache), `a source run wrote no compile cache at ${cache}`)
          // Node stores one directory per runtime and ABI under the configured one, with the cache files inside it: a
          // directory with no entry under it would cache nothing.
          const versions = yield* fs.readDirectory(cache)
          assert.isNotEmpty(versions, 'the compile cache directory holds no per-runtime directory')
          const entries = yield* Effect.forEach(versions, version => fs.readDirectory(path.join(cache, version)))
          assert.isNotEmpty(entries.flat(), `the compile cache holds no entry (${versions.join(', ')}): Node wrote nothing, so the next run strips again`)

          // 2. The boot trace names the directory the run enabled, so a startup number says which cache it read.
          const traced = yield* run(source, ['--help'], home, { NOTRECODE_BOOT_TRACE: '1' })
          assert.strictEqual(traced.exitCode, 0, traced.stderr)
          assert.include(traced.stderr, 'mao boot phases', 'the trace still prints its own table')
          const rows = traced.stderr.split('\n').filter(line => line.includes('compile cache'))
          assert.lengthOf(rows, 1, `the boot trace has no single compile cache row: ${JSON.stringify(rows)}`)
          assert.include(rows[0] ?? '', cache, `the compile cache row does not name ${cache}: ${rows[0]}`)
          assert.notInclude(traced.stdout, 'compile cache', 'the trace never reaches stdout')

          // 3. A stamped build fills `<home>/cache/node-compile/<build>`: an update starts from an empty directory, and
          //    the trace names the one this run read.
          const stampedHome = path.join(scratch, 'stamped-home')
          yield* fs.makeDirectory(stampedHome)
          const builtCache = path.join(stampedHome, 'cache', 'node-compile', 'compile-cache-test')
          const built = yield* run(stamped, ['--help'], stampedHome, { NOTRECODE_BOOT_TRACE: '1' })
          assert.strictEqual(built.exitCode, 0, built.stderr)
          assert.include(built.stdout, 'mao help <group>', 'the stamped entry ran the entry')
          assert.include(built.stderr, 'mao boot phases', 'the stamped run still traces its boot')
          assert.isTrue(yield* fs.exists(builtCache), `a stamped build wrote no compile cache at ${builtCache}`)
          const builtRows = built.stderr.split('\n').filter(line => line.includes('compile cache'))
          assert.lengthOf(builtRows, 1, `the boot trace has no single compile cache row: ${JSON.stringify(builtRows)}`)
          assert.include(builtRows[0] ?? '', builtCache, `the compile cache row does not name ${builtCache}: ${builtRows[0]}`)

          // 4. The next build's run deletes the previous build's directory and keeps the source run's, so one home holds
          //    one build's entries and a checkout that alternates source and bundle runs keeps both.
          const previous = path.join(stampedHome, 'cache', 'node-compile', '2v3w4x5y-0011aabb')
          yield* fs.makeDirectory(previous, { recursive: true })
          yield* fs.writeFileString(path.join(previous, 'stale.cache'), 'the previous build wrote this entry\n')
          const sourceCache = path.join(stampedHome, 'cache', 'node-compile', 'source')
          yield* fs.makeDirectory(sourceCache, { recursive: true })
          const after = yield* run(stamped, ['--help'], stampedHome, { NOTRECODE_BOOT_TRACE: '1' })
          assert.strictEqual(after.exitCode, 0, after.stderr)
          assert.isFalse(yield* fs.exists(previous), 'a run kept the previous build’s compile cache')
          assert.isTrue(yield* fs.exists(builtCache), 'a run deleted the compile cache it had just enabled')
          assert.isTrue(yield* fs.exists(sourceCache), 'a run deleted the source run’s compile cache')
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
    // Five runs of the whole CLI, one of them a source run.
    180_000,
  )
})
