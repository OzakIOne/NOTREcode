import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { TestBoot } from '@notrecode/runtime/test-boot'
import { Effect, FileSystem, Path, type PlatformError } from 'effect'
import also from '../also.json' with { type: 'json' }
import byHand from '../by-hand.json' with { type: 'json' }
import later from '../later.json' with { type: 'json' }
import wholeSet from '../whole-set.json' with { type: 'json' }

/** Tests whose subject is every plugin at once. */
const aboutTheWholeSet = 17
/** Tests that need a plugin no call of theirs reaches. */
const needOneMore = 35

/** The folders a package keeps its tests in, the ones `TestBoot.packageOf` reads a row from. */
const packages = ['apps', 'packages', 'plugins']

/** Every `.ts` file under a package's `test` folder, relative to `root`, helpers included. */
const testSources = (options: { readonly fs: FileSystem.FileSystem; readonly path: Path.Path; readonly root: string }) =>
  Effect.gen(function* () {
    const walk = (directory: string): Effect.Effect<ReadonlyArray<string>, PlatformError.PlatformError> =>
      Effect.gen(function* () {
        const names = yield* options.fs.readDirectory(directory).pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))
        const found: Array<string> = []
        for (const name of names) {
          // A test directory can be its own package and link its parent: never collect through a link.
          if (name === 'node_modules') continue
          const full = options.path.join(directory, name)
          const info = yield* options.fs.stat(full)
          if (info.type === 'Directory') found.push(...(yield* walk(full)))
          else if (name.endsWith('.ts')) found.push(options.path.relative(options.root, full))
        }

        return found
      })
    const owners = yield* Effect.forEach(packages, folder =>
      Effect.map(options.fs.readDirectory(options.path.join(options.root, folder)), names =>
        names.map(name => options.path.join(options.root, folder, name, 'test')),
      ),
    )

    return (yield* Effect.forEach(owners.flat(), walk)).flat()
  })

describe('the written lists of tests that boot more than they call', () => {
  it.live('name existing test files, each with a reason', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = path.resolve(import.meta.dirname, '../../..')
      const rows = [...Object.entries(wholeSet), ...Object.entries(also).map(([file, row]) => [file, row.why] as const)]
      const wrong = yield* Effect.filter(rows, ([file, reason]) =>
        Effect.map(fs.exists(path.join(root, file)), exists => reason.trim() === '' || !exists || !file.endsWith('.test.ts')),
      )
      assert.deepStrictEqual(wrong, [], 'gone, without a reason, or not a test file: delete these rows from tooling/test-boot')
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.live('name the test files that hand a boot its plugins, each with its reason', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = path.resolve(import.meta.dirname, '../../..')
      const listed = Object.keys(byHand)
      const named = yield* Effect.filter(yield* testSources({ fs, path, root }), file =>
        Effect.map(fs.readFileString(path.join(root, file)), text => /\bonlyBuiltins\b/u.test(text)),
      )
      assert.deepStrictEqual(
        named.filter(file => !listed.includes(file)),
        [],
        'these name `onlyBuiltins`: remove the option so the row of `<package>/test/boot.gen.json` decides their boot, or list them in tooling/test-boot/by-hand.json with the reason their case needs the list',
      )
      assert.deepStrictEqual(
        listed.filter(file => !named.includes(file)),
        [],
        'these are in tooling/test-boot/by-hand.json and no longer name `onlyBuiltins`: delete their rows',
      )
      assert.deepStrictEqual(
        Object.entries(byHand)
          .filter(([, why]) => why.trim() === '')
          .map(([file]) => file),
        [],
        'each row of tooling/test-boot/by-hand.json says in one sentence why its file names its plugins by hand',
      )
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it('name built-ins that exist, and no file twice', () => {
    const known = new Set(TestBoot.entries)
    const unknown = Object.entries(also).filter(([, row]) => row.plugins.length === 0 || row.plugins.some(id => !known.has(id)))
    assert.deepStrictEqual(unknown, [], 'no such built-in: fix or delete these rows of tooling/test-boot/also.json')
    assert.deepStrictEqual(
      Object.keys(also).filter(file => file in wholeSet),
      [],
      'a file that boots every built-in needs no extra one',
    )
  })

  it('name operations and plugins that exist where one reaches another later', () => {
    const known = new Set(TestBoot.operations)
    const plugins = new Set(TestBoot.entries)
    const unknown = Object.entries(later).flatMap(([from, row]) => [...(plugins.has(from) ? [] : [from]), ...row.reaches].filter(id => !known.has(id)))
    assert.deepStrictEqual(unknown, [], 'no such operation or plugin: fix or delete it in tooling/test-boot/later.json')
  })

  it('only shrink', () => {
    const more = 'fewer: lower the number. More: a new test boots what it uses, so record it with node --run test:boot -- <package>'
    assert.strictEqual(Object.keys(wholeSet).length, aboutTheWholeSet, more)
    assert.strictEqual(Object.keys(also).length, needOneMore, more)
  })
})
