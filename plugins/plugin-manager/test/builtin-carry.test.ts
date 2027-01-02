import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { builtin } from '@notrecode/runtime'
import { registerPluginApiModules } from '@notrecode/runtime/plugin-api-registry'
import { Effect, FileSystem, Option, Path, Ref, Schema } from 'effect'
import * as Digest from 'effect/crypto/Digest'
import { draftSourceSkip } from '../src/admission.ts'
import { BuiltinCopies } from '../src/builtin-carry.ts'
import { installationUpdate, pluginsInfo } from '../src/contracts.ts'
import { Store } from '../src/store.ts'
import { managerBuiltins, scratch, session } from './harness.ts'

/**
 * Step 4.3 of [plans/work/plugin-source.md](../../../plans/work/plugin-source.md): a change an installation made to a
 * built-in plugin is carried across an installation update. The version the change started from (B), the copy that runs
 * (E) and the version the update brought in (N) go through the one three-way merge `plugins.edit.incoming` uses
 * (`incoming.ts`), per file: a clean merge keeps the copy that holds both, and a disagreement keeps the copy and the base
 * the record names as they are, with the conflicts recorded and the one command that settles them.
 *
 * Step ^psgd5kw3 is the other half: after an update the copy keeps running over the newer built-in, and `plugins.info`
 * says so, naming both versions and the one command that settles them. That half boots a runtime, so the copy it reads
 * about is a package the boot really loads.
 *
 * The merge half boots nothing: the record, the copies it names and the newer package folder are files on a scratch home,
 * which is exactly what an update leaves behind.
 */

// Each test that boots a runtime imports plugin modules from disk: seconds each.
const boots = 30_000

// A copy is imported in this process, so its shims export the very modules the runtime runs: a second copy of the kernel
// would be a different Context, and no copy would load at all.
registerPluginApiModules(() => import('@notrecode/runtime/plugin-api-modules').then(modules => modules.pluginApiModules))

/** The built-in a test boots beside the plugin manager: the one the record of edited built-ins names. */
const noteBuiltin = builtin({
  id: 'note',
  description: 'A note panel.',
  enabledByDefault: true,
  config: Schema.Struct({}),
  plugins: () => [],
})

/** The catalog a boot composes, with the built-in the changes in these tests are made to. */
const catalog = [...managerBuiltins, noteBuiltin]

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

/** The version of the built-in a person edited: an entry the boot can load, and a panel that says `wide`. */
const shipped = (version: string) => ({
  'package.json': manifest(version),
  'README.md': '# Note\n',
  'src/builtin.ts':
    "import { Schema } from 'effect'\n\nexport const noteBuiltin = {\n  id: 'note',\n  description: 'A note panel.',\n  config: Schema.Struct({}),\n  load: async () => [],\n}\n",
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

/** The record after `plugins.edit undo`: this installation runs that built-in as it ships again. */
const writeNothing = (home: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    yield* fs.makeDirectory(home, { recursive: true })
    yield* fs.writeFileString(path.join(home, 'plugin-overrides.json'), `${JSON.stringify({ overrides: [] }, null, 2)}\n`)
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
      assert.include(one?.next, 'notre plugins edit start note', 'the version that ships is there to read: a draft of it is where it is settled')
      const after = yield* entryOf(dirs.home, 'note')
      assert.strictEqual(after?.base, 'sha256-1a2b3c', 'the record is untouched')
      assert.strictEqual(after?.directory, copy.target)
      assert.isTrue(yield* fs.exists(String(after?.directory)))
    }).pipe(Effect.scoped, Effect.provide(digestLayer), Effect.provide(NodeServices.layer)),
  )

  it.effect('a record that moved while the merge ran is left as the person left it, and nothing is written over it', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const { brought } = yield* installation({
        home: dirs.home,
        newer: { ...shipped('2.0.0'), 'src/label.ts': "export const label = 'note'\n" },
      })
      // A person settles the change while this update is merging, which writes the record anew: the hook that answers
      // what the newer built-in is runs between the read of the record and the carry that would write over it.
      const settled = yield* kept({ home: dirs.home, plugin: 'note', tree: edited('2.0.0') })
      const carried = yield* BuiltinCopies.carry({
        home: dirs.home,
        authorOf: () =>
          Effect.as(
            Effect.orDie(writeRecord({ home: dirs.home, plugin: 'note', directory: settled.target, base: 'sha256-0a0b0c' })),
            Option.some({ directory: brought, version: '2.0.0' }),
          ),
      })

      assert.deepStrictEqual(carried, [], 'a carry that would write over what the person chose writes nothing')
      const after = yield* entryOf(dirs.home, 'note')
      assert.strictEqual(after?.directory, settled.target, 'the copy the person settled is the one that runs')
      assert.strictEqual(after?.base, 'sha256-0a0b0c')
      assert.isTrue(Option.isNone(yield* BuiltinCopies.carryOf({ home: dirs.home, plugin: 'note' })), 'and no note claims the update did anything')
    }).pipe(Effect.scoped, Effect.provide(digestLayer), Effect.provide(NodeServices.layer)),
  )

  it.effect('a conflict the person settled is not what the copy that runs now is about', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const { brought } = yield* installation({
        home: dirs.home,
        newer: { ...shipped('2.0.0'), 'src/panel.ts': "export const panel = 'narrower and taller'\n" },
      })
      yield* BuiltinCopies.carry({ home: dirs.home, authorOf: () => Effect.succeed(Option.some({ directory: brought, version: '2.0.0' })) })
      const conflicted = yield* BuiltinCopies.noteOf({ home: dirs.home, plugin: 'note' })
      assert.strictEqual(conflicted?.state, 'conflict', 'the update recorded what disagreed, over the version that ships')

      // `plugins.edit.start` then `apply`: a draft of the version that ships, settled and kept as the copy that runs.
      const settled = yield* kept({ home: dirs.home, plugin: 'note', tree: { ...shipped('2.0.0'), 'src/panel.ts': "export const panel = 'between'\n" } })
      yield* writeRecord({ home: dirs.home, plugin: 'note', directory: settled.target, base: 'sha256-1f1f1f' })

      assert.isNull(
        yield* BuiltinCopies.noteOf({ home: dirs.home, plugin: 'note' }),
        'the page says nothing about a copy the note was not written about',
      )
    }).pipe(Effect.scoped, Effect.provide(digestLayer), Effect.provide(NodeServices.layer)),
  )

  it.effect('an undo and the change a person makes after it are not what the last update did', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const { brought } = yield* installation({
        home: dirs.home,
        newer: { ...shipped('2.0.0'), 'src/label.ts': "export const label = 'note'\n" },
      })
      yield* BuiltinCopies.carry({ home: dirs.home, authorOf: () => Effect.succeed(Option.some({ directory: brought, version: '2.0.0' })) })
      assert.strictEqual((yield* BuiltinCopies.noteOf({ home: dirs.home, plugin: 'note' }))?.state, 'carried')

      // `plugins.edit undo`: the record names no copy, so the built-in runs as it ships and the page says nothing.
      yield* writeNothing(dirs.home)
      assert.isNull(yield* BuiltinCopies.noteOf({ home: dirs.home, plugin: 'note' }))

      // A new change, made against what ships now: the carry of the update before it is not its news.
      const again = yield* kept({ home: dirs.home, plugin: 'note', tree: edited('2.0.0') })
      yield* writeRecord({ home: dirs.home, plugin: 'note', directory: again.target, base: 'sha256-2b2b2b' })
      assert.isNull(
        yield* BuiltinCopies.noteOf({ home: dirs.home, plugin: 'note' }),
        'the change after the undo reads as the version that ships, not as what an update did before it',
      )
    }).pipe(Effect.scoped, Effect.provide(digestLayer), Effect.provide(NodeServices.layer)),
  )

  it.effect('a change with nothing to merge it against says the copy keeps running, and how to give the change up', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const { copy } = yield* installation({ home: dirs.home, newer: shipped('2.0.0') })

      // A notrecode that ships no source of the built-in: this process runs from the repository, which has no `note`.
      const carried = yield* BuiltinCopies.carry({ home: dirs.home, authorOf: () => Effect.succeed(Option.none()) })

      assert.strictEqual(carried[0]?.status, 'unusable')
      assert.strictEqual(carried[0]?.to, null, 'no version came in to carry it over')
      const note = yield* BuiltinCopies.noteOf({ home: dirs.home, plugin: 'note' })
      assert.strictEqual(note?.state, 'waiting')
      assert.include(String(note?.message), 'the copy keeps running what it did', 'what runs is said first')
      assert.include(String(note?.message), 'notre plugins edit undo note', 'and the one command that gives the change up')
      assert.notInclude(String(note?.message), 'plugins edit start', 'a draft needs a source this installation does not ship')
      // The copy that runs is where it was: nothing was written over it.
      assert.strictEqual(yield* readFile(`${copy.target}/src/panel.ts`), "export const panel = 'narrow'\n")
    }).pipe(Effect.scoped, Effect.provide(digestLayer), Effect.provide(NodeServices.layer)),
  )
})

describe.concurrent('an edited built-in and the version that ships', () => {
  it.live(
    'plugins.info names both versions of a change the update carried over the newer built-in, and the one command that settles it',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        // The update brought a version that changed a file the change did not: the one clean case `plugins.info` reports.
        const { brought } = yield* installation({ home: dirs.home, newer: { ...shipped('2.0.0'), 'src/label.ts': "export const label = 'note'\n" } })
        const carried = yield* BuiltinCopies.carry({
          home: dirs.home,
          authorOf: () => Effect.succeed(Option.some({ directory: brought, version: '2.0.0' })),
        })
        assert.strictEqual(carried[0]?.status, 'carried', 'the update carried the change before the page reads it')
        yield* session({
          home: dirs.home,
          profile: { project: dirs.project, builtins: () => catalog },
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            const info = yield* kernel.invoke(pluginsInfo, { id: 'note' })
            const edit = info.builtinEdit
            assert.isNotNull(edit, 'the page says this built-in runs a copy this installation changed')
            if (edit === null) return
            assert.strictEqual(edit.changed, '1.0.0', 'the version the change was made against')
            assert.strictEqual(edit.ships, '2.0.0', 'and the one this installation ships now')
            assert.strictEqual(edit.state, 'carried', 'your change is in it, so nothing waits')
            assert.deepStrictEqual(edit.conflicts, [])
            assert.include(edit.message, 'version 1.0.0', 'the line names the version the change was made against')
            assert.include(edit.message, 'version 2.0.0', 'and the one that ships')
            assert.include(edit.message, 'notre plugins edit undo note', 'and the one command a person copies')
            // A built-in nobody changed says nothing: the line is there for a change, not for every built-in.
            assert.isNull((yield* kernel.invoke(pluginsInfo, { id: 'plugin-manager' })).builtinEdit)
          }),
        })
      }).pipe(Effect.scoped, Effect.provide(digestLayer), Effect.provide(NodeServices.layer)),
    boots,
  )

  it.live(
    'plugins.info on a change the newer built-in disagreed with keeps what runs and names the file and the command that settles it',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const { brought } = yield* installation({
          home: dirs.home,
          newer: { ...shipped('2.0.0'), 'src/panel.ts': "export const panel = 'narrower and taller'\n" },
        })
        const carried = yield* BuiltinCopies.carry({
          home: dirs.home,
          authorOf: () => Effect.succeed(Option.some({ directory: brought, version: '2.0.0' })),
        })
        assert.strictEqual(carried[0]?.status, 'conflict', 'the update agreed on nothing here')
        yield* session({
          home: dirs.home,
          profile: { project: dirs.project, builtins: () => catalog },
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            const edit = (yield* kernel.invoke(pluginsInfo, { id: 'note' })).builtinEdit
            assert.isNotNull(edit)
            if (edit === null) return
            assert.strictEqual(edit.state, 'conflict')
            assert.strictEqual(edit.changed, '1.0.0')
            assert.strictEqual(edit.ships, '2.0.0')
            assert.deepStrictEqual(edit.conflicts, ['src/panel.ts'], 'the file both changed is named')
            assert.include(edit.message, 'src/panel.ts')
            assert.include(edit.message, 'version 1.0.0')
            assert.include(edit.message, 'version 2.0.0')
            assert.include(edit.message, 'notre plugins edit start note', 'a draft of the version that ships is where it is settled')
          }),
        })
      }).pipe(Effect.scoped, Effect.provide(digestLayer), Effect.provide(NodeServices.layer)),
    boots,
  )
})

/**
 * What `installation.update` answers, with the count the update it stands for took: the fixture plugin below replaces
 * that operation's implementation, so no test here moves a checkout.
 */
const applied = (count: number) => ({
  from: 'a1b2c3d4',
  to: count === 0 ? 'a1b2c3d4' : 'yxvllqnt',
  count,
  files: ['packages/kernel/src/kernel.ts'],
  ran: ['node apps/cli/build.ts --no-binaries'],
  problem: null,
  next: [],
  status: {
    checkout: null,
    behind: 0,
    ahead: 0,
    restart: 0,
    notRunning: [],
    restartPlan: null,
    incoming: [],
    files: 0,
    installs: false,
    fetchedAt: null,
    canApply: false,
    blocked: null,
    changed: [],
    commands: [],
    unavailable: null,
  },
})

/** The plugin that answers `installation.update` for a test, with the count the update took. */
const updateProbe = (count: Ref.Ref<number>) =>
  definePlugin({
    id: 'carry-probe',
    version: '1.0.0',
    setup: Effect.succeed([
      contribute(installationUpdate).impl({
        name: 'probe',
        strength: 'default',
        overrides: ['plugin-manager/manager'],
        run: () => Effect.map(Ref.get(count), applied),
      }),
    ]),
  })

describe.concurrent('an installation update and the copies it runs', () => {
  it.live(
    'runs the carry before the step that restarts, and a land that took nothing carries nothing',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const { base, copy } = yield* installation({ home: dirs.home, newer: shipped('2.0.0') })
        // Nothing restarts here: the order of the two last steps is what this test reads, and a restart would retire the
        // generation the update runs in.
        yield* fs.makeDirectory(dirs.home, { recursive: true })
        yield* fs.writeFileString(
          path.join(dirs.home, 'config.json'),
          JSON.stringify({ plugins: { builtin: { 'plugin-manager': { config: { updates: { autoRestart: 'off' } } } } } }),
        )
        const count = yield* Ref.make(1)
        yield* session({
          home: dirs.home,
          profile: { project: dirs.project, builtins: () => catalog, plugins: [updateProbe(count)] },
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            const plan = yield* kernel.explain(installationUpdate)
            const order = plan.steps.map(step => step.contribution)
            // The carry is the step that runs first, so the restart starts on the records it wrote. It says so itself: the
            // order of two finalizers that touch nothing of each other's is otherwise whatever the two names sort to.
            assert.include(
              plan.steps.find(step => step.contribution === 'plugin-manager/builtin-carry')?.placedBy ?? [],
              'after:plugin-manager/auto-restart',
              'the carry declares itself after the step that restarts',
            )
            assert.isBelow(
              order.indexOf('plugin-manager/builtin-carry'),
              order.indexOf('plugin-manager/auto-restart'),
              'and so it is the step that runs first',
            )

            const landed = yield* kernel.invoke(installationUpdate, { confirm: true })
            assert.strictEqual(landed.count, 1, 'the probe answered for an update that took one land in')
            const note = Option.getOrNull(yield* BuiltinCopies.carryOf({ home: dirs.home, plugin: 'note' }))
            assert.isNotNull(note, 'the update ran the carry over the copy this installation runs')
            assert.strictEqual(note?.directory, copy.target, 'and the note it left speaks of that copy')
            assert.strictEqual(note?.base, base.integrity, 'against the version the change was made against')

            // A land that took nothing in carries nothing: the record is not read, and no note is written.
            yield* fs.remove(path.join(dirs.home, 'plugin-updates'), { recursive: true })
            yield* Ref.set(count, 0)
            assert.strictEqual((yield* kernel.invoke(installationUpdate, { confirm: true })).count, 0)
            assert.isTrue(Option.isNone(yield* BuiltinCopies.carryOf({ home: dirs.home, plugin: 'note' })))
          }),
        })
      }).pipe(Effect.scoped, Effect.provide(digestLayer), Effect.provide(NodeServices.layer)),
    boots,
  )
})
