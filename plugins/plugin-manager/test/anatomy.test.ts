import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { makeNodeHttpServer } from '@notrecode/transport'
import * as Digest from 'effect/crypto/Digest'
import { Effect, FileSystem, Layer, Path, Ref } from 'effect'
import { HttpServer, HttpServerRequest, HttpServerResponse } from 'effect/http'
import { pluginsAnatomy, pluginsDisable, pluginsEnable, pluginsImpact, pluginsInstall, pluginsList } from '../src/contracts.ts'
import { scratch, session, writeGreeter } from './harness.ts'

// Each test boots a runtime with the default built-ins: seconds, not milliseconds.
const boots = 30_000

describe('plugins.anatomy and plugins.impact', () => {
  it.live(
    'the anatomy of inbox lists the operations it serves, the slots it fills, what it needs and its area',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* session({
          home: dirs.home,
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            const anatomy = yield* kernel.invoke(pluginsAnatomy, { id: 'inbox' })
            assert.strictEqual(anatomy.area, 'general')
            assert.include(anatomy.operations, 'inbox.list')
            assert.deepInclude(
              anatomy.ui.map(each => ({ kind: each.kind, slot: each.slot })),
              { kind: 'slot', slot: 'thread.row.badges' },
            )
            assert.deepInclude(
              anatomy.requires.map(each => each.id),
              'threads',
            )
            assert.isTrue(
              anatomy.contributions.every(each => !anatomy.operations.includes(each.operation)),
              'contributions are to other plugins’ operations',
            )
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    boots,
  )

  // Owner ask (plans/work/plugin-source.md, work line pse3dsc4): an agent asked to change a plugin finds where its
  // source is instead of guessing, and where the guide that says how to write it is.
  it.live(
    'names the source folder and the author guide of a built-in, never an empty path',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* session({
          home: dirs.home,
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            const fs = yield* FileSystem.FileSystem
            const path = yield* Path.Path
            const anatomy = yield* kernel.invoke(pluginsAnatomy, { id: 'inbox' })
            assert.strictEqual(anatomy.source?.kind, 'builtin')
            const directory = anatomy.source?.directory ?? ''
            assert.isTrue(path.isAbsolute(directory), `a built-in names the folder of this checkout: ${directory}`)
            assert.match(directory, /\/plugins\/inbox$/u)
            assert.strictEqual(anatomy.source?.entry, 'src/plugin.ts')
            assert.isTrue(yield* fs.exists(path.join(directory, 'src', 'plugin.ts')), 'its entry file is in that folder')
            assert.strictEqual(anatomy.source?.note, null, 'a known folder needs no note')
            assert.match(anatomy.guide ?? '', /\/docs\/guide\/plugin-author\.md$/u)
            assert.isTrue(yield* fs.exists(anatomy.guide ?? ''), 'the guide it names is a file of this checkout')
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    boots,
  )

  it.live(
    'names the content folder of the version that runs for an installed plugin, with its entry file',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const path = yield* Path.Path
        const source = path.join(dirs.sources, 'greeter')
        yield* writeGreeter({ directory: source })
        yield* session({
          home: dirs.home,
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            const fs = yield* FileSystem.FileSystem
            yield* kernel.invoke(pluginsInstall, { source, grant: ['trusted'] })
            const anatomy = yield* kernel.invoke(pluginsAnatomy, { id: 'greeter' })
            assert.strictEqual(anatomy.source?.kind, 'installed')
            const directory = anatomy.source?.directory ?? ''
            assert.isTrue(directory.startsWith(path.join(dirs.home, 'plugins', 'greeter', 'content')), `the folder the running version came from: ${directory}`)
            assert.strictEqual(anatomy.source?.entry, 'src/greeter.ts')
            assert.isTrue(yield* fs.exists(path.join(directory, 'src', 'greeter.ts')), 'the entry file is in that folder')
            assert.match(anatomy.guide ?? '', /plugin-author\.md$/u)
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    boots,
  )

  it.live(
    'turning threads off previews inbox among the plugins it turns off, and plugins.list carries area and core',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* session({
          home: dirs.home,
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            const impact = yield* kernel.invoke(pluginsImpact, { id: 'threads' })
            assert.include(impact.turnsOff, 'inbox')
            assert.notInclude(impact.turnsOff, 'threads')
            assert.isFalse(impact.core)
            assert.isTrue(
              impact.ui.some(each => each.plugin === 'inbox'),
              'the inbox’s UI goes with it',
            )
            const manager = yield* kernel.invoke(pluginsImpact, { id: 'plugin-manager' })
            assert.isTrue(manager.core)
            const list = yield* kernel.invoke(pluginsList, {})
            const row = list.find(each => each.id === 'plugin-manager')
            assert.strictEqual(row?.area, 'plugins')
            assert.isTrue(row?.core)
            const refused = yield* Effect.flip(kernel.invoke(pluginsDisable, { id: 'threads' }))
            assert.include(refused.hint, 'notre plugins impact threads')
            assert.include(refused.hint, '--with-dependents')
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    boots,
  )

  it.live(
    'withDependents turns the plugins that need it off in one change, names them in enabling order, and they come back in that order',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        // The people built-ins load only on a home that shares (multiplayer M34): members and its dependents are on here.
        yield* fs.makeDirectory(dirs.home, { recursive: true })
        yield* fs.writeFileString(path.join(dirs.home, 'config.json'), JSON.stringify({ sharing: true }))
        yield* session({
          home: dirs.home,
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            const impact = yield* kernel.invoke(pluginsImpact, { id: 'members' })
            assert.include(impact.turnsOff, 'invites')
            const result = yield* kernel.invoke(pluginsDisable, { id: 'members', withDependents: true })
            assert.deepStrictEqual(result.turnedOff, ['members', ...impact.turnsOff])
            const statuses = new Map((yield* kernel.invoke(pluginsList, {})).map(each => [each.id, each.status]))
            for (const id of result.turnedOff ?? []) assert.strictEqual(statuses.get(id), 'disabled', `${id} is off`)
            for (const id of result.turnedOff ?? []) yield* kernel.invoke(pluginsEnable, { id })
            const back = new Map((yield* kernel.invoke(pluginsList, {})).map(each => [each.id, each.status]))
            for (const id of result.turnedOff ?? []) assert.notStrictEqual(back.get(id), 'disabled', `${id} is back on`)
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    boots,
  )
})

/**
 * A release ships a built-in's code and none of its files, so it records where they came from: the commit it was built
 * from, and the sha256 of every file of each built-in package (plans/work/plugin-source.md, step 3.5). `plugins.anatomy`
 * answers the folder they are fetched into, through the same index and the same checked fetch `plugins.edit.start`
 * drafts from — and only when it is asked to fetch: a read of a page or a list must not download, nor write a folder.
 * `ui-host` names no folder of this checkout, so its source can only be the release's.
 */
describe('plugins.anatomy on a release', () => {
  const commit = 'd'.repeat(40)
  /** The package's folder in the source repository, as the index records it. */
  const directory = 'packages/runtime-contracts'
  const files = {
    'package.json': '{"name":"@notrecode/ui-host","version":"2.0.0"}',
    'src/plugin.ts': 'export const uiHost = "the files this release was built from"\n',
  }

  /**
   * A fixture repository on a local port: the package's files at the commit, under its folder in the repository, and how
   * many requests it took — what says whether a read went to the network at all.
   */
  const repository = (served: Readonly<Record<string, string>>) =>
    Effect.gen(function* () {
      const server = yield* makeNodeHttpServer({ port: 0, host: '127.0.0.1' })
      const requests = yield* Ref.make(0)
      const urlOf = (file: string) => `/${commit}/${directory}/${file}`
      yield* server.serve(
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest
          yield* Ref.update(requests, count => count + 1)
          const asked = Object.keys(served).find(file => urlOf(file) === decodeURIComponent(request.url))
          const text = asked === undefined ? undefined : served[asked]

          return text === undefined ? HttpServerResponse.text('not found', { status: 404 }) : HttpServerResponse.text(text)
        }),
      )

      return { url: `${HttpServer.formatAddress(server.address)}/{commit}/{path}`, requests }
    })

  /** What the release's own folder for this plugin holds: the folder a read names, and nothing a half-fetch left. */
  const held = (parent: string) => Effect.flatMap(FileSystem.FileSystem, fs => fs.readDirectory(parent).pipe(Effect.orElseSucceed(() => [])))

  /** The hashes a build takes of what it ships: what a release's index says its commit holds. */
  const hashesOf = (served: Readonly<Record<string, string>>) =>
    Effect.gen(function* () {
      const digest = yield* Digest.Digest
      return yield* Effect.forEach(
        Object.entries(served),
        ([path, text]) => Effect.map(digest.digestHex(Digest.sha256, new TextEncoder().encode(text)), sha256 => ({ path, sha256 })),
        { concurrency: 8 },
      )
    })

  /**
   * A home that runs this release: the index the build defines into its bundle (`NOTRE_BUILTIN_SOURCES`) and the address
   * a setting names, both read as the manager is made, so both are written before the boot.
   */
  const release = (options: {
    readonly home: string
    readonly url: string
    readonly hashes: ReadonlyArray<{ readonly path: string; readonly sha256: string }>
  }) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      globalThis.NOTRE_BUILTIN_SOURCES = JSON.stringify({
        format: 'notrecode.builtin-sources',
        version: 1,
        sourceCommit: commit,
        packages: { '@notrecode/runtime-contracts': { directory, version: '2.0.0', ids: ['ui-host'], files: options.hashes } },
      })
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          globalThis.NOTRE_BUILTIN_SOURCES = undefined
        }),
      )
      yield* fs.makeDirectory(options.home, { recursive: true })
      yield* fs.writeFileString(
        path.join(options.home, 'config.json'),
        `${JSON.stringify({ plugins: { builtin: { 'plugin-manager': { config: { builtinSource: { url: options.url } } } } } })}\n`,
      )
    })

  const platform = Layer.merge(NodeServices.layer, Digest.layerWebCrypto)

  it.live(
    'a read does not download: without `fetchSource` it answers where the files would go and asks the address nothing',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const path = yield* Path.Path
        const fs = yield* FileSystem.FileSystem
        const fixture = yield* repository(files)
        yield* release({ home: dirs.home, url: fixture.url, hashes: yield* hashesOf(files) })
        yield* session({
          home: dirs.home,
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            const anatomy = yield* kernel.invoke(pluginsAnatomy, { id: 'ui-host' })
            assert.strictEqual(anatomy.source?.kind, 'unknown')
            assert.isNull(anatomy.source?.directory)
            assert.include(String(anatomy.source?.note), 'notre plugins anatomy ui-host --fetch-source', 'the note names the command that fetches it')
            assert.strictEqual(yield* Ref.get(fixture.requests), 0, 'a look asks the address nothing')
            assert.isFalse(yield* fs.exists(path.join(dirs.home, 'builtin-sources')), 'a look writes no folder')
          }),
        })
      }).pipe(Effect.scoped, Effect.provide(platform)),
    boots,
  )

  it.live(
    'fetches a built-in’s own files at the commit the release records when `fetchSource` asks it to, and names the folder',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const path = yield* Path.Path
        const fixture = yield* repository(files)
        yield* release({ home: dirs.home, url: fixture.url, hashes: yield* hashesOf(files) })
        yield* session({
          home: dirs.home,
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            const fs = yield* FileSystem.FileSystem
            const anatomy = yield* kernel.invoke(pluginsAnatomy, { id: 'ui-host', fetchSource: true })
            const target = path.join(dirs.home, 'builtin-sources', 'ui-host', commit.slice(0, 12))
            assert.strictEqual(anatomy.source?.kind, 'builtin')
            assert.strictEqual(anatomy.source?.directory, target, 'one folder per plugin and commit, and the answer names it')
            assert.strictEqual(anatomy.source?.entry, 'src/plugin.ts')
            assert.strictEqual(yield* fs.readFileString(path.join(target, 'src', 'plugin.ts')), files['src/plugin.ts'])
            assert.include(String(anatomy.source?.note), 'checked when they were fetched')
            assert.include(String(anatomy.source?.note), 'notre plugins edit start ui-host')
            assert.isAbove(yield* Ref.get(fixture.requests), 0, 'the fetch is what the field asked for')
          }),
        })
      }).pipe(Effect.scoped, Effect.provide(platform)),
    boots,
  )

  it.live(
    'a second read answers the folder that is already there without asking the address again',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const path = yield* Path.Path
        const fixture = yield* repository(files)
        yield* release({ home: dirs.home, url: fixture.url, hashes: yield* hashesOf(files) })
        yield* session({
          home: dirs.home,
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            const target = path.join(dirs.home, 'builtin-sources', 'ui-host', commit.slice(0, 12))
            const fetched = yield* kernel.invoke(pluginsAnatomy, { id: 'ui-host', fetchSource: true })
            const asked = yield* Ref.get(fixture.requests)
            // The page and the list read it again: the folder is there, so nothing is downloaded for a look.
            const looked = yield* kernel.invoke(pluginsAnatomy, { id: 'ui-host' })
            assert.strictEqual(fetched.source?.directory, target)
            assert.strictEqual(looked.source?.directory, target)
            assert.strictEqual(looked.source?.kind, 'builtin')
            assert.strictEqual(yield* Ref.get(fixture.requests), asked, 'a look that finds the files asks nothing')
          }),
        })
      }).pipe(Effect.scoped, Effect.provide(platform)),
    boots,
  )

  it.live(
    'refuses a file whose hash differs, keeps nothing, and says what to do instead',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const path = yield* Path.Path
        const fixture = yield* repository({ ...files, 'src/plugin.ts': 'export const uiHost = "not what this release was built from"\n' })
        yield* release({ home: dirs.home, url: fixture.url, hashes: yield* hashesOf(files) })
        yield* session({
          home: dirs.home,
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            const anatomy = yield* kernel.invoke(pluginsAnatomy, { id: 'ui-host', fetchSource: true })
            assert.strictEqual(anatomy.source?.kind, 'unknown')
            assert.isNull(anatomy.source?.directory)
            assert.include(String(anatomy.source?.note), 'src/plugin.ts')
            assert.include(String(anatomy.source?.note), 'notre plugins edit start ui-host')
            assert.deepStrictEqual(yield* held(path.join(dirs.home, 'builtin-sources', 'ui-host')), [], 'nothing of a refused fetch is kept')
          }),
        })
      }).pipe(Effect.scoped, Effect.provide(platform)),
    boots,
  )

  it.live(
    'refuses offline, keeps nothing, and names the next step',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const path = yield* Path.Path
        // A port this machine has nothing on: what an offline machine, or a mirror that is down, answers.
        yield* release({ home: dirs.home, url: 'http://127.0.0.1:1/{commit}/{path}', hashes: yield* hashesOf(files) })
        yield* session({
          home: dirs.home,
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            const anatomy = yield* kernel.invoke(pluginsAnatomy, { id: 'ui-host', fetchSource: true })
            assert.strictEqual(anatomy.source?.kind, 'unknown')
            assert.isNull(anatomy.source?.directory)
            assert.include(String(anatomy.source?.note), 'could not be read')
            assert.include(String(anatomy.source?.note), 'notre plugins edit start ui-host')
            assert.include(String(anatomy.source?.note), 'source checkout')
            assert.deepStrictEqual(yield* held(path.join(dirs.home, 'builtin-sources', 'ui-host')), [], 'nothing of a refused fetch is kept')
          }),
        })
      }).pipe(Effect.scoped, Effect.provide(platform)),
    boots,
  )

  it.live(
    'a half-written folder a killed fetch left beside the target is never answered as the source',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const path = yield* Path.Path
        const fs = yield* FileSystem.FileSystem
        const fixture = yield* repository(files)
        yield* release({ home: dirs.home, url: fixture.url, hashes: yield* hashesOf(files) })
        const parent = path.join(dirs.home, 'builtin-sources', 'ui-host')
        const target = path.join(parent, commit.slice(0, 12))
        // What an interrupted fetch leaves: a folder of its own, with the file it had written so far.
        const partial = path.join(parent, `${commit.slice(0, 12)}-4f2c`)
        yield* fs.makeDirectory(path.join(partial, 'src'), { recursive: true })
        yield* fs.writeFileString(path.join(partial, 'src', 'plugin.ts'), 'export const uiHost = "half a fetch"\n')
        yield* session({
          home: dirs.home,
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            const looked = yield* kernel.invoke(pluginsAnatomy, { id: 'ui-host' })
            assert.strictEqual(looked.source?.kind, 'unknown', 'a leftover folder is not the source')
            assert.isNull(looked.source?.directory)
            assert.include(String(looked.source?.note), '--fetch-source')
            const fetched = yield* kernel.invoke(pluginsAnatomy, { id: 'ui-host', fetchSource: true })
            assert.strictEqual(fetched.source?.directory, target)
            assert.strictEqual(yield* fs.readFileString(path.join(target, 'src', 'plugin.ts')), files['src/plugin.ts'])
            assert.deepStrictEqual((yield* held(parent)).toSorted(), [commit.slice(0, 12), `${commit.slice(0, 12)}-4f2c`].toSorted())
          }),
        })
      }).pipe(Effect.scoped, Effect.provide(platform)),
    boots,
  )

  it.live(
    'two fetches at once both end with the whole folder, and neither is answered half written',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const path = yield* Path.Path
        const fs = yield* FileSystem.FileSystem
        const fixture = yield* repository(files)
        yield* release({ home: dirs.home, url: fixture.url, hashes: yield* hashesOf(files) })
        const parent = path.join(dirs.home, 'builtin-sources', 'ui-host')
        const target = path.join(parent, commit.slice(0, 12))
        yield* session({
          home: dirs.home,
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            const answers = yield* Effect.all(
              [kernel.invoke(pluginsAnatomy, { id: 'ui-host', fetchSource: true }), kernel.invoke(pluginsAnatomy, { id: 'ui-host', fetchSource: true })],
              { concurrency: 'unbounded' },
            )
            for (const anatomy of answers) {
              assert.strictEqual(anatomy.source?.kind, 'builtin')
              assert.strictEqual(anatomy.source?.directory, target)
              assert.strictEqual(yield* fs.readFileString(path.join(target, 'src', 'plugin.ts')), files['src/plugin.ts'])
            }
            assert.deepStrictEqual(yield* held(parent), [commit.slice(0, 12)], 'one folder, and no temporary one beside it')
          }),
        })
      }).pipe(Effect.scoped, Effect.provide(platform)),
    boots,
  )
})
