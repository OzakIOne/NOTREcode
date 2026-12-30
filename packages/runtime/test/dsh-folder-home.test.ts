import { assert, describe, it } from '@effect/vitest'
import { Effect, Exit, FileSystem, Layer, Path } from 'effect'
import { local } from '../src/index.ts'
import { environment, platform, scratch } from './harness.ts'

/**
 * An installation that imported a DSH plugin before the DSH loader was removed still has its import folder,
 * `<home>/dsh-compat/<id>/`, with the plugin file in it. No package reads that folder any more, so the start must go on
 * and leave the folder as it was.
 */
describe('an installation with a DSH import folder and no DSH loader', () => {
  it.effect(
    'starts, and leaves the folder it does not read untouched',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const folder = path.join(dirs.home, 'dsh-compat', 'acme')
        yield* dirs.writeText(path.join(folder, 'acme.plugin.ts'), 'export default { id: "acme" }\n')
        yield* dirs.writeText(path.join(folder, 'dsh.json'), '{"id":"acme"}\n')
        const boot = yield* Effect.exit(Layer.build(local({ project: dirs.project }).pipe(Layer.provide(environment({ NOTRECODE_HOME: dirs.home }))))).pipe(
          Effect.scoped,
        )
        assert.isTrue(Exit.isSuccess(boot), `the start goes on: ${String(boot)}`)
        assert.strictEqual(yield* fs.readFileString(path.join(folder, 'dsh.json')), '{"id":"acme"}\n', 'the import folder is untouched')
      }).pipe(Effect.scoped, Effect.provide(platform)),
    // A full local boot takes 10-20 s on a loaded fleet host, so the default 10 s is too short for one boot.
    60_000,
  )
})
