import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { runChild } from '@maocode/kernel-test/child'
import { Effect, FileSystem, Path } from 'effect'

const root = new URL('../../../', import.meta.url)

/**
 * `NOTRECODE_BOOT_TRACE=1` is the only thing that makes a boot write its phase table, and it goes to stderr so a command's
 * stdout stays what it was. On a command that boots no runtime (`--help`) the table holds the boundaries and no plugin
 * row: the trace measures the boot, it does not add one.
 */
describe('the opt-in boot phase table', () => {
  it.live(
    'appears on stderr only with NOTRECODE_BOOT_TRACE=1',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const project = yield* path.fromFileUrl(root)
          const scratch = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-boot-trace-' })
          const dist = path.join(scratch, 'dist')
          const built = yield* runChild({
            command: 'node',
            args: [path.join(project, 'apps/cli/build.ts'), '--no-binaries', '--no-web', '--out-dir', dist],
            cwd: project,
            env: {},
          })
          assert.strictEqual(built.exitCode, 0, built.stderr)

          const home = path.join(scratch, 'home')
          const work = path.join(scratch, 'project')
          yield* fs.makeDirectory(home)
          yield* fs.makeDirectory(work)
          const mao = (args: ReadonlyArray<string>, extra: Record<string, string> = {}) =>
            runChild({
              command: 'node',
              args: [path.join(dist, 'mao.mjs'), ...args],
              cwd: work,
              env: { NOTRECODE_HOME: home, NOTRECODE_PROJECT: work, NOTRECODE_SHARED_SERVER: 'off', ...extra },
            })

          const quiet = yield* mao(['status'])
          assert.strictEqual(quiet.exitCode, 0, quiet.stderr)
          assert.notInclude(quiet.stderr, 'mao boot phases', 'without the variable, a boot writes no table')
          assert.notInclude(quiet.stdout, 'mao boot phases', 'the table never reaches stdout')

          const traced = yield* mao(['status'], { NOTRECODE_BOOT_TRACE: '1' })
          assert.strictEqual(traced.exitCode, 0, traced.stderr)
          assert.include(traced.stderr, 'mao boot phases (ms) · NOTRECODE_BOOT_TRACE=1')
          for (const phase of [
            'pre-runtime',
            'cli boot',
            'config decode',
            'plugin resolution',
            'registry build',
            'DB open/migrate',
            'command dispatch',
            'total',
          ])
            assert.include(traced.stderr, phase, `${phase} is a row of the table`)
          // Each plugin's setup is its own row, named by the plugin.
          assert.match(traced.stderr, / {2}plugin setup +\d+\.\d {2}threads\b/u)
          // So is each built-in entry's resolve (config decode and import), named by the entry.
          assert.match(traced.stderr, / {2}plugin resolve +\d+\.\d {2}threads\b/u)

          const help = yield* mao(['--help'], { NOTRECODE_BOOT_TRACE: '1' })
          assert.strictEqual(help.exitCode, 0, help.stderr)
          assert.include(help.stderr, 'pre-runtime')
          assert.notInclude(help.stderr, 'plugin setup', 'help boots no runtime, so no plugin set up')
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
    // One CLI build and three bundle runs.
    120_000,
  )
})
