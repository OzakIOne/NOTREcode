import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { makeNodeHttpServer } from '@notrecode/transport'
import { Effect, FileSystem, Layer, Option, Path } from 'effect'
import * as Digest from 'effect/crypto/Digest'
import { FetchHttpClient, HttpServer, HttpServerRequest, HttpServerResponse } from 'effect/http'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import * as TestConsole from 'effect/testing/TestConsole'
import {
  BuiltinSourceChanged,
  BuiltinSourceInvalid,
  BuiltinSourceUnavailable,
  builtinSourcesText,
  fetchBuiltinSource,
  readBuiltinSource,
  releaseBuiltinSource,
  type BuiltinSourceEntry,
} from '../src/builtin-source.ts'

/** A real file system, a real git, and the digest the writer hashes with (`NodeServices.layer` carries no crypto). */
const platform = Layer.mergeAll(NodeServices.layer, Digest.layerWebCrypto)

const inspect = { package: '@notrecode/inspect', directory: 'plugins/inspect' }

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

/**
 * A scratch checkout holding `files` in one commit, and that commit: the index a build writes reads the files of a
 * commit, so every test starts from a real repository (`force` commits what a `.gitignore` of somebody's machine would
 * otherwise leave out).
 */
const checkout = (files: Readonly<Record<string, string>>, options: { readonly force?: boolean } = {}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-sources-' }))
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const git = (...args: ReadonlyArray<string>) =>
      spawner.string(
        ChildProcess.make('git', ['-C', root, '-c', 'user.name=Ada', '-c', 'user.email=ada@example.invalid', '-c', 'commit.gpgsign=false', ...args]),
      )
    yield* write(root, files)
    yield* git('init', '--quiet', '--initial-branch=main')
    yield* git('add', ...(options.force === true ? ['--force', '.'] : ['.']))
    yield* git('commit', '--quiet', '-m', 'one')
    const commit = (yield* git('rev-parse', 'HEAD')).trim()

    return { root, commit, git }
  })

describe('the index of the built-in source a build came from', () => {
  it.effect('answers a package with the files its folder holds at the commit, their hashes and the commit', () =>
    Effect.gen(function* () {
      const { root, commit } = yield* checkout({
        'plugins/inspect/package.json': '{"name":"@notrecode/inspect","version":"1.2.3"}',
        'plugins/inspect/src/index.ts': 'export const inspect = 1\n',
        'plugins/inspect/ui/panel.ts': 'export const panel = 2\n',
      })
      const text = Option.getOrThrow(yield* builtinSourcesText({ root, sourceCommit: commit, packages: [inspect] }))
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
      const { root, commit } = yield* checkout({ 'plugins/inspect/package.json': '{"name":"@notrecode/inspect","version":"1.2.3"}' })
      const text = Option.getOrThrow(yield* builtinSourcesText({ root, sourceCommit: commit, packages: [inspect] }))

      assert.deepStrictEqual(yield* readBuiltinSource({ text, package: '@notrecode/goals' }), Option.none())
    }).pipe(Effect.scoped, Effect.provide(platform)),
  )

  it.effect('leaves out what the draft copy leaves out, under a skipped folder', () =>
    Effect.gen(function* () {
      const { root, commit } = yield* checkout(
        {
          'plugins/inspect/package.json': '{"name":"@notrecode/inspect","version":"1.2.3"}',
          'plugins/inspect/node_modules/left/package.json': '{"name":"left"}',
          'plugins/inspect/.DS_Store': 'junk',
        },
        { force: true },
      )
      const text = Option.getOrThrow(yield* builtinSourcesText({ root, sourceCommit: commit, packages: [inspect] }))
      const entry = Option.getOrThrow(yield* readBuiltinSource({ text, package: '@notrecode/inspect' }))

      assert.deepStrictEqual(
        entry.files.map(file => file.path),
        ['package.json'],
      )
    }).pipe(Effect.scoped, Effect.provide(platform)),
  )

  it.effect('does not list a file the commit does not hold, and writes the rest', () =>
    Effect.gen(function* () {
      const { root, commit } = yield* checkout({
        'plugins/inspect/package.json': '{"name":"@notrecode/inspect","version":"1.2.3"}',
        'plugins/inspect/src/index.ts': 'export const inspect = 1\n',
      })
      // Written after the commit: a fetch of the commit cannot answer it, so an index that named it would be a lie.
      yield* write(root, { 'plugins/inspect/src/local.ts': 'export const local = 3\n' })
      const text = Option.getOrThrow(yield* builtinSourcesText({ root, sourceCommit: commit, packages: [inspect] }))
      const entry = Option.getOrThrow(yield* readBuiltinSource({ text, package: '@notrecode/inspect' }))

      assert.deepStrictEqual(
        entry.files.map(file => file.path),
        ['package.json', 'src/index.ts'],
      )
    }).pipe(Effect.scoped, Effect.provide(platform)),
  )

  it.effect('gives a file another hash once its content changes at a new commit', () =>
    Effect.gen(function* () {
      const { root, git } = yield* checkout({ 'plugins/inspect/package.json': '{"name":"@notrecode/inspect","version":"1.2.3"}' })
      /** The index of the package at the commit the checkout is on now. */
      const entryAtHead = Effect.gen(function* () {
        const text = Option.getOrThrow(yield* builtinSourcesText({ root, sourceCommit: (yield* git('rev-parse', 'HEAD')).trim(), packages: [inspect] }))

        return Option.getOrThrow(yield* readBuiltinSource({ text, package: inspect.package }))
      })
      const before = yield* entryAtHead
      yield* write(root, { 'plugins/inspect/package.json': '{"name":"@notrecode/inspect","version":"1.2.4"}' })
      yield* git('add', '.')
      yield* git('commit', '--quiet', '-m', 'two')
      const after = yield* entryAtHead

      assert.deepStrictEqual(after.version, '1.2.4')
      assert.notStrictEqual(after.files[0]?.sha256, before.files[0]?.sha256)
    }).pipe(Effect.scoped, Effect.provide(platform)),
  )

  it.effect('writes no index for a checkout that moved past the commit, and says why in one line', () =>
    Effect.gen(function* () {
      const { root, commit } = yield* checkout({ 'plugins/inspect/package.json': '{"name":"@notrecode/inspect","version":"1.2.3"}' })
      // Typed by hand and not committed: the file the build would hash is not the file the commit holds.
      yield* write(root, { 'plugins/inspect/package.json': '{"name":"@notrecode/inspect","version":"9.9.9"}' })

      assert.deepStrictEqual(yield* builtinSourcesText({ root, sourceCommit: commit, packages: [inspect] }), Option.none())
      const said = yield* TestConsole.logLines
      assert.strictEqual(said.length, 1)
      assert.include(said[0], 'builtin-sources.json')
      assert.include(said[0], 'plugins/inspect')
      assert.include(said[0], 'uncommitted changes')
    }).pipe(Effect.scoped, Effect.provide(platform)),
  )

  it.effect('refuses an index that is not the one a release writes, and names how to rebuild it', () =>
    Effect.gen(function* () {
      const refusals = yield* Effect.forEach(
        [
          // What a bundle written before this index looks like: no envelope at all.
          '{"format":"notrecode.builtin-sources"}',
          // A format this reader does not know, in an otherwise complete index.
          `{"format":"notrecode.builtin-sources.v2","version":1,"sourceCommit":"${'f'.repeat(40)}","packages":{}}`,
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

describe('fetching a built-in package at the commit a release was built from', () => {
  const commit = 'c'.repeat(40)
  /** What the fixture repository answers: the files of the package, at the commit, under the package's folder. */
  const repository = (files: Readonly<Record<string, string>>, options: { readonly without?: string } = {}) =>
    Effect.gen(function* () {
      const server = yield* makeNodeHttpServer({ port: 0, host: '127.0.0.1' })
      const urlOf = (file: string) => `/${commit}/${inspect.directory}/${file}`
      yield* server.serve(
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest
          const asked = Object.keys(files).find(file => urlOf(file) === decodeURIComponent(request.url))
          const text = asked === undefined || asked === options.without ? undefined : files[asked]

          // A file the commit does not hold is a 404, as a raw-file host answers one.
          return text === undefined ? HttpServerResponse.text('not found', { status: 404 }) : HttpServerResponse.text(text)
        }),
      )

      return `${HttpServer.formatAddress(server.address)}/{commit}/{path}`
    })

  /** The index entry of the package whose files are `files`: the hashes a build would have written for them. */
  const entryOf = (files: Readonly<Record<string, string>>) =>
    Effect.gen(function* () {
      const digest = yield* Digest.Digest
      const listed = yield* Effect.forEach(
        Object.entries(files),
        ([file, text]) => Effect.map(digest.digestHex(Digest.sha256, new TextEncoder().encode(text)), sha256 => ({ path: file, sha256 })),
        { concurrency: 8 },
      )

      return {
        sourceCommit: commit,
        package: inspect.package,
        directory: inspect.directory,
        version: '1.2.3',
        ids: [inspect.package.replace('@notrecode/', '')],
        files: listed,
      } satisfies BuiltinSourceEntry
    })

  const files = {
    'package.json': '{"name":"@notrecode/inspect","version":"1.2.3"}',
    'src/index.ts': 'export const inspect = 1\n',
  }

  /** A folder a fetch writes into, and what it holds afterwards. */
  const into = Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const folder = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-fetched-' })

    return {
      folder,
      held: fs.readDirectoryEntries(folder).pipe(
        Effect.map(entries => entries.length),
        Effect.orElseSucceed(() => 0),
      ),
      read: (file: string) => fs.readFileString(path.join(folder, file)),
    }
  })

  const platform = Layer.mergeAll(NodeServices.layer, Digest.layerWebCrypto, FetchHttpClient.layer)

  it.live('writes the files the index lists into the draft folder, and the span counts them without their content', () =>
    Effect.gen(function* () {
      const url = yield* repository(files)
      const entry = yield* entryOf(files)
      const draft = yield* into
      const fetched = yield* fetchBuiltinSource({ plugin: 'inspect', entry, url, into: draft.folder })
      const bytes = Object.values(files).reduce((total, text) => total + new TextEncoder().encode(text).length, 0)

      assert.deepStrictEqual(fetched, { files: 2, bytes })
      assert.strictEqual(yield* draft.read('src/index.ts'), files['src/index.ts'])
      assert.strictEqual(yield* draft.read('package.json'), files['package.json'])
      assert.strictEqual(yield* draft.held, 2)
    }).pipe(Effect.scoped, Effect.provide(platform)),
  )

  it.live('refuses a file whose hash differs, and keeps nothing', () =>
    Effect.gen(function* () {
      const url = yield* repository({ ...files, 'src/index.ts': 'export const inspect = 99\n' })
      const entry = yield* entryOf(files)
      const draft = yield* into
      const failure = yield* Effect.flip(fetchBuiltinSource({ plugin: 'inspect', entry, url, into: draft.folder }))

      assert.instanceOf(failure, BuiltinSourceChanged)
      assert.include(failure.message, 'src/index.ts')
      assert.strictEqual(yield* draft.held, 0)
    }).pipe(Effect.scoped, Effect.provide(platform)),
  )

  it.live('refuses a file the commit does not hold, and keeps nothing', () =>
    Effect.gen(function* () {
      const url = yield* repository(files, { without: 'package.json' })
      const entry = yield* entryOf(files)
      const draft = yield* into
      const failure = yield* Effect.flip(fetchBuiltinSource({ plugin: 'inspect', entry, url, into: draft.folder }))

      assert.instanceOf(failure, BuiltinSourceChanged)
      assert.include(failure.message, 'package.json')
      assert.include(failure.message, commit.slice(0, 12))
      assert.strictEqual(yield* draft.held, 0)
    }).pipe(Effect.scoped, Effect.provide(platform)),
  )

  it.live('refuses with the next step when nothing answers, and keeps nothing', () =>
    Effect.gen(function* () {
      // A port this machine has nothing on: what an offline machine or a mirror that is down answers.
      const entry = yield* entryOf(files)
      const draft = yield* into
      const failure = yield* Effect.flip(fetchBuiltinSource({ plugin: 'inspect', entry, url: 'http://127.0.0.1:1/{commit}/{path}', into: draft.folder }))

      assert.instanceOf(failure, BuiltinSourceUnavailable)
      assert.include(failure.hint, 'notre plugins edit start inspect')
      assert.include(failure.hint, 'source checkout')
      assert.strictEqual(yield* draft.held, 0)
    }).pipe(Effect.scoped, Effect.provide(platform)),
  )

  it.effect('refuses a build with no index, and names how to get one', () =>
    Effect.gen(function* () {
      // A run from sources carries no index: it holds the files themselves, so a release must be installed instead.
      globalThis.NOTRE_BUILTIN_SOURCES = undefined
      const failure = yield* Effect.flip(releaseBuiltinSource({ plugin: 'inspect' }))

      assert.instanceOf(failure, BuiltinSourceUnavailable)
      assert.include(failure.hint, 'notre plugins edit start inspect')
      assert.include(failure.hint, 'notre update')
    }).pipe(Effect.provide(platform)),
  )

  it.effect('answers the index entry this build carries, for a package it lists and none it does not', () =>
    Effect.gen(function* () {
      const entry = yield* entryOf(files)
      // What a release's bundle carries, defined by `apps/cli/build.ts`: the same text `builtin-sources.json` holds.
      globalThis.NOTRE_BUILTIN_SOURCES = JSON.stringify({
        format: 'notrecode.builtin-sources',
        version: 1,
        sourceCommit: commit,
        packages: { [inspect.package]: entry },
      })
      try {
        assert.deepStrictEqual(yield* releaseBuiltinSource({ plugin: 'inspect' }), entry)
        const missing = yield* Effect.flip(releaseBuiltinSource({ plugin: 'goals' }))
        assert.instanceOf(missing, BuiltinSourceUnavailable)
        assert.include(missing.message, 'does not carry')
      } finally {
        globalThis.NOTRE_BUILTIN_SOURCES = undefined
      }
    }).pipe(Effect.provide(platform)),
  )
})
