import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { type IncludeDirectory, type PackageScope, expandInclude, plan } from '../affected.ts'

/** A workspace: the plugin and package directories, and the include directories the root tsconfig selects. */
const packages: ReadonlyArray<PackageScope> = [
  { name: '@notrecode/kernel', directory: 'packages/kernel', dependencies: [] },
  { name: '@notrecode/plugin-a', directory: 'plugins/a', dependencies: ['@notrecode/kernel'] },
  { name: '@notrecode/plugin-b', directory: 'plugins/b', dependencies: ['@notrecode/plugin-a', '@notrecode/kernel'] },
  { name: '@notrecode/plugin-c', directory: 'plugins/c', dependencies: ['@notrecode/kernel'] },
  { name: '@notrecode/plugin-a-test', directory: 'plugins/a/test', dependencies: ['@notrecode/plugin-a'] },
  { name: '@notrecode/plugin-b-test', directory: 'plugins/b/test', dependencies: ['@notrecode/plugin-b'] },
  { name: '@notrecode/plugin-c-test', directory: 'plugins/c/test', dependencies: ['@notrecode/plugin-c'] },
]

const include: ReadonlyArray<IncludeDirectory> = packages.flatMap(pkg => [
  { entry: `${pkg.directory}/src`, directory: `${pkg.directory}/src` },
  { entry: `${pkg.directory}/test`, directory: `${pkg.directory}/test` },
])

const scope = (changed: ReadonlyArray<string>, coverageLimit?: number) =>
  coverageLimit === undefined ? plan({ changed, packages, include }) : plan({ changed, packages, include, coverageLimit })

describe('affected scope', () => {
  it('covers the changed package and every package that depends on it, transitively', () => {
    const planned = scope(['plugins/a/src/x.ts'])
    assert.strictEqual(planned.mode, 'affected')
    assert.deepStrictEqual(planned.packages, ['@notrecode/plugin-a', '@notrecode/plugin-a-test', '@notrecode/plugin-b', '@notrecode/plugin-b-test'])
  })

  it('includes the directories of the affected packages only, so tsrs checks no more than the change can reach', () => {
    const planned = scope(['plugins/a/src/x.ts'])
    const expected = ['plugins/a/src', 'plugins/a/test', 'plugins/b/src', 'plugins/b/test']
    assert.deepStrictEqual(planned.include.filter(directory => expected.includes(directory)).toSorted(), expected)
    for (const directory of planned.include) assert.notInclude(['plugins/c/src', 'plugins/c/test'], directory)
  })

  it('covers the whole repository when a shared package reaches most of the workspace', () => {
    const planned = scope(['packages/kernel/src/kernel.ts'])
    assert.strictEqual(planned.mode, 'all')
    assert.include(planned.reason, 'workspace packages depend on the change')
  })

  it('covers the whole repository when a changed file belongs to no package: the lockfile, a tsconfig, a root script', () => {
    for (const file of ['pnpm-lock.yaml', 'tsconfig.json', 'vitest.config.ts']) {
      const planned = scope([file])
      assert.strictEqual(planned.mode, 'all', file)
      assert.include(planned.reason, 'outside every workspace package')
    }
  })

  it('ignores a changed file no program reads: a markdown note, a picture or a shell script outside every package does not widen the run', () => {
    const planned = scope([
      'plugins/a/src/x.ts',
      '.agents/skills/verify-notrecode/references/feature-map.md',
      'apps/web/artifacts/shot.png',
      'VISION.md',
      'tooling/land-queue/land-git.sh',
    ])
    assert.strictEqual(planned.mode, 'affected')
    assert.deepStrictEqual(planned.packages, ['@notrecode/plugin-a', '@notrecode/plugin-a-test', '@notrecode/plugin-b', '@notrecode/plugin-b-test'])
  })

  it('checks nothing when every changed file is one no program reads, rather than running the whole repository', () => {
    const planned = scope(['tooling/land-queue/land-git.sh', 'docs/guide/profiles.md'])
    assert.deepStrictEqual(planned, { mode: 'none', reason: 'only files no program reads changed', packages: [], include: [] })
  })

  it('covers the whole repository when nothing changed, rather than running a program with no file in it', () => {
    assert.deepStrictEqual(scope([]), { mode: 'all', reason: 'no file changed since the base', packages: [], include: [] })
  })

  it('covers the whole repository when no include directory belongs to the affected packages', () => {
    const planned = plan({ changed: ['plugins/a/src/x.ts'], packages, include: [] })
    assert.strictEqual(planned.mode, 'all')
  })

  it('narrows further as the coverage limit allows, and gives up the narrowing when it would cover most packages', () => {
    assert.strictEqual(scope(['plugins/a/src/x.ts'], 0.5).mode, 'all')
    assert.strictEqual(scope(['plugins/a/src/x.ts'], 1).mode, 'affected')
  })
})

/** A scratch tree with the directories a test names. */
const tree = (directories: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-typecheck-' })
    for (const directory of directories) yield* fs.makeDirectory(path.join(root, directory), { recursive: true })

    return root
  })

describe('include directories', () => {
  it.effect('expands `*` segments from disk, to directories and to files', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* tree(['plugins/a/src', 'plugins/b/src', 'plugins/a/test', 'deploy'])
      yield* fs.writeFileString(path.join(root, 'deploy/main.ts'), 'export const x = 1\n')
      const found = yield* expandInclude({ root, include: ['plugins/*/src', 'plugins/a/test', 'deploy/*.ts', 'missing/*/src'] })
      assert.deepStrictEqual(found.map(entry => entry.directory).toSorted(), ['deploy/main.ts', 'plugins/a/src', 'plugins/a/test', 'plugins/b/src'])
      assert.deepStrictEqual(
        found.map(entry => entry.entry),
        ['plugins/*/src', 'plugins/*/src', 'plugins/a/test', 'deploy/*.ts'],
      )
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('reads the files at the root of an affected package, as the whole run does, and of no other', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* tree(['apps/cli/src', 'apps/web/src', 'deploy'])
      for (const file of ['apps/cli/build.ts', 'apps/cli/notes.md', 'apps/web/build.ts', 'deploy/main.ts']) yield* fs.writeFileString(path.join(root, file), '')
      const found = yield* expandInclude({ root, include: ['apps/*/src', 'apps/*/*.ts', 'deploy/*.ts'] })
      const planned = plan({
        changed: ['apps/cli/build.ts'],
        packages: ['cli', 'web', 'docs'].map(name => ({ name, directory: `apps/${name}`, dependencies: [] })),
        include: found,
      })
      assert.strictEqual(planned.mode, 'affected')
      assert.deepStrictEqual(planned.include, ['apps/cli/build.ts', 'apps/cli/src'])
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('answers nothing for a tree where no entry selects anything', () =>
    Effect.gen(function* () {
      const root = yield* tree([])
      assert.deepStrictEqual(yield* expandInclude({ root, include: ['plugins/*/src', 'vitest.config.ts'] }), [])
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
