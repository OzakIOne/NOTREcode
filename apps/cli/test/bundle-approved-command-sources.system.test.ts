import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { runNotre, servedBundle } from '@notrecode/cli-testing/served'
import { Effect, FileSystem, Path, Schema } from 'effect'

/**
 * The sources the approval setup builds from, as the built app resolves them: `notre approved-command status --json` answers
 * the folder its plugin resolved, from the bundle, and the files it needs are checked there. A test that only lists the
 * copied files would not prove the plugin finds them (plugins/approved-command/src/programs.ts). Reads only: nothing is
 * prepared, built or connected to, and the scratch home is the one `runNotre` gives.
 */

const StatusReport = Schema.fromJsonString(
  Schema.Struct({
    sources: Schema.String,
    missing: Schema.Array(Schema.Struct({ part: Schema.String })),
  }),
)

const required = ['mac/main.swift', 'mac/build.sh', 'native/go.mod', 'native/systemd', 'install/install.sh', 'install/remove.sh']
const executable = ['mac/build.sh', 'install/install.sh', 'install/remove.sh']

/** Every path under `folder`, relative, with `/` between the parts. */
const filesUnder = (folder: string, relative = ''): Effect.Effect<ReadonlyArray<string>, unknown, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const names = yield* fs.readDirectory(path.join(folder, relative))
    const nested = yield* Effect.forEach(names, name => {
      const rel = relative === '' ? name : `${relative}/${name}`
      return fs.stat(path.join(folder, rel)).pipe(Effect.flatMap(info => (info.type === 'Directory' ? filesUnder(folder, rel) : Effect.succeed([rel]))))
    })

    return nested.flat()
  })

describe('the built app carries the sources the approval setup builds from', () => {
  it.live(
    'resolves them beside the bundle, with every file it needs and no test',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const bundle = yield* servedBundle
          const home = yield* fs.makeTempDirectoryScoped({ prefix: 'approved-command-sources-' })

          // A built-in plugin starts disabled in a new home, so the scratch home enables it first (its own config only).
          const enabled = yield* runNotre({
            bundle: path.join(bundle, 'notre.mjs'),
            home,
            cwd: home,
            args: ['plugins', 'enable', 'approved-command'],
          })
          assert.strictEqual(enabled.code, 0, enabled.stderr)

          const run = yield* runNotre({
            bundle: path.join(bundle, 'notre.mjs'),
            home,
            cwd: home,
            args: ['approved-command', 'status', '--json'],
          })
          assert.strictEqual(run.code, 0, run.stderr)
          const report = yield* Schema.decodeUnknownEffect(StatusReport)(run.stdout)

          // The folder is the one beside the bundle, not somewhere in the checkout: the built app resolved it.
          assert.strictEqual(report.sources, path.join(bundle, 'approved-command'))
          assert.notInclude(
            report.missing.map(row => row.part),
            'sources',
          )
          for (const file of required) assert.isTrue(yield* fs.exists(path.join(report.sources, file)), file)
          for (const file of executable) assert.isTrue(((yield* fs.stat(path.join(report.sources, file))).mode & 0o111) !== 0, `${file} is executable`)

          const shipped = yield* filesUnder(report.sources)
          assert.deepStrictEqual(
            shipped.filter(file => file.split('/').includes('test') || file.endsWith('_test.go')),
            [],
          )
        }).pipe(Effect.provide(NodeServices.layer)),
      ),
    420_000,
  )
})
