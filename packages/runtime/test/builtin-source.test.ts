import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Layer, Option, Path } from 'effect'
import * as Digest from 'effect/crypto/Digest'
import { BuiltinSourceInvalid, builtinSourcesText, readBuiltinSource, type BuiltinSourceEntry } from '../src/builtin-source.ts'

/** A real file system, and the digest the writer hashes with (`NodeServices.layer` carries no crypto). */
const platform = Layer.mergeAll(NodeServices.layer, Digest.layerWebCrypto)

const inspect = { package: '@notrecode/inspect', directory: 'plugins/inspect' }
const commit = 'f'.repeat(40)

/** The files of a scratch checkout, each written where its path says. */
const write = (root: string, files: Readonly<Record<string, string>>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    for (const [file, text] of Object.entries(files)) {
      yield* fs.makeDirectory(path.dirname(path.join(root, file)), { recursive: true })
      yield* fs.writeFileString(path.join(root, file), text)
    }
  })

/** A scratch checkout holding `files`, removed at the end of the test. */
const checkout = (files: Readonly<Record<string, string>>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const root = yield* fs.makeTempDirectoryScoped()
    yield* write(root, files)

    return root
  })

describe('the index of the built-in source a build came from', () => {
  it.effect('answers a package with the files of its folder, their hashes and the commit', () =>
    Effect.gen(function* () {
      const root = yield* checkout({
        'plugins/inspect/package.json': '{"name":"@notrecode/inspect","version":"1.2.3"}',
        'plugins/inspect/src/index.ts': 'export const inspect = 1\n',
        'plugins/inspect/ui/panel.ts': 'export const panel = 2\n',
      })
      const text = yield* builtinSourcesText({ root, sourceCommit: commit, packages: [inspect] })
      const entry: BuiltinSourceEntry = Option.getOrThrow(yield* readBuiltinSource({ text, package: '@notrecode/inspect' }))
      const digest = yield* Digest.Digest
      const panel = yield* digest.digestHex(Digest.sha256, new TextEncoder().encode('export const panel = 2\n'))

      assert.deepStrictEqual(entry.sourceCommit, commit)
      assert.deepStrictEqual(entry.directory, 'plugins/inspect')
      assert.deepStrictEqual(entry.version, '1.2.3')
      assert.deepStrictEqual(
        entry.files.map(file => file.path),
        ['package.json', 'src/index.ts', 'ui/panel.ts'],
      )
      assert.deepStrictEqual(entry.files.at(-1)?.sha256, panel)
    }).pipe(Effect.scoped, Effect.provide(platform)),
  )

  it.effect('answers none for a package the build did not ship', () =>
    Effect.gen(function* () {
      const root = yield* checkout({ 'plugins/inspect/package.json': '{"name":"@notrecode/inspect","version":"1.2.3"}' })
      const text = yield* builtinSourcesText({ root, sourceCommit: commit, packages: [inspect] })

      assert.deepStrictEqual(yield* readBuiltinSource({ text, package: '@notrecode/goals' }), Option.none())
    }).pipe(Effect.scoped, Effect.provide(platform)),
  )

  it.effect('leaves out what the draft copy leaves out, under a skipped folder', () =>
    Effect.gen(function* () {
      const root = yield* checkout({
        'plugins/inspect/package.json': '{"name":"@notrecode/inspect","version":"1.2.3"}',
        'plugins/inspect/node_modules/left/package.json': '{"name":"left"}',
        'plugins/inspect/.git/HEAD': 'ref: refs/heads/main\n',
        'plugins/inspect/.DS_Store': 'junk',
      })
      const text = yield* builtinSourcesText({ root, sourceCommit: commit, packages: [inspect] })
      const entry = Option.getOrThrow(yield* readBuiltinSource({ text, package: '@notrecode/inspect' }))

      assert.deepStrictEqual(
        entry.files.map(file => file.path),
        ['package.json'],
      )
    }).pipe(Effect.scoped, Effect.provide(platform)),
  )

  it.effect('gives a file another hash once its content changes', () =>
    Effect.gen(function* () {
      const root = yield* checkout({ 'plugins/inspect/package.json': '{"name":"@notrecode/inspect","version":"1.2.3"}' })
      const entry = (text: string) => readBuiltinSource({ text, package: inspect.package })
      const before = Option.getOrThrow(yield* entry(yield* builtinSourcesText({ root, sourceCommit: commit, packages: [inspect] })))
      yield* write(root, { 'plugins/inspect/package.json': '{"name":"@notrecode/inspect","version":"1.2.4"}' })
      const after = Option.getOrThrow(yield* entry(yield* builtinSourcesText({ root, sourceCommit: commit, packages: [inspect] })))

      assert.deepStrictEqual(after.version, '1.2.4')
      assert.notStrictEqual(after.files[0]?.sha256, before.files[0]?.sha256)
    }).pipe(Effect.scoped, Effect.provide(platform)),
  )

  it.effect('refuses an index that is not the one a release writes, and names how to rebuild it', () =>
    Effect.gen(function* () {
      const refusals = yield* Effect.forEach(
        [
          // What a bundle written before this index looks like: no envelope at all.
          '{"format":"notrecode.builtin-sources"}',
          // A format this reader does not know, in an otherwise complete index.
          `{"format":"notrecode.builtin-sources.v2","version":1,"sourceCommit":"${commit}","packages":{}}`,
        ],
        text => Effect.flip(readBuiltinSource({ text, package: '@notrecode/inspect' })),
      )

      for (const failure of refusals) {
        assert.instanceOf(failure, BuiltinSourceInvalid)
        assert.include(failure.hint, 'node apps/cli/build.ts')
      }
    }).pipe(Effect.scoped, Effect.provide(platform)),
  )
})
