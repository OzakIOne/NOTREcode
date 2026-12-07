import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { layerNode } from '@maocode/host'
import { makeKernel } from '@maocode/kernel'
import { Effect, FileSystem, Layer, Path } from 'effect'
import { dshProfile } from '../src/contracts.ts'
import { dshCompatPlugin } from '../src/plugin.ts'

/**
 * `dsh.profile` reads a DSH profile and maps each row onto maocode. Where the `@dshfiles/<name>` packages live is the
 * person's choice (`dsh-compat.pluginsDir`), never a layout guessed from where the installation home sits: a checkout
 * beside it (`<home>/../dev/dshfiles/plugins/@dshfiles`) says nothing about this machine.
 *
 * What this pins: the operation refuses with a hint naming the command that sets the directory, even when a folder in
 * the old guessed shape exists; and the configured directory is the one it reads.
 */

const fixture = Effect.flatMap(Path.Path, path => path.fromFileUrl(new URL('./fixtures/dsh-policies', import.meta.url)))

const platform = Layer.mergeAll(NodeServices.layer, layerNode)

describe('dsh.profile reads only the configured @dshfiles directory', () => {
  it.live('without dsh-compat.pluginsDir it refuses, even when the old guessed checkout sits beside the home', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-dsh-profile-' })
      const home = path.join(root, 'home')
      yield* fs.makeDirectory(home, { recursive: true })
      // The exact shape the old default derived from the home: planted, so a guess would succeed.
      const guessed = path.join(root, 'dev', 'dshfiles', 'plugins', '@dshfiles', 'policies')
      yield* fs.makeDirectory(guessed, { recursive: true })
      yield* fs.writeFileString(path.join(guessed, 'package.json'), '{"name":"@dshfiles/policies","version":"1.0.0"}')

      const kernel = yield* makeKernel([dshCompatPlugin({ home })])
      const failure = yield* Effect.flip(kernel.invoke(dshProfile, { profile: yield* fixture }))

      assert.strictEqual(failure._tag, 'DshCompatError')
      assert.include(failure.message, 'needs the @dshfiles packages directory')
      assert.include(failure.hint, 'mao config set dsh-compat.pluginsDir')
      assert.notInclude(failure.hint, 'dev/dshfiles')
    }).pipe(Effect.scoped, Effect.provide(platform)),
  )

  it.live('a configured directory is what the rows are resolved against', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const home = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-dsh-home-' })
      const configured = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-dsh-plugins-' })

      const kernel = yield* makeKernel([dshCompatPlugin({ home, pluginsDir: configured })])
      const plan = yield* kernel.invoke(dshProfile, { profile: yield* fixture })

      const policies = plan.rows.find(row => row.package === '@dshfiles/policies')
      assert.isDefined(policies)
      assert.strictEqual(policies?.action, 'skip')
      assert.include(policies?.target ?? '', configured)
    }).pipe(Effect.scoped, Effect.provide(platform)),
  )
})
