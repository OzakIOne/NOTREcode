import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Option, Path, Ref, Schema } from 'effect'
import * as Digest from 'effect/crypto/Digest'
import { draftSourceSkip } from '../src/admission.ts'
import { BuiltinCopies } from '../src/builtin-carry.ts'
import { Store } from '../src/store.ts'
import { scratch } from './harness.ts'

/**
 * Step 4.3 of [plans/work/plugin-source.md](../../../plans/work/plugin-source.md): a change an installation made to a
 * built-in plugin is carried across an installation update. The version the change started from (B), the copy that runs
 * (E) and the version the update brought in (N) go through the one three-way merge `plugins.edit.incoming` uses
 * (`incoming.ts`), per file: a clean merge keeps the copy that holds both, and a disagreement keeps the copy and the base
 * the record names as they are, with the conflicts recorded and the one command that settles them.
 *
 * Nothing here boots a runtime or touches a real checkout: the record, the copies it names and the newer package folder
 * are files on a scratch home, which is exactly what an update leaves behind.
 */

/** The record of edited built-ins, as `plugins.edit.apply` writes it and the boot reads it. */
const OverridesRecord = Schema.Struct({
  overrides: Schema.Array(Schema.Struct({ plugin: Schema.String, directory: Schema.String, base: Schema.String })),
})

// A copy is kept by the hash of its files, which is a digest: the same service the manager provides when it keeps one.
const digestLayer = Digest.layerWebCrypto

/** A built-in's package folder, file by file: its manifest, its entry and whatever a version changed. */
const writeTree = (root: string, files: Readonly<Record<string, string>>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    for (const [file, text] of Object.entries(files)) {
      yield* fs.makeDirectory(path.dirname(path.join(root, file)), { recursive: true })
      yield* fs.writeFileString(path.join(root, file), text)
    }
  })

/** The manifest every version of the fixture's built-in ships: the same plugin id, a version of its own. */
const manifest = (version: string) =>
  `${JSON.stringify(
    {
      name: '@notrecode/note',
      version,
      private: true,
      type: 'module',
      exports: { './builtin': './src/builtin.ts' },
      notrecode: { id: 'note' },
    },
    null,
    2,
  )}\n`

/** The version of the built-in a person edited: its entry answers `note`, its panel says `narrow`. */
const shipped = (version: string) => ({
  'package.json': manifest(version),
  'README.md': '# Note\n',
  'src/builtin.ts': "export const note = 'note'\n",
  'src/panel.ts': "export const panel = 'wide'\n",
})

/** The copy that runs: the same package with a narrower panel, which is the change to carry. */
const edited = (version: string) => ({ ...shipped(version), 'src/panel.ts': "export const panel = 'narrow'\n" })

/** A tree written, hashed and kept where `plugins.edit.apply` keeps a copy: `plugin-builtins/<id>/content/<hash>`. */
const kept = (options: { readonly home: string; readonly plugin: string; readonly tree: Readonly<Record<string, string>> }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const staged = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-carry-tree-' })
    yield* writeTree(staged, options.tree)
    const integrity = yield* Store.contentHash(staged, draftSourceSkip)
    const target = yield* BuiltinCopies.keep({ home: options.home, plugin: options.plugin, files: staged, integrity }).pipe(Effect.orDie)

    return { integrity, target }
  })

/** The record of edited built-ins, as an installation that changed one built-in holds it. */
const writeRecord = (options: { readonly home: string; readonly plugin: string; readonly directory: string; readonly base: string }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    yield* fs.makeDirectory(options.home, { recursive: true })
    yield* fs.writeFileString(
      path.join(options.home, 'plugin-overrides.json'),
      `${JSON.stringify({ overrides: [{ plugin: options.plugin, directory: options.directory, base: options.base }] }, null, 2)}\n`,
    )
  })

/** What the record names for one built-in now: the copy that runs and the version it was made against. */
const entryOf = (home: string, plugin: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const text = yield* fs.readFileString(path.join(home, 'plugin-overrides.json'))
    const record = Schema.decodeUnknownSync(Schema.fromJsonString(OverridesRecord))(text)

    return record.overrides.find(each => each.plugin === plugin)
  })

const readFile = (file: string) => Effect.flatMap(Effect.service(FileSystem.FileSystem), fs => fs.readFileString(file))

/**
 * An installation that changed `note` and an update that brought in version 2.0.0 of it: the shipped package, the copy
 * that runs, the record naming both, and a package folder for what the update brought in.
 */
const installation = (options: { readonly home: string; readonly newer: Readonly<Record<string, string>> }) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const base = yield* kept({ home: options.home, plugin: 'note', tree: shipped('1.0.0') })
    const copy = yield* kept({ home: options.home, plugin: 'note', tree: edited('1.0.0') })
    yield* writeRecord({ home: options.home, plugin: 'note', directory: copy.target, base: base.integrity })
    const brought = path.join(path.dirname(options.home), 'checkout', 'plugins', 'note')
    yield* writeTree(brought, options.newer)

    return { base, copy, brought }
  })

describe.concurrent('carrying a change to a built-in across an installation update', () => {
  it.effect('a change the newer built-in does not touch comes through the same merge, and the base moves with it', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const path = yield* Path.Path
      const { copy, brought } = yield* installation({
        home: dirs.home,
        newer: { ...shipped('2.0.0'), 'src/builtin.ts': "export const note = 'note v2'\n", 'src/extra.ts': 'export const extra = true\n' },
      })
      const before = yield* entryOf(dirs.home, 'note')

      const carried = yield* BuiltinCopies.carry({ home: dirs.home, authorOf: () => Effect.succeed(Option.some({ directory: brought, version: '2.0.0' })) })

      assert.strictEqual(carried.length, 1)
      const one = carried[0]
      assert.strictEqual(one?.plugin, 'note')
      assert.strictEqual(one?.status, 'carried', 'the two sides touched different files, so nothing disagrees')
      assert.strictEqual(one?.from, '1.0.0', 'the version the change was made against is named')
      assert.strictEqual(one?.to, '2.0.0', 'and the one the update brought in')
      assert.deepStrictEqual(one?.conflicts, [])
      assert.strictEqual(one?.next, 'notre plugins edit undo note', 'the one command that goes back to the version that ships')
      // The record names the merged copy and the version that ships: what runs from the next start includes both sides.
      const after = yield* entryOf(dirs.home, 'note')
      assert.notStrictEqual(after?.directory, before?.directory, 'the record moved to the merged copy')
      assert.notStrictEqual(after?.base, before?.base, 'and the base moved to the version that ships')
      assert.strictEqual(yield* readFile(path.join(String(after?.directory), 'src', 'panel.ts')), "export const panel = 'narrow'\n", 'the change is kept')
      assert.strictEqual(
        yield* readFile(path.join(String(after?.directory), 'src', 'builtin.ts')),
        "export const note = 'note v2'\n",
        'and the newer built-in comes in',
      )
      assert.strictEqual(
        yield* readFile(path.join(String(after?.directory), 'src', 'extra.ts')),
        'export const extra = true\n',
        'a file only the newer version has comes with it',
      )
      assert.include(yield* readFile(path.join(String(after?.directory), 'package.json')), '"version": "2.0.0"', 'the merged copy is version 2.0.0')
      assert.include(yield* readFile(path.join(String(after?.directory), 'package.json')), '"id": "note"', 'with the fields the change made to the manifest')
      assert.include(String(after?.directory), path.join(dirs.home, 'plugin-builtins', 'note'), 'the merged copy is kept where the boot reads a copy')
      // What the copy that ran held before is left alone: nothing an update does deletes a copy.
      assert.isTrue(yield* Effect.flatMap(Effect.service(FileSystem.FileSystem), fs => fs.exists(String(copy.target))))
      // The carry is recorded, so the next look at this plugin reads what the update did.
      const report = Option.getOrThrow(yield* BuiltinCopies.carryOf({ home: dirs.home, plugin: 'note' }))
      assert.strictEqual(report.status, 'carried')
      assert.strictEqual(report.next, 'notre plugins edit undo note')
    }).pipe(Effect.scoped, Effect.provide(digestLayer), Effect.provide(NodeServices.layer)),
  )

  it.effect('a change the newer built-in makes differently keeps the copy and the base, records the conflicts and names the next step', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const { brought } = yield* installation({
        home: dirs.home,
        newer: { ...shipped('2.0.0'), 'src/panel.ts': "export const panel = 'narrower and taller'\n" },
      })
      const before = yield* entryOf(dirs.home, 'note')

      const carried = yield* BuiltinCopies.carry({ home: dirs.home, authorOf: () => Effect.succeed(Option.some({ directory: brought, version: '2.0.0' })) })

      const one = carried[0]
      assert.strictEqual(one?.status, 'conflict')
      assert.strictEqual(one?.from, '1.0.0')
      assert.strictEqual(one?.to, '2.0.0')
      assert.deepStrictEqual(
        one?.conflicts.map(conflict => conflict.paths),
        [['src/panel.ts']],
        'the file both sides changed is the disagreement',
      )
      assert.strictEqual(one?.conflicts[0]?.kind, 'text')
      assert.strictEqual(one?.next, 'notre plugins edit start note', 'a draft of the version that ships is where a person settles it')
      // Nothing moved: the copy that runs is still the one the change was applied to, and the base is still its own.
      const after = yield* entryOf(dirs.home, 'note')
      assert.strictEqual(after?.directory, before?.directory)
      assert.strictEqual(after?.base, before?.base)
      assert.strictEqual(yield* readFile(`${String(after?.directory)}/src/panel.ts`), "export const panel = 'narrow'\n", 'the change runs unchanged')
      // The conflicts are recorded where the plugin's own page reads them, structured, never as text with markers.
      const report = Option.getOrThrow(yield* BuiltinCopies.carryOf({ home: dirs.home, plugin: 'note' }))
      assert.strictEqual(report.status, 'conflict')
      assert.deepStrictEqual(report.conflicts, one?.conflicts)
      assert.strictEqual(report.next, 'notre plugins edit start note')
    }).pipe(Effect.scoped, Effect.provide(digestLayer), Effect.provide(NodeServices.layer)),
  )

  it.effect('a built-in this installation does not edit is not looked at, and its files stay what the update brought', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const path = yield* Path.Path
      const { brought } = yield* installation({ home: dirs.home, newer: shipped('2.0.0') })
      const asked = yield* Ref.make<ReadonlyArray<string>>([])

      const carried = yield* BuiltinCopies.carry({
        home: dirs.home,
        authorOf: (id: string) =>
          Effect.as(
            Ref.update(asked, ids => [...ids, id]),
            id === 'note' ? Option.some({ directory: brought, version: '2.0.0' }) : Option.none(),
          ),
      })

      assert.deepStrictEqual(
        carried.map(one => one.plugin),
        ['note'],
        'only the built-ins the record names are carried',
      )
      assert.deepStrictEqual(yield* Ref.get(asked), ['note'], 'a built-in nobody edited is never looked for')
      assert.isFalse(yield* Effect.flatMap(Effect.service(FileSystem.FileSystem), fs => fs.exists(path.join(dirs.home, 'plugin-builtins', 'other'))))
      assert.isUndefined(yield* BuiltinCopies.carryOf({ home: dirs.home, plugin: 'other' }).pipe(Effect.map(Option.getOrUndefined)))
    }).pipe(Effect.scoped, Effect.provide(digestLayer), Effect.provide(NodeServices.layer)),
  )

  it.effect('a copy whose version the installation no longer keeps is left as it runs, with what to do instead', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const copy = yield* kept({ home: dirs.home, plugin: 'note', tree: edited('1.0.0') })
      // A record written before the version a change started from was kept: there is nothing to merge against.
      yield* writeRecord({ home: dirs.home, plugin: 'note', directory: copy.target, base: 'sha256-1a2b3c' })
      const brought = path.join(dirs.home, 'checkout', 'plugins', 'note')
      yield* writeTree(brought, shipped('2.0.0'))

      const carried = yield* BuiltinCopies.carry({ home: dirs.home, authorOf: () => Effect.succeed(Option.some({ directory: brought, version: '2.0.0' })) })

      const one = carried[0]
      assert.strictEqual(one?.status, 'unusable')
      assert.include(String(one?.reason), 'sha256-1a2b3c', 'the reason names the version the installation no longer keeps')
      assert.include(one?.next, 'notre plugins edit undo note')
      const after = yield* entryOf(dirs.home, 'note')
      assert.strictEqual(after?.base, 'sha256-1a2b3c', 'the record is untouched')
      assert.strictEqual(after?.directory, copy.target)
      assert.isTrue(yield* fs.exists(String(after?.directory)))
    }).pipe(Effect.scoped, Effect.provide(digestLayer), Effect.provide(NodeServices.layer)),
  )
})
