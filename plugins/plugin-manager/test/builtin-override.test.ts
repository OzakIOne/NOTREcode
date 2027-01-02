import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { builtin, type BuiltinPlugin } from '@notrecode/runtime'
import { registerPluginApiModules } from '@notrecode/runtime/plugin-api-registry'
import { PluginControl } from '@notrecode/runtime-contracts/services'
import { Clock, Duration, Effect, FileSystem, Option, Path, Ref, Schema, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { pluginsList } from '../src/contracts.ts'
import { managerBuiltins, scratch, session } from './harness.ts'

/**
 * Step 3.2 of [plans/work/plugin-source.md](../../../plans/work/plugin-source.md): the installation's record of the
 * built-in plugins it edits (`<home>/plugin-overrides.json`). The boot reads it before the catalog is composed, so the
 * entry of an edited built-in imports that copy with the built-in's own manifest and rights; one copy runs, a copy that
 * cannot load is skipped while the built-in keeps serving, and a record nothing can read is ignored. Writing the record is
 * step 3.3's operation, so these tests write it themselves, the way a person's installation would hold it.
 *
 * A copy that does load and then fails while it sets up — or never answers at all — is the other half: the start marks it
 * in `<home>/plugin-trying/<id>.json` before it runs the copy, keeps that mark's lease ahead of the clock while the copy's
 * setups are still answering, and ends it the moment one of them fails, so the start after a bad one skips the copy and
 * runs the built-in that ships. A start whose process was stopped instead lapses, one lease later: a boot that reads the
 * mark meanwhile is reading a start that may still be going, and leaves the copy alone.
 */

// Each test boots a runtime (SQLite, the built-ins, the plugin host) and imports plugin modules from disk: seconds each.
const boots = 30_000

// A start this test stops itself, and the lease it left that the test waits out (15 s) before the next one starts.
const stopped = 120_000

// A copy is imported in this process, so its shims export the very modules the runtime runs: a second copy of the kernel
// would be a different Context and break the plugins it builds.
registerPluginApiModules(() => import('@notrecode/runtime/plugin-api-modules').then(modules => modules.pluginApiModules))

const noteRead = defineOperation({
  id: 'note.read',
  kind: 'query',
  description: 'Answers what the note says.',
  input: Schema.Struct({}),
  output: Schema.String,
})

/** The plugin a built-in stands for here: one query that answers `answer`, so a test reads which copy serves. */
const notePlugin = (answer: string) =>
  definePlugin({
    id: 'note',
    version: '1.0.0',
    operations: [noteRead],
    setup: Effect.succeed([contribute(noteRead).impl({ name: 'note', run: () => Effect.succeed(answer) })]),
  })

/**
 * The built-in a test edits: a manifest of its own (name, version and permissions) and a package folder it does not read,
 * so the answer `note` can only come from its own load.
 */
const noteBuiltin: BuiltinPlugin = builtin({
  id: 'note',
  description: 'A note panel.',
  enabledByDefault: true,
  config: Schema.Struct({}),
  manifest: { name: 'Note', version: '1.0.0', capabilities: { operations: ['note.read'], permissions: ['operations'] } },
  load: async () => [notePlugin('note')],
})

/** The catalog every test boots: the distribution this checkout runs, the plugin manager, and the note built-in. */
const catalog = () => [...managerBuiltins, noteBuiltin]

/** The answer of the plugin that serves `note.read` now: which copy runs, without reading any code. */
const answerOf = (operation: string) => Effect.flatMap(Effect.service(Kernel), kernel => kernel.invokeEncoded(operation, {}))

/** The plugin of the catalog named `id`, as `plugins.list` answers it. */
const summaryOf = (id: string) =>
  Effect.flatMap(Effect.service(Kernel), kernel => kernel.invoke(pluginsList, {})).pipe(Effect.map(rows => rows.find(row => row.id === id)))

/** What the boot says about the edited copies it selected: the reason a copy is not the one serving, and any it could not read. */
const editsOf = Effect.flatMap(Effect.service(PluginControl), control => control.active)

/**
 * A package folder a built-in's source can be: its `package.json` names the built-in and the entry its exports resolve, and
 * its entry module declares `note` with the plugin of `src/plugin.ts`. `entry` replaces that module with source a test
 * writes, which is how a copy that does not load is made.
 */
const writeNotePackage = (options: {
  readonly directory: string
  /** What the plugin of this copy answers, on top of the `note` the built-in answers. */
  readonly answer: string
  /** The whole `src/builtin.ts`, in place of the one that declares the plugin of `answer`. */
  readonly entry?: string
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    yield* fs.makeDirectory(path.join(options.directory, 'src'), { recursive: true })
    yield* fs.writeFileString(
      path.join(options.directory, 'package.json'),
      JSON.stringify(
        {
          name: '@notrecode/note',
          version: '9.9.9',
          private: true,
          type: 'module',
          exports: { './builtin': './src/builtin.ts' },
          // Rights the copy declares and the built-in does not: what serves stays the built-in's own manifest.
          notrecode: { id: 'note', version: '9.9.9', capabilities: { permissions: ['net'] } },
        },
        null,
        2,
      ),
    )
    yield* fs.writeFileString(
      path.join(options.directory, 'src', 'plugin.ts'),
      `import { contribute } from '@notrecode/kernel/contribution'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { Effect, Schema } from 'effect'

const read = defineOperation({ id: 'note.read', kind: 'query', description: 'Answers what the note says.', input: Schema.Struct({}), output: Schema.String })

export const notePlugin = definePlugin({
  id: 'note',
  version: '9.9.9',
  operations: [read],
  setup: Effect.succeed([contribute(read).impl({ name: 'note', run: () => Effect.succeed(${JSON.stringify(options.answer)}) })]),
})
`,
    )
    yield* fs.writeFileString(
      path.join(options.directory, 'src', 'builtin.ts'),
      options.entry ??
        `import { Schema } from 'effect'
import { notePlugin } from './plugin.ts'

export const noteBuiltin = {
  id: 'note',
  description: 'The note this installation edited.',
  config: Schema.Struct({}),
  load: async () => [notePlugin],
}
`,
    )
  })

/**
 * A package folder that says it is the plugin manager's own source and holds an entry that does not import: the copy of a
 * built-in that fails to load, written for the plugin whose failure would leave nobody to report it.
 */
const writeBrokenManagerPackage = (directory: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    yield* fs.makeDirectory(path.join(directory, 'src'), { recursive: true })
    yield* fs.writeFileString(
      path.join(directory, 'package.json'),
      JSON.stringify(
        {
          name: '@notrecode/plugin-manager',
          version: '9.9.9',
          private: true,
          type: 'module',
          exports: { './builtin': './src/builtin.ts' },
          notrecode: { id: 'plugin-manager' },
        },
        null,
        2,
      ),
    )
    yield* fs.writeFileString(path.join(directory, 'src', 'builtin.ts'), "throw new Error('the edited plugin manager does not import')\n")
  })

/** How one plugin of a copy sets up: answering (and saying so on stdout), failing, or never answering at all. */
type Setup = 'answers' | 'fails' | 'never'

/**
 * The `setup` of one plugin of a copy, as source. `answers` also prints a line, which is how a test that runs the copy as a
 * child process knows its setups were the thing the start hung on before it stops the process.
 */
const setupOf = (plugin: string, setup: Setup, contributions: string) => {
  if (setup === 'never') return 'Effect.never'
  if (setup === 'fails') return `Effect.fail(new Error(${JSON.stringify(`${plugin} of the copy did not set up`)}))`

  return `Effect.gen(function* () {
    console.log(${JSON.stringify(`${plugin} of the copy set up`)})
    return ${contributions}
  })`
}

/**
 * A draft of `note` whose entry returns TWO plugins, as `plugins/acp`'s entry does: the boot sets up both, so whether the
 * copy is kept is decided by every one of them. `first` is `note`, which answers `note.read`; `second` contributes nothing,
 * so which of the two set up is never in doubt.
 */
const writeTwoPluginCopy = (options: { readonly directory: string; readonly first: Setup; readonly second: Setup }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    yield* fs.makeDirectory(path.join(options.directory, 'src'), { recursive: true })
    yield* fs.writeFileString(
      path.join(options.directory, 'package.json'),
      JSON.stringify(
        {
          name: '@notrecode/note',
          version: '9.9.9',
          private: true,
          type: 'module',
          exports: { './builtin': './src/builtin.ts' },
          notrecode: { id: 'note', version: '9.9.9' },
        },
        null,
        2,
      ),
    )
    yield* fs.writeFileString(
      path.join(options.directory, 'src', 'plugins.ts'),
      `import { contribute } from '@notrecode/kernel/contribution'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { Effect, Schema } from 'effect'

const read = defineOperation({ id: 'note.read', kind: 'query', description: 'Answers what the note says.', input: Schema.Struct({}), output: Schema.String })

export const noteCopy = definePlugin({
  id: 'note',
  version: '9.9.9',
  operations: [read],
  setup: ${setupOf('note', options.first, "[contribute(read).impl({ name: 'note', run: () => Effect.succeed('edited') })]")},
})

export const noteAgain = definePlugin({
  id: 'note-again',
  version: '9.9.9',
  setup: ${setupOf('note-again', options.second, '[]')},
})
`,
    )
    yield* fs.writeFileString(
      path.join(options.directory, 'src', 'builtin.ts'),
      `import { Schema } from 'effect'
import { noteAgain, noteCopy } from './plugins.ts'

export const noteBuiltin = {
  id: 'note',
  description: 'The note this installation edited.',
  config: Schema.Struct({}),
  load: async () => [noteCopy, noteAgain],
}
`,
    )
  })

/** Where a start marks the copy of `plugin` it is running: the file whose lease a boot reads before it runs that copy. */
const markOf = (home: string, plugin: string) => `${home}/plugin-trying/${plugin}.json`

/** When the lease a mark holds lapses, as the start that wrote it put it there. */
const leaseOf = (file: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const text = yield* fs.readFileString(file)

    return yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Struct({ until: Schema.NullOr(Schema.Number) })))(text)
  })

/**
 * What a boot reads a stopped start as, once the lease it left lapsed: the same installation an hour later. A mark that
 * holds its lease is a start another process may still be running, so this is the one wait in this file that costs the
 * lease's length — and it is the clock passing, not a sleep a test guessed at.
 */
const afterLeaseLapses = (file: string) =>
  Effect.gen(function* () {
    const written = yield* leaseOf(file)
    assert.isNotNull(written.until, 'a start that was stopped left a mark holding a lease')
    const left = (written.until ?? 0) - (yield* Clock.currentTimeMillis)
    // oxlint-disable-next-line notrecode/no-wall-clock-in-tests -- the lease is a wall-clock fact the stopped start wrote, and nothing else says it lapsed: this waits for that one deadline, and no more.
    yield* Effect.sleep(Duration.millis(Math.max(left, 0) + 1))
  })

/**
 * The start after one the copy did not finish: the built-in this build ships answers again, and `plugins.list` says which
 * copy was skipped, why, and the one command that drops it — never a folder of a person's to delete.
 */
const skippedOnNextStart = (draft: string) =>
  Effect.gen(function* () {
    assert.strictEqual(yield* answerOf('note.read'), 'note', 'the built-in runs again')
    const listed = yield* summaryOf('note')
    assert.isDefined(listed, 'the built-in is listed once')
    if (listed === undefined) return
    const why = listed.diagnostics.join('\n')
    assert.include(why, `the last start of the edited copy of note in ${draft} never finished`)
    assert.include(why, 'notre plugins edit undo note', 'the next step drops the copy, and never deletes a person’s folder')
    const active = yield* editsOf
    assert.include(String(active.edits.note), 'never finished', 'the boot reports the copy it does not run')
  })

/** The record of edited built-ins, written the way `plugins.edit.apply` will: one entry per built-in, with its draft and base. */
const writeRecord = (options: { readonly home: string; readonly text: string }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    yield* fs.makeDirectory(options.home, { recursive: true })
    yield* fs.writeFileString(path.join(options.home, 'plugin-overrides.json'), options.text)
  })

const entries = (rows: ReadonlyArray<{ readonly plugin: string; readonly directory: string }>) =>
  JSON.stringify({ overrides: rows.map(row => ({ ...row, base: 'sha256-1a2b3c' })) }, null, 2)

describe.concurrent('the record of edited built-ins a boot reads', () => {
  it.live(
    'a valid record makes the catalog import the copy, with the built-in’s own manifest and rights',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const path = yield* Path.Path
        const draft = path.join(dirs.root, 'drafts', 'note', 'files')
        yield* writeNotePackage({ directory: draft, answer: 'edited' })
        yield* writeRecord({ home: dirs.home, text: entries([{ plugin: 'note', directory: draft }]) })
        yield* session({
          home: dirs.home,
          profile: { project: dirs.project, builtins: catalog },
          use: Effect.gen(function* () {
            assert.strictEqual(yield* answerOf('note.read'), 'edited', 'the plugin of the copy is the one serving')
            const listed = yield* summaryOf('note')
            assert.isDefined(listed, 'the built-in is listed once')
            if (listed === undefined) return
            // The built-in's own declaration is what the entry still says: its version and its rights, never the copy's.
            assert.strictEqual(listed.kind, 'builtin')
            assert.strictEqual(listed.status, 'enabled')
            assert.strictEqual(listed.name, 'Note')
            assert.strictEqual(listed.version, '1.0.0', 'the version a person reads is the built-in’s own, not the copy’s')
            assert.deepStrictEqual(listed.permissions, ['operations'], 'a copy runs with the built-in’s rights, never ones it declares')
            assert.deepStrictEqual(listed.diagnostics, [], 'nothing is wrong with this copy, so nothing is reported')
            const active = yield* editsOf
            assert.isUndefined(active.edits.note, 'the copy of note serves, so no reason is reported for it')
            assert.isNull(active.editsUnreadable)
            assert.deepStrictEqual(active.members.note, ['note'], 'one copy of the built-in serves')
            // Every setup of the copy answered, so the start forgot its mark: the lease it kept while starting is gone, and
            // the renewal that kept it is not left writing it back.
            const fs = yield* FileSystem.FileSystem
            assert.isFalse(yield* fs.exists(markOf(dirs.home, 'note')), 'a start every setup of which answered leaves no mark')
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    boots,
  )

  it.live(
    'a copy that throws while loading is skipped, the built-in runs, and plugins.list says why',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const path = yield* Path.Path
        const draft = path.join(dirs.root, 'drafts', 'note', 'files')
        yield* writeNotePackage({
          directory: draft,
          answer: 'edited',
          entry: `import { Schema } from 'effect'

export const noteBuiltin = {
  id: 'note',
  description: 'The note this installation edited.',
  config: Schema.Struct({}),
  load: async () => {
    throw new Error('the edited note cannot start')
  },
}
`,
        })
        yield* writeRecord({ home: dirs.home, text: entries([{ plugin: 'note', directory: draft }]) })
        yield* session({
          home: dirs.home,
          profile: { project: dirs.project, builtins: catalog },
          use: Effect.gen(function* () {
            assert.strictEqual(yield* answerOf('note.read'), 'note', 'the built-in runs when its copy does not load')
            const listed = yield* summaryOf('note')
            assert.isDefined(listed)
            if (listed === undefined) return
            assert.strictEqual(listed.status, 'enabled', 'the built-in is what serves, and it serves')
            const why = listed.diagnostics.join('\n')
            assert.include(why, `the edited copy of note in ${draft} could not load`, 'plugins.list names the copy and where it is')
            assert.include(why, 'the edited note cannot start', 'it names what the copy said')
            assert.include(why, 'notre plugins edit start note', 'and the one next step')
            const active = yield* editsOf
            assert.include(String(active.edits.note), path.join(draft), 'the boot reports the same reason as data')
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    boots,
  )

  it.live(
    'the plugin manager’s own copy is skipped the same way, and the manager that runs reports it',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const path = yield* Path.Path
        const draft = path.join(dirs.root, 'drafts', 'plugin-manager', 'files')
        yield* writeBrokenManagerPackage(draft)
        yield* writeRecord({ home: dirs.home, text: entries([{ plugin: 'plugin-manager', directory: draft }]) })
        yield* session({
          home: dirs.home,
          profile: { project: dirs.project, builtins: catalog },
          use: Effect.gen(function* () {
            // The read that reports it is the manager's own: the copy that did not load is the one that would have served it.
            const listed = yield* summaryOf('plugin-manager')
            assert.isDefined(listed, 'the plugin manager runs from its own package')
            if (listed === undefined) return
            assert.strictEqual(listed.status, 'enabled')
            const why = listed.diagnostics.join('\n')
            assert.include(why, `the edited copy of plugin-manager in ${draft} could not load`)
            assert.include(why, 'the edited plugin manager does not import')
            const active = yield* editsOf
            assert.include(String(active.edits['plugin-manager']), path.join(draft))
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    boots,
  )

  it.live(
    'a record nothing can read is ignored with a reason, and the boot goes on',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const path = yield* Path.Path
        // A record whose fields a hand edit broke: the boot ignores the whole file rather than reading a half of it.
        yield* writeRecord({ home: dirs.home, text: JSON.stringify({ overrides: [{ plugin: 'note' }] }, null, 2) })
        yield* session({
          home: dirs.home,
          profile: { project: dirs.project, builtins: catalog },
          use: Effect.gen(function* () {
            assert.strictEqual(yield* answerOf('note.read'), 'note', 'the built-in runs anyway')
            const active = yield* editsOf
            assert.include(String(active.editsUnreadable), path.join(dirs.home, 'plugin-overrides.json'), 'the reason names the file')
            assert.include(String(active.editsUnreadable), 'not a record of edited built-in plugins')
            assert.deepStrictEqual(active.edits, {}, 'no copy is selected from a record nothing could read')
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    boots,
  )

  it.live(
    'a folder the record names that is not that built-in’s package is skipped, with what to do instead',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const path = yield* Path.Path
        const empty = path.join(dirs.root, 'drafts', 'note', 'files')
        yield* Effect.flatMap(Effect.service(FileSystem.FileSystem), fs => fs.makeDirectory(empty, { recursive: true }))
        yield* writeRecord({ home: dirs.home, text: entries([{ plugin: 'note', directory: empty }]) })
        yield* session({
          home: dirs.home,
          profile: { project: dirs.project, builtins: catalog },
          use: Effect.gen(function* () {
            assert.strictEqual(yield* answerOf('note.read'), 'note')
            const listed = yield* summaryOf('note')
            assert.isDefined(listed)
            if (listed === undefined) return
            const why = listed.diagnostics.join('\n')
            assert.include(why, `holds no plugin package`)
            assert.include(why, 'notre plugins edit apply note', 'the next step is a command, never a file to edit')
            assert.include(why, 'notre plugins edit undo note', 'and the way back to the built-in that ships')
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    boots,
  )
})

/** A start of the runtime in a child process, which is how a start that never finishes is stopped. */
const bootFixture = new URL('./fixtures/two-plugin-copy-boot.ts', import.meta.url).pathname

describe.concurrent('a copy of a built-in whose start did not finish', () => {
  it.live(
    'one whose first plugin sets up and second does not is skipped on the next start, which runs the built-in',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const path = yield* Path.Path
        const fs = yield* FileSystem.FileSystem
        const draft = path.join(dirs.root, 'drafts', 'note', 'files')
        const mark = markOf(dirs.home, 'note')
        yield* writeTwoPluginCopy({ directory: draft, first: 'answers', second: 'fails' })
        yield* writeRecord({ home: dirs.home, text: entries([{ plugin: 'note', directory: draft }]) })
        // The start that runs the copy: its first plugin answers, its second one does not set up.
        const said = yield* session({
          home: dirs.home,
          profile: { project: dirs.project, builtins: catalog },
          use: answerOf('note.read'),
        })
        assert.strictEqual(said, 'edited', 'the copy’s own plugin served that start')
        assert.isTrue(yield* fs.exists(mark), 'a start the copy did not finish leaves its mark behind')
        assert.include(yield* fs.readFileString(mark), draft, 'the mark names the copy it is about')
        // The start after it: the mark is still there, so the copy is skipped and the built-in serves.
        yield* session({ home: dirs.home, profile: { project: dirs.project, builtins: catalog }, use: skippedOnNextStart(draft) })
      }).pipe(Effect.provide(NodeServices.layer)),
    boots,
  )

  it.live(
    'one whose first plugin does not set up and second does is skipped on the next start, which runs the built-in',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const path = yield* Path.Path
        const fs = yield* FileSystem.FileSystem
        const draft = path.join(dirs.root, 'drafts', 'note', 'files')
        const mark = markOf(dirs.home, 'note')
        yield* writeTwoPluginCopy({ directory: draft, first: 'fails', second: 'answers' })
        yield* writeRecord({ home: dirs.home, text: entries([{ plugin: 'note', directory: draft }]) })
        // The start that runs the copy: its second plugin sets up, and the first one — the one that answers — does not.
        const served = yield* session({
          home: dirs.home,
          profile: { project: dirs.project, builtins: catalog },
          use: Effect.exit(answerOf('note.read')),
        })
        assert.strictEqual(served._tag, 'Failure', 'the plugin that answers never set up, so the copy answers nothing')
        assert.isTrue(yield* fs.exists(mark), 'one plugin setting up does not finish the start of the copy')
        yield* session({ home: dirs.home, profile: { project: dirs.project, builtins: catalog }, use: skippedOnNextStart(draft) })
      }).pipe(Effect.provide(NodeServices.layer)),
    boots,
  )

  it.live(
    'one whose second plugin never answers is skipped after the process was stopped, and the next start runs the built-in',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const dirs = yield* scratch
          const path = yield* Path.Path
          const fs = yield* FileSystem.FileSystem
          const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
          const draft = path.join(dirs.root, 'drafts', 'note', 'files')
          const mark = markOf(dirs.home, 'note')
          yield* writeTwoPluginCopy({ directory: draft, first: 'answers', second: 'never' })
          yield* writeRecord({ home: dirs.home, text: entries([{ plugin: 'note', directory: draft }]) })
          // A start of its own, stopped the way a person stops one that hangs: its first plugin set up, its second one
          // never answered, and neither of them ended the start.
          const child = yield* spawner.spawn(
            ChildProcess.make(process.execPath, [bootFixture, dirs.home], {
              cwd: path.join(import.meta.dirname, '..'),
              extendEnv: true,
              stdin: 'ignore',
              stderr: 'pipe',
              killSignal: 'SIGKILL',
            }),
          )
          yield* Effect.addFinalizer(() => child.kill({ killSignal: 'SIGKILL' }).pipe(Effect.ignore))
          // What the start says of itself, so a start that ends before it reaches the copy says why instead of only failing.
          const named = yield* Ref.make<ReadonlyArray<string>>([])
          yield* Effect.forkScoped(
            Stream.runForEach(child.stderr.pipe(Stream.decodeText(), Stream.splitLines), line => Ref.update(named, lines => [...lines, line])),
          )
          const setUp = yield* child.stdout.pipe(
            Stream.decodeText(),
            Stream.splitLines,
            Stream.filter(line => line.includes('of the copy set up')),
            Stream.runHead,
            Effect.timeoutOption('90 seconds'),
            Effect.map(Option.flatten),
          )
          assert.isTrue(Option.isSome(setUp), `the copy ran: its first plugin set up before the start hung (it said: ${(yield* Ref.get(named)).join(' / ')})`)
          yield* child.kill({ killSignal: 'SIGKILL' }).pipe(Effect.ignore)
          // The end of the start: Effect answers a process stopped by a signal as a failure of its own, which this start
          // is meant to end with.
          yield* child.exitCode.pipe(Effect.exit)
          assert.isTrue(yield* fs.exists(mark), 'a start nothing finished leaves its mark behind, whatever ended it')
          // The lease it left is what a boot reads first: while it holds, the start it was written for may still be going,
          // so the copy is not dropped for it. One lease later the start has to be over — nothing of that process runs —
          // and the same installation started again runs the built-in that ships.
          yield* afterLeaseLapses(mark)
          yield* session({ home: dirs.home, profile: { project: dirs.project, builtins: catalog }, use: skippedOnNextStart(draft) })
        }).pipe(Effect.provide(NodeServices.layer)),
      ),
    stopped,
  )
})
