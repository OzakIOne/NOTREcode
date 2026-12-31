import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, type Schema, type Scope } from 'effect'
import { invalidatePluginIndex, loadPluginIndex, pluginIndexFile } from '../src/plugin-index-cache.ts'
import { buildPluginIndex, enabledPluginIds, type PluginIndexProfile, type PluginIndexSource } from '../src/plugin-index.ts'

const effectUrl = import.meta.resolve('effect')

/** A distribution of fixture packages: alpha requires beta and carries a builtin data module, gamma stands alone. */
const fixture = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped()
  const home = path.join(root, 'home')
  const distribution = path.join(root, 'distribution')
  const writePackage = (directory: string, packageJson: Schema.Json) =>
    Effect.gen(function* () {
      yield* fs.makeDirectory(path.join(distribution, directory), { recursive: true })
      yield* fs.writeFileString(path.join(distribution, directory, 'package.json'), JSON.stringify(packageJson))
    })
  yield* writePackage('alpha', {
    name: '@fixture/alpha',
    version: '1.0.0',
    exports: { './builtin': './builtin.mjs' },
    notrecode: {
      id: 'alpha',
      entries: { builtin: './builtin' },
      requires: { plugins: ['beta'] },
      capabilities: { operations: ['alpha.*'] },
      cliGroups: [{ path: ['alpha'], summary: 'Alpha things.' }],
    },
  })
  yield* fs.writeFileString(
    path.join(distribution, 'alpha', 'builtin.mjs'),
    `import { Schema } from ${JSON.stringify(effectUrl)}\nexport const alphaBuiltin = { id: 'alpha', config: Schema.Struct({ depth: Schema.String }) }\n`,
  )
  yield* writePackage('beta', { name: '@fixture/beta', notrecode: { id: 'beta', serves: [{ operation: 'beta.serve', hint: 'Restart notre serve.' }] } })
  yield* writePackage('gamma', { name: '@fixture/gamma', notrecode: { id: 'gamma', ui: { root: './ui' } } })
  yield* writePackage('broken', { name: '@fixture/broken', notrecode: { id: 'Not An Id' } })
  yield* writePackage('library', { name: '@fixture/library' })

  const sources: ReadonlyArray<PluginIndexSource> = [{ kind: 'distribution', directory: distribution }]
  return { home, distribution, sources, where: { home, project: null, buildId: 'test-build' } }
})

const standard: PluginIndexProfile = { name: 'standard', layers: [{ alpha: {}, gamma: {} }] }

const run = <A, E>(effect: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path | Scope.Scope>) =>
  effect.pipe(Effect.scoped, Effect.provide(NodeServices.layer))

describe('plugin index', () => {
  it.effect('orders plugins by requires, pulls in what they require and describes each from its manifest', () =>
    run(
      Effect.gen(function* () {
        const setup = yield* fixture
        const index = yield* buildPluginIndex({ profile: standard, sources: setup.sources })

        assert.deepStrictEqual(
          index.plugins.map(row => row.id),
          ['beta', 'alpha', 'gamma'],
        )
        const alpha = index.plugins.find(row => row.id === 'alpha')
        assert.strictEqual(alpha?.package, '@fixture/alpha')
        assert.strictEqual(alpha?.version, '1.0.0')
        assert.isTrue(alpha?.entryPath?.endsWith('/alpha/builtin.mjs'))
        assert.deepStrictEqual(alpha?.operationIds, ['alpha.*'])
        assert.deepStrictEqual(alpha?.surfaces, ['cli'])
        assert.include(JSON.stringify(alpha?.configJsonSchema), '"properties":{"depth":{"type":"string"}}')
        assert.deepStrictEqual(index.plugins.find(row => row.id === 'beta')?.surfaces, ['server'])
        assert.deepStrictEqual(index.plugins.find(row => row.id === 'gamma')?.surfaces, ['web'])
        assert.deepStrictEqual(
          index.invalid.map(row => row.directory.endsWith('/broken')),
          [true],
        )
        assert.deepStrictEqual(index.missing, [])
      }),
    ),
  )

  it.effect('a row carries each route its manifest declares with the file its module resolves to, and a module the package does not export is reported', () =>
    run(
      Effect.gen(function* () {
        const setup = yield* fixture
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const declares = (module: string) =>
          fs.writeFileString(
            path.join(setup.distribution, 'gamma', 'package.json'),
            JSON.stringify({
              name: '@fixture/gamma',
              exports: { './route': './src/route.ts' },
              notrecode: { id: 'gamma', mounts: [{ prefix: '/gamma/', module }] },
            }),
          )
        yield* declares('./route')
        const served = yield* buildPluginIndex({ profile: standard, sources: setup.sources })
        assert.deepStrictEqual(
          served.plugins.map(row => ({ id: row.id, mounts: row.mounts })),
          [
            { id: 'beta', mounts: [] },
            { id: 'alpha', mounts: [] },
            { id: 'gamma', mounts: [{ prefix: '/gamma/', path: path.join(setup.distribution, 'gamma', 'src', 'route.ts') }] },
          ],
        )

        yield* declares('./elsewhere')
        const lost = yield* buildPluginIndex({ profile: standard, sources: setup.sources })
        assert.include(lost.invalid.map(row => row.problem).join('\n'), 'serves /gamma/ from ./elsewhere, which its package.json exports do not list')
      }),
    ),
  )

  it.effect('a profile overlay turns a plugin off, and a later layer turns it back on', () =>
    run(
      Effect.gen(function* () {
        const setup = yield* fixture
        const overlay: PluginIndexProfile = { name: 'quiet', layers: [{ alpha: {}, gamma: {} }, { gamma: { enabled: false } }] }
        assert.deepStrictEqual(enabledPluginIds(overlay), ['alpha'])
        assert.deepStrictEqual(enabledPluginIds({ name: 'loud', layers: [...overlay.layers, { gamma: { enabled: true } }] }), ['alpha', 'gamma'])

        const index = yield* buildPluginIndex({ profile: overlay, sources: setup.sources })
        assert.deepStrictEqual(
          index.plugins.map(row => row.id),
          ['beta', 'alpha'],
        )
        assert.notStrictEqual(yield* pluginIndexFile({ home: setup.home, profile: 'quiet' }), yield* pluginIndexFile({ home: setup.home, profile: 'standard' }))
      }),
    ),
  )

  it.effect('a plugin no source holds is reported with the command that fixes it, naming who requires it', () =>
    run(
      Effect.gen(function* () {
        const setup = yield* fixture
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        yield* fs.remove(path.join(setup.distribution, 'beta'), { recursive: true })
        const index = yield* buildPluginIndex({ profile: { name: 'standard', layers: [{ alpha: {}, ghost: {} }] }, sources: setup.sources })

        assert.deepStrictEqual(
          index.missing.map(row => ({ id: row.id, requiredBy: row.requiredBy })),
          [
            { id: 'beta', requiredBy: ['alpha'] },
            { id: 'ghost', requiredBy: [] },
          ],
        )
        assert.include(index.missing[0]?.hint, 'notre plugins disable alpha')
        assert.include(index.missing[1]?.hint, 'notre plugins add')
      }),
    ),
  )

  it.effect('the cache misses once, hits while nothing changed, and misses again after a manifest edit or an invalidation', () =>
    run(
      Effect.gen(function* () {
        const setup = yield* fixture
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const load = loadPluginIndex({ where: setup.where, profile: standard, sources: setup.sources })

        const first = yield* load
        const second = yield* load
        assert.isFalse(first.hit)
        assert.isTrue(second.hit)
        assert.deepStrictEqual(second.index, first.index)

        yield* fs.writeFileString(
          path.join(setup.distribution, 'gamma', 'package.json'),
          JSON.stringify({ name: '@fixture/gamma', notrecode: { id: 'gamma', description: 'Now described.' } }),
        )
        const edited = yield* load
        assert.isFalse(edited.hit)
        assert.strictEqual(edited.index.plugins.find(row => row.id === 'gamma')?.manifest.description, 'Now described.')
        assert.isTrue((yield* load).hit)

        yield* invalidatePluginIndex({ home: setup.home })
        assert.isFalse((yield* load).hit)

        const otherBuild = yield* loadPluginIndex({ where: { ...setup.where, buildId: 'next-build' }, profile: standard, sources: setup.sources })
        assert.isFalse(otherBuild.hit)
      }),
    ),
  )
})
