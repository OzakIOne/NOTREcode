import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Cause, Effect, Exit, FileSystem, Path } from 'effect'
import { assertBrowserSafe, nodeGlobalsOf, specifiersOf } from './browser-safe.ts'
import { repositoryRootOf } from './repository-root.ts'

const refusalOf = (exit: Exit.Exit<unknown, unknown>) => (Exit.isFailure(exit) ? Cause.pretty(exit.cause) : '')

/** A workspace with one browser-safe entry and one that reaches a Node builtin. */
const fixture = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: 'browser-safe-' }))
  const packageOf = (name: string) =>
    Effect.gen(function* () {
      const directory = path.join(root, 'packages', name)
      yield* fs.makeDirectory(path.join(directory, 'src'), { recursive: true })
      yield* fs.writeFileString(path.join(directory, 'package.json'), `${JSON.stringify({ name: `@notrecode/${name}`, exports: { '.': './src/index.ts' } })}\n`)

      return directory
    })
  const safe = yield* packageOf('safe')
  const unsafe = yield* packageOf('unsafe')
  yield* fs.writeFileString(
    path.join(safe, 'src', 'index.ts'),
    "import { Effect } from 'effect'\nexport * from './second.ts'\nexport const run = Effect.void\n",
  )
  yield* fs.writeFileString(path.join(safe, 'src', 'second.ts'), 'export const second = 1\n')
  // The specifier is built at run time, so this repository's own no-node-imports guard never sees a copy of it.
  const builtin = ['node', 'path'].join(':')
  yield* fs.writeFileString(path.join(unsafe, 'src', 'index.ts'), `import { join } from '${builtin}'\nexport const where = join\n`)

  return { root, safe: path.join(safe, 'src', 'index.ts'), unsafe: path.join(unsafe, 'src', 'index.ts') }
})

describe('the browser-safety walker', () => {
  it.live('accepts an entry whose graph stays on reviewed imports', () =>
    Effect.gen(function* () {
      const dirs = yield* fixture
      const graph = yield* assertBrowserSafe({ entry: dirs.safe, repository: dirs.root, allowed: new Set(['effect']), nodeOnly: new Set(['ws']) })

      assert.isAtLeast(graph.modules.length, 2, 'the walk follows a relative import')
      assert.deepStrictEqual(graph.externals, ['effect'])
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('refuses an entry that reaches a Node builtin, naming the module that does', () =>
    Effect.gen(function* () {
      const dirs = yield* fixture
      const refused = yield* Effect.exit(assertBrowserSafe({ entry: dirs.unsafe, repository: dirs.root, allowed: new Set(), nodeOnly: new Set() }))

      assert.isTrue(Exit.isFailure(refused), 'a builtin behind a page entry is a failure, not a warning')
      assert.include(refusalOf(refused), 'node:path')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('refuses a bare import nobody reviewed', () =>
    Effect.gen(function* () {
      const dirs = yield* fixture
      const refused = yield* Effect.exit(assertBrowserSafe({ entry: dirs.safe, repository: dirs.root, allowed: new Set(), nodeOnly: new Set() }))

      assert.include(refusalOf(refused), 'unreviewed browser imports')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it('reads only the specifiers a browser loads: a type-only import is erased', () => {
    // Built at run time: this repository's no-node-imports guard scans source text for the real specifier.
    const builtin = ['node', 'fs'].join(':')
    assert.deepStrictEqual(specifiersOf(`import type { Stats } from '${builtin}'\nimport { x } from 'effect'\n`, 'a.ts'), ['effect'])
    assert.deepStrictEqual(specifiersOf("export const load = () => import('./lazy.ts')\n", 'a.ts'), ['./lazy.ts'])
  })

  it('tells a Node global apart from a property that happens to be named process', () => {
    assert.deepStrictEqual(nodeGlobalsOf('process.exit(1)\n', 'a.ts'), ['process'])
    assert.deepStrictEqual(nodeGlobalsOf('const x = { process: 1 }\nconst y = event.process\nconst z = event["process"]\n', 'a.ts'), [])
  })

  it.live('finds the repository a suite in <repo>/<group>/<package>/test lives in', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* repositoryRootOf(import.meta.url)

      assert.isTrue(yield* fs.exists(path.join(root, 'pnpm-workspace.yaml')), 'the root holds the workspace manifest')
      assert.isTrue(yield* fs.exists(path.join(root, 'packages', 'kernel', 'test', 'browser-safe.ts')), 'and this suite sits under it')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
