import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { ApprovedCommandFailure } from '../src/contracts.ts'
import { prepareMachine as prepareTheMachine } from '../src/prepare.ts'
import { sourcesFolderOf } from '../src/programs.ts'
import { live, programsOf, scratch } from './harness.ts'

/**
 * Where the built app finds `mac/`, `native/` and `install/`: the plugin's own folder in a checkout, the folder beside the
 * bundle's `chunks/` (or beside its entry) in a build, and the folder beside a single-file binary. Real folders, no mocks.
 */
describe('the sources folder of the code that runs', () => {
  it.live(
    'is the plugin folder from a checkout',
    () =>
      live(
        Effect.gen(function* () {
          const dir = yield* scratch
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const plugin = dir.path('plugins/approved-command')
          yield* fs.makeDirectory(`${plugin}/src`, { recursive: true })
          yield* fs.makeDirectory(`${plugin}/mac`)

          const chosen = sourcesFolderOf({ modulePath: `${plugin}/src/plugin.ts`, execPath: dir.path('bin/notre'), path })

          assert.strictEqual(chosen, plugin)
          assert.isTrue(yield* fs.exists(`${chosen}/mac`))
        }),
      ),
    20_000,
  )

  it.live(
    'is the folder beside the bundle, from a chunk and from its entry',
    () =>
      live(
        Effect.gen(function* () {
          const dir = yield* scratch
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const dist = dir.path('dist')
          const shipped = `${dist}/approved-command`
          yield* fs.makeDirectory(`${dist}/chunks`, { recursive: true })
          yield* fs.makeDirectory(`${shipped}/mac`, { recursive: true })

          const fromChunk = sourcesFolderOf({ modulePath: `${dist}/chunks/approved-command-a1b2.mjs`, execPath: dir.path('bin/notre'), path })
          const fromEntry = sourcesFolderOf({ modulePath: `${dist}/notre-plugins.mjs`, execPath: dir.path('bin/notre'), path })

          assert.strictEqual(fromChunk, shipped)
          assert.strictEqual(fromEntry, shipped)
          assert.isTrue(yield* fs.exists(`${fromChunk}/mac`))
        }),
      ),
    20_000,
  )

  it.live(
    'is the folder beside a single-file binary, which has no code path on disk',
    () =>
      live(
        Effect.gen(function* () {
          const dir = yield* scratch
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          yield* fs.makeDirectory(dir.path('bin/approved-command/mac'), { recursive: true })

          const chosen = sourcesFolderOf({ modulePath: '/$bunfs/root/notre.mjs', execPath: dir.path('bin/notre'), path })

          assert.strictEqual(chosen, dir.path('bin/approved-command'))
          assert.isTrue(yield* fs.exists(`${chosen}/mac`))
        }),
      ),
    20_000,
  )

  it.live(
    'refuses to set a machine up when the folder has no sources, before anything is built or written',
    () =>
      live(
        Effect.gen(function* () {
          const dir = yield* scratch
          const fs = yield* FileSystem.FileSystem
          const absent = dir.path('nowhere/approved-command')
          const programs = programsOf(dir, { platform: 'darwin', sources: absent, data: dir.path('data') })

          const failed = yield* Effect.scoped(prepareTheMachine({ programs, machine: 'box', target: 'me@box', services: ['nginx.service'] })).pipe(Effect.flip)

          assert.instanceOf(failed, ApprovedCommandFailure)
          assert.include(failed.message, absent)
          assert.include(failed.message, 'mac')
          assert.include(failed.hint, 'approved-command')
          assert.include(failed.hint, 'source checkout')
          assert.isFalse(yield* fs.exists(programs.data))
        }),
      ),
    20_000,
  )
})
