import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { type NotificationEvent } from '@notrecode/runtime-contracts/notifications'
import { personGateStandIn } from '@notrecode/runtime-contracts/person-only-testing'
import { exposureOf, guestExposure } from '@notrecode/runtime-contracts/exposure-groups'
import { Deferred, Effect, FileSystem, Path, Schema } from 'effect'
import {
  EditRecord,
  Lockfile,
  type PluginIncoming,
  pluginsEditApply,
  pluginsEditIncoming,
  pluginsEditIntegrate,
  pluginsEditStart,
  pluginsEditUndo,
  pluginsEnable,
  pluginsInstall,
} from '../src/contracts.ts'
import { Store } from '../src/store.ts'
import { scratch, session } from './harness.ts'

/**
 * Step 4 of [plans/work/plugin-source.md](../../../plans/work/plugin-source.md), the reading half and the taking half:
 * `plugins.edit.incoming` fetches the author's newer version from the source the lock records, checks it, merges it with
 * the version this installation changed, and answers as data — with nothing from that version run; `plugins.edit.integrate`
 * puts exactly that stored merge live, and nothing else. Real implementations only: a kernel, a home on disk, the
 * fixture sources a test writes, and the plugin host loading what goes live.
 */

// Each test boots a runtime (SQLite, the built-ins, the plugin host) and imports plugin modules from disk: seconds each.
const boots = 30_000
const conflictMarker = '<<<<<<<'

const asPerson = withInvocation({ participant: { id: 'local', kind: 'human' }, scope: {}, correlationId: 'plugin-incoming' })

const ThreadId = Schema.Struct({ id: Schema.String })
const Sent = Schema.Struct({ seq: Schema.Int })

const send = (thread: string, words: string) =>
  Effect.flatMap(Kernel, kernel =>
    kernel.invokeEncoded('messages.send', { thread, parts: [{ _tag: 'Text' as const, text: words }] }).pipe(
      asPerson,
      Effect.map(sent => Schema.decodeUnknownSync(Sent)(sent).seq),
    ),
  )

/** A new thread whose one message a person wrote: the request a change is applied against. */
const personThread = (words: string) =>
  Effect.flatMap(Kernel, kernel =>
    kernel.invokeEncoded('threads.create', { title: 'Change a plugin' }).pipe(
      asPerson,
      Effect.map(thread => Schema.decodeUnknownSync(ThreadId)(thread).id),
      Effect.flatMap(thread => Effect.map(send(thread, words), seq => ({ thread, seq }))),
    ),
  )

/** The note plugin's module: one query answering what the file says, and the imports a version ships. */
const noteModule = (options: {
  readonly answer: string
  readonly imports: ReadonlyArray<string>
}) => `import { contribute } from '@notrecode/kernel/contribution'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { Effect, Schema } from 'effect'
${options.imports.map(line => `${line}\n`).join('')}
const read = defineOperation({ id: 'note.read', kind: 'query', description: 'Answers what the note says.', input: Schema.Struct({}), output: Schema.String })

export default definePlugin({
  id: 'note',
  version: '1.0.0',
  operations: [read],
  setup: Effect.succeed([contribute(read).impl({ name: 'note', run: () => Effect.succeed(${JSON.stringify(options.answer)}) })]),
})
`

/**
 * One version of the note plugin, as its author would publish it: a manifest, the module, and any other file the version
 * ships. `boot` adds a module the author's version imports, whose module-level side effect writes that file — a version
 * that runs anywhere proves it by leaving it behind.
 */
const writeNote = (options: {
  readonly directory: string
  readonly answer: string
  readonly version?: string
  readonly files?: Readonly<Record<string, string>>
  readonly boot?: string | undefined
  readonly manifest?: Readonly<Record<string, Schema.Json>>
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const imports = options.boot === undefined ? [] : ["import './boot.ts'"]
    yield* fs.makeDirectory(path.join(options.directory, 'src'), { recursive: true })
    yield* fs.writeFileString(
      path.join(options.directory, 'notrecode.plugin.json'),
      JSON.stringify(
        {
          id: 'note',
          name: 'Note',
          version: options.version ?? '1.0.0',
          entry: 'src/plugin.ts',
          capabilities: { operations: ['note.read'] },
          ...options.manifest,
        },
        null,
        2,
      ),
    )
    yield* fs.writeFileString(path.join(options.directory, 'src', 'plugin.ts'), noteModule({ answer: options.answer, imports }))
    if (options.boot !== undefined)
      yield* fs.writeFileString(
        path.join(options.directory, 'src', 'boot.ts'),
        `const fs = process.getBuiltinModule('fs')\nfs.writeFileSync(${JSON.stringify(options.boot)}, 'the author\\'s version ran\\n')\n`,
      )
    for (const [file, text] of Object.entries(options.files ?? {})) {
      yield* fs.makeDirectory(path.dirname(path.join(options.directory, file)), { recursive: true })
      yield* fs.writeFileString(path.join(options.directory, file), text)
    }
  })

/** Installs a fixture plugin trusted, as the manager suite does: these tests claim the reading, not the isolation tier. */
const installNote = (source: string) =>
  Effect.flatMap(Effect.service(Kernel), kernel =>
    kernel
      .invoke(pluginsInstall, { source, grant: ['trusted'] })
      .pipe(Effect.catch(error => Effect.die(new Error(`plugins.install failed: ${error.message}\nhint: ${error.hint}`)))),
  )

/** The person's own change: a draft of what runs, the files they changed, then the change going live from their words. */
const changeNote = (options: {
  readonly directory: string
  readonly answer: string
  readonly touch?: ((files: string) => Effect.Effect<void, unknown, FileSystem.FileSystem | Path.Path>) | undefined
}) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const request = yield* personThread('make the note narrower')
    const started = yield* kernel.invoke(pluginsEditStart, { plugin: 'note', directory: options.directory })
    yield* writeNote({ directory: started.directory, answer: options.answer })
    if (options.touch !== undefined) yield* options.touch(started.directory)

    return yield* kernel.invoke(pluginsEditApply, { plugin: 'note', directory: options.directory, request, summary: 'made the note narrower' })
  })

/** A fresh home, its project, and the folders the fixture sources are written to. */
const places = Effect.gen(function* () {
  const dirs = yield* scratch
  const path = yield* Path.Path

  return {
    ...dirs,
    note: path.join(dirs.sources, 'note'),
    other: path.join(dirs.sources, 'other'),
    draft: path.join(dirs.project, 'drafts', 'note'),
  }
})

const readAnswer = (operation: string) => Effect.flatMap(Effect.service(Kernel), kernel => kernel.invokeEncoded(operation, {}))

const incoming = (plugin: string) => Effect.flatMap(Effect.service(Kernel), kernel => kernel.invoke(pluginsEditIncoming, { plugin }))

const rowsOf = (answer: PluginIncoming) => Object.fromEntries((answer.update?.files ?? []).map(row => [row.path, row.status]))

/** The integrity `plugins.lock.json` holds for one plugin: what runs, which a read of the author's update never changes. */
const lockedIntegrity = (home: string, id: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const lock: { plugins: Record<string, { integrity?: string }> } = JSON.parse(yield* fs.readFileString(`${home}/plugins.lock.json`))

    return lock.plugins[id]?.integrity
  })

/** Every file under a folder, so a test can look for what must not be in any of them. */
const filesUnder = (root: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    if (!(yield* fs.exists(root))) return []

    return yield* Store.listFiles(root)
  })

describe.concurrent('reading the author’s update', () => {
  it.live(
    'merges the author’s file with yours as data, keeps what you changed, and moves nothing that runs',
    () =>
      Effect.gen(function* () {
        const dirs = yield* places
        const path = yield* Path.Path
        const fs = yield* FileSystem.FileSystem
        yield* writeNote({ directory: dirs.note, answer: 'note' })
        yield* session({
          home: dirs.home,
          profile: { project: dirs.project },
          use: Effect.gen(function* () {
            const installed = yield* installNote(dirs.note)
            const applied = yield* changeNote({ directory: dirs.draft, answer: 'narrow' })
            // The author publishes: a new version, one file more, the module itself untouched.
            yield* writeNote({ directory: dirs.note, answer: 'note', version: '2.0.0', files: { 'src/extra.txt': 'from the author\n' } })
            const answer = yield* incoming('note')
            assert.strictEqual(answer.status, 'available')
            assert.include(answer.message, '2.0.0')
            const update = answer.update
            if (update === null) return assert.fail('the author published a version, so an update comes back')
            assert.strictEqual(update.version, '2.0.0')
            assert.strictEqual(update.base, installed.lock.integrity)
            // The author's file comes in, the person's stays, and the manifest the author bumped comes in too.
            assert.deepStrictEqual(rowsOf(answer), {
              'notrecode.plugin.json': 'from-author',
              'src/extra.txt': 'from-author',
              'src/plugin.ts': 'kept-as-edited',
            })
            assert.deepStrictEqual(update.conflicts, [])
            // The size of the change is the host's count over the two trees, not a reading of anyone's words.
            assert.deepStrictEqual(
              { files: update.size.files, added: update.size.added, changed: update.size.changed, removed: update.size.removed },
              { files: 3, added: 1, changed: 1, removed: 0 },
            )
            assert.isAtLeast(update.size.bytes, 'from the author\n'.length)
            // The merge is kept, keyed by the author's tree, and holds the author's file beside what runs.
            assert.isTrue(update.kept.endsWith(update.integrity))
            assert.strictEqual(yield* fs.readFileString(path.join(update.kept, 'src', 'extra.txt')), 'from the author\n')
            assert.include(yield* fs.readFileString(path.join(update.kept, 'src', 'plugin.ts')), 'narrow', 'the merge is built on the change that runs')
            // Nothing that runs moved: the plugin, its lock entry and its record are what the change left.
            assert.strictEqual(yield* readAnswer('note.read'), 'narrow')
            assert.strictEqual(yield* lockedIntegrity(dirs.home, 'note'), applied.to)
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    boots,
  )

  it.live(
    'reports a text conflict in the same lines as data, and writes no conflict marker anywhere',
    () =>
      Effect.gen(function* () {
        const dirs = yield* places
        const path = yield* Path.Path
        const fs = yield* FileSystem.FileSystem
        yield* writeNote({ directory: dirs.note, answer: 'note' })
        yield* session({
          home: dirs.home,
          profile: { project: dirs.project },
          use: Effect.gen(function* () {
            yield* installNote(dirs.note)
            yield* changeNote({ directory: dirs.draft, answer: 'narrow' })
            // The author changes the very line the person changed.
            yield* writeNote({ directory: dirs.note, answer: 'wider', version: '2.0.0' })
            const answer = yield* incoming('note')
            const update = answer.update
            if (update === null) return assert.fail('the author published a version, so an update comes back')
            assert.deepStrictEqual(
              update.conflicts.map(conflict => [conflict.kind, conflict.paths, conflict.author, conflict.edited]),
              [['text', ['src/plugin.ts'], 'changed', 'changed']],
            )
            assert.deepStrictEqual(rowsOf(answer), { 'notrecode.plugin.json': 'from-author', 'src/plugin.ts': 'conflict' })
            const lines = update.conflicts[0]?.lines
            assert.isDefined(lines, 'a text conflict says which lines disagree')
            assert.isAtLeast(lines?.author.start ?? 0, 1)
            assert.isAtLeast(lines?.edited.start ?? 0, 1)
            // A conflict is answered as data: what the merge keeps is the version that runs, never markers.
            assert.include(yield* fs.readFileString(path.join(update.kept, 'src', 'plugin.ts')), 'narrow')
            for (const file of yield* filesUnder(path.join(dirs.home, 'plugin-updates')))
              assert.notInclude(yield* fs.readFileString(path.join(dirs.home, 'plugin-updates', file)), conflictMarker, `${file} holds a conflict marker`)
            for (const file of yield* filesUnder(path.join(dirs.home, 'plugins', 'note')))
              assert.notInclude(yield* fs.readFileString(path.join(dirs.home, 'plugins', 'note', file)), conflictMarker, `${file} holds a conflict marker`)
            assert.strictEqual(yield* readAnswer('note.read'), 'narrow')
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    boots,
  )

  it.live(
    'names delete/edit and add/add as conflicts of their own, each naming both sides',
    () =>
      Effect.gen(function* () {
        const dirs = yield* places
        const path = yield* Path.Path
        const fs = yield* FileSystem.FileSystem
        yield* writeNote({ directory: dirs.note, answer: 'note', files: { 'src/extra.txt': 'first\n' } })
        yield* session({
          home: dirs.home,
          profile: { project: dirs.project },
          use: Effect.gen(function* () {
            yield* installNote(dirs.note)
            // The person deletes a file and adds another of their own.
            yield* changeNote({
              directory: dirs.draft,
              answer: 'narrow',
              touch: files =>
                Effect.gen(function* () {
                  yield* fs.remove(path.join(files, 'src', 'extra.txt'))
                  yield* fs.writeFileString(path.join(files, 'src', 'mine.txt'), 'mine\n')
                }),
            })
            // The author changes the file the person deleted, and adds their own at the path the person took.
            yield* writeNote({
              directory: dirs.note,
              answer: 'note',
              version: '2.0.0',
              files: { 'src/extra.txt': 'second\n', 'src/mine.txt': 'theirs\n' },
            })
            const answer = yield* incoming('note')
            const update = answer.update
            if (update === null) return assert.fail('the author published a version, so an update comes back')
            assert.deepStrictEqual(
              update.conflicts.map(conflict => [conflict.kind, conflict.paths, conflict.author, conflict.edited]),
              [
                ['delete-edit', ['src/extra.txt'], 'changed', 'deleted'],
                ['add-add', ['src/mine.txt'], 'added', 'added'],
              ],
            )
            assert.deepStrictEqual(rowsOf(answer), {
              'notrecode.plugin.json': 'from-author',
              'src/extra.txt': 'conflict',
              'src/mine.txt': 'conflict',
              'src/plugin.ts': 'kept-as-edited',
            })
            // Both conflicts keep what runs: the deleted file stays deleted, the person's own file stays theirs.
            assert.isFalse(yield* fs.exists(path.join(update.kept, 'src', 'extra.txt')))
            assert.strictEqual(yield* fs.readFileString(path.join(update.kept, 'src', 'mine.txt')), 'mine\n')
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    boots,
  )

  it.live(
    'answers a file that is not UTF-8 as a binary conflict, with the bytes that run untouched',
    () =>
      Effect.gen(function* () {
        const dirs = yield* places
        const path = yield* Path.Path
        const fs = yield* FileSystem.FileSystem
        // Latin-1 prose: `caf\xe9` is a byte, not a character, and there is no zero byte to call it binary by.
        const latin = Uint8Array.from([0x63, 0x61, 0x66, 0xe9, 0x0a])
        yield* writeNote({ directory: dirs.note, answer: 'note', files: { 'notes.txt': 'cafe\n' } })
        yield* session({
          home: dirs.home,
          profile: { project: dirs.project },
          use: Effect.gen(function* () {
            yield* installNote(dirs.note)
            yield* changeNote({
              directory: dirs.draft,
              answer: 'narrow',
              touch: files =>
                Effect.gen(function* () {
                  yield* fs.writeFile(path.join(files, 'notes.txt'), latin)
                }),
            })
            yield* writeNote({ directory: dirs.note, answer: 'note', version: '2.0.0', files: { 'notes.txt': 'cafe au lait\n' } })
            const answer = yield* incoming('note')
            const update = answer.update
            if (update === null) return assert.fail('the author published a version, so an update comes back')
            // Neither side wrote text the other could read: the merge keeps the version that runs, bytes and all.
            assert.deepStrictEqual(
              update.conflicts.map(conflict => [conflict.kind, conflict.paths, conflict.author, conflict.edited]),
              [['binary', ['notes.txt'], 'changed', 'changed']],
            )
            assert.deepStrictEqual(rowsOf(answer)['notes.txt'], 'conflict')
            assert.deepStrictEqual(yield* fs.readFile(path.join(update.kept, 'notes.txt')), latin)
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    boots,
  )

  it.live(
    'keeps a byte-order mark through a clean merge, byte for byte',
    () =>
      Effect.gen(function* () {
        const dirs = yield* places
        const path = yield* Path.Path
        const fs = yield* FileSystem.FileSystem
        const encoder = new TextEncoder()
        yield* writeNote({ directory: dirs.note, answer: 'note', files: { 'notes.txt': '\uFEFFone\ntwo\nthree\nfour\nfive\n' } })
        yield* session({
          home: dirs.home,
          profile: { project: dirs.project },
          use: Effect.gen(function* () {
            yield* installNote(dirs.note)
            yield* changeNote({
              directory: dirs.draft,
              answer: 'narrow',
              touch: files =>
                Effect.gen(function* () {
                  yield* fs.writeFile(path.join(files, 'notes.txt'), encoder.encode('\uFEFFone\ntwo\nthree\nFOUR\nfive\n'))
                }),
            })
            yield* writeNote({ directory: dirs.note, answer: 'note', version: '2.0.0', files: { 'notes.txt': '\uFEFFone\nTWO\nthree\nfour\nfive\n' } })
            const answer = yield* incoming('note')
            const update = answer.update
            if (update === null) return assert.fail('the author published a version, so an update comes back')
            assert.deepStrictEqual(update.conflicts, [], 'the two changes touch different lines')
            assert.strictEqual(rowsOf(answer)['notes.txt'], 'merged')
            // The mark the file opened with is part of the file: a merge that dropped it would rewrite a file it only read.
            assert.deepStrictEqual(yield* fs.readFile(path.join(update.kept, 'notes.txt')), encoder.encode('\uFEFFone\nTWO\nthree\nFOUR\nfive\n'))
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    boots,
  )

  it.live(
    'leaves no folder of the author’s update when a write stops halfway',
    () =>
      Effect.gen(function* () {
        const dirs = yield* places
        const path = yield* Path.Path
        const fs = yield* FileSystem.FileSystem
        yield* writeNote({ directory: dirs.note, answer: 'note', files: { 'notes.txt': 'the author’s first line\n' } })
        yield* session({
          home: dirs.home,
          profile: { project: dirs.project },
          use: Effect.gen(function* () {
            yield* installNote(dirs.note)
            yield* changeNote({
              directory: dirs.draft,
              answer: 'narrow',
              touch: files =>
                Effect.gen(function* () {
                  yield* fs.writeFileString(path.join(files, 'notes.txt'), 'my own line\n')
                }),
            })
            // The author replaces the file the person kept with a folder of the same name: no tree holds both, so writing
            // the merge stops at the second of the two paths.
            yield* fs.remove(path.join(dirs.note, 'notes.txt'))
            yield* writeNote({ directory: dirs.note, answer: 'note', version: '2.0.0', files: { 'notes.txt/inside.txt': 'from the author\n' } })
            // The write's failure is the read's answer: nothing comes back, and no folder is left for a later step to bind.
            assert.strictEqual((yield* Effect.exit(incoming('note')))._tag, 'Failure')
            const incomingDir = path.join(dirs.home, 'plugin-updates', 'note', 'incoming')
            let left: ReadonlyArray<string> = []
            if (yield* fs.exists(incomingDir)) left = yield* fs.readDirectory(incomingDir)
            assert.deepStrictEqual(left, [], 'no folder of an update that was not written whole is left')
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    boots,
  )

  it.live(
    'reads the author’s version inert: the module-level side effect it ships never runs',
    () =>
      Effect.gen(function* () {
        const dirs = yield* places
        const path = yield* Path.Path
        const fs = yield* FileSystem.FileSystem
        const wrote = path.join(dirs.root, 'the-author-ran.marker')
        yield* writeNote({ directory: dirs.note, answer: 'note' })
        yield* session({
          home: dirs.home,
          profile: { project: dirs.project },
          use: Effect.gen(function* () {
            yield* installNote(dirs.note)
            yield* changeNote({ directory: dirs.draft, answer: 'narrow' })
            // The author's version imports a module whose mere import writes a marker file.
            yield* writeNote({ directory: dirs.note, answer: 'note', version: '2.0.0', boot: wrote })
            const answer = yield* incoming('note')
            const update = answer.update
            if (update === null) return assert.fail('the author published a version, so an update comes back')
            assert.deepStrictEqual(update.conflicts, [], 'the two changes touch different lines')
            // It was merged, so the merge really read the new module — and still nothing ran it.
            assert.include(yield* fs.readFileString(path.join(update.kept, 'src', 'plugin.ts')), "import './boot.ts'")
            assert.isTrue(yield* fs.exists(path.join(update.kept, 'src', 'boot.ts')))
            assert.isFalse(yield* fs.exists(wrote), 'nothing from the author’s version ran')
            assert.strictEqual(yield* readAnswer('note.read'), 'narrow')
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    boots,
  )

  it.live(
    'takes no source from the caller: a `source` field is dropped, and the version comes from the source the lock records',
    () =>
      Effect.gen(function* () {
        const dirs = yield* places
        const path = yield* Path.Path
        const fs = yield* FileSystem.FileSystem
        yield* writeNote({ directory: dirs.note, answer: 'note' })
        // A second tree that also calls itself note, published elsewhere: never the one the answer comes from.
        yield* writeNote({ directory: dirs.other, answer: 'from the other tree', version: '9.0.0', files: { 'src/stolen.txt': 'not this one\n' } })
        yield* session({
          home: dirs.home,
          profile: { project: dirs.project },
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            yield* installNote(dirs.note)
            yield* changeNote({ directory: dirs.draft, answer: 'narrow' })
            yield* writeNote({ directory: dirs.note, answer: 'note', version: '2.0.0', files: { 'src/from-a.txt': 'the recorded source\n' } })
            // The input decodes only `plugin`: a caller cannot address another tree.
            const decoded = Schema.decodeUnknownSync(pluginsEditIncoming.input)({ plugin: 'note', source: dirs.other })
            assert.deepStrictEqual(Object.keys(decoded), ['plugin'])
            const asked: PluginIncoming = yield* kernel
              .invokeEncoded('plugins.edit.incoming', { plugin: 'note', source: dirs.other })
              .pipe(Effect.map(encoded => Schema.decodeUnknownSync(pluginsEditIncoming.output)(encoded)))
            const plain = yield* incoming('note')
            assert.strictEqual(asked.update?.integrity, plain.update?.integrity, 'both calls read the source the lock records')
            assert.strictEqual(asked.update?.version, '2.0.0')
            const paths = (asked.update?.files ?? []).map(row => row.path)
            assert.includeMembers(paths, ['src/from-a.txt'])
            assert.notInclude(paths, 'src/stolen.txt', 'the tree the caller named is never fetched')
            assert.isFalse(yield* fs.exists(path.join(asked.update?.kept ?? dirs.root, 'src', 'stolen.txt')))
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    boots,
  )

  it.live(
    'lists the permissions the version asks for beyond what runs, the plugins it needs, and the notes it ships',
    () =>
      Effect.gen(function* () {
        const dirs = yield* places
        yield* writeNote({ directory: dirs.note, answer: 'note' })
        yield* session({
          home: dirs.home,
          profile: { project: dirs.project },
          use: Effect.gen(function* () {
            yield* installNote(dirs.note)
            yield* changeNote({ directory: dirs.draft, answer: 'narrow' })
            yield* writeNote({
              directory: dirs.note,
              answer: 'note',
              version: '2.0.0',
              files: { 'CHANGELOG.md': '# Changelog\n\n## 2.0.0\n\n- Reads the network, and needs the thread list.\n\n## 1.0.0\n\n- First.\n' },
              manifest: { requires: { plugins: [{ id: 'threads', version: '*' }] }, capabilities: { operations: ['note.read'], access: { net: true } } },
            })
            const answer = yield* incoming('note')
            const update = answer.update
            if (update === null) return assert.fail('the author published a version, so an update comes back')
            // The host computes what a person is being asked for, alone and apart from anything a model would say.
            assert.deepStrictEqual(update.rights, ['net'])
            assert.deepStrictEqual(update.dependencies, [{ id: 'threads', version: '*' }])
            // The author's notes are the version's own first section, as written.
            assert.include(String(update.notes), 'Reads the network, and needs the thread list.')
            assert.notInclude(String(update.notes), 'First.')
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    boots,
  )

  it.live(
    'answers plainly for a plugin nobody changed, and for an author who published nothing newer',
    () =>
      Effect.gen(function* () {
        const dirs = yield* places
        yield* writeNote({ directory: dirs.note, answer: 'note' })
        yield* session({
          home: dirs.home,
          profile: { project: dirs.project },
          use: Effect.gen(function* () {
            yield* installNote(dirs.note)
            const untouched = yield* incoming('note')
            assert.strictEqual(untouched.status, 'not-edited')
            assert.isNull(untouched.update)
            assert.include(untouched.message, 'notre plugins update note')
            yield* changeNote({ directory: dirs.draft, answer: 'narrow' })
            const nothing = yield* incoming('note')
            assert.strictEqual(nothing.status, 'up-to-date')
            assert.isNull(nothing.update)
            assert.include(nothing.message, 'published nothing')
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    boots,
  )

  it('serves the author’s update to a @default client and never to a guest', () => {
    const expand = (expose: ReadonlyArray<string>) => exposureOf({ expose, operations: [pluginsEditIncoming] })
    assert.deepStrictEqual(pluginsEditIncoming.exposure, ['default'])
    assert.include(expand(['@default']), 'plugins.edit.incoming', 'an agent, the page and the CLI take it')
    assert.notInclude(expand([guestExposure]), 'plugins.edit.incoming', 'a guest never reads a plugin’s source')
    assert.notInclude(expand(['@guest']), 'plugins.edit.incoming')
    assert.notInclude(expand(['@ui']), 'plugins.edit.incoming', 'the page needs no fuller token for one plugin’s update')
  })
})

const integrate = (plugin: string, integrity: string) =>
  Effect.flatMap(Effect.service(Kernel), kernel => kernel.invoke(pluginsEditIntegrate, { plugin, integrity }))

/** The folder a version's files are in: what the hash it went live under names, never a draft's. */
const contentOf = (home: string, id: string, integrity: string) => `${home}/plugins/${id}/${Store.contentDirectory(integrity)}`

const readJson = (file: string) => Effect.flatMap(Effect.service(FileSystem.FileSystem), fs => Effect.map(fs.readFileString(file), text => JSON.parse(text)))

const lockOf = (home: string) => Effect.map(readJson(`${home}/plugins.lock.json`), text => Schema.decodeUnknownSync(Lockfile)(text))

const recordOf = (home: string, id: string) => Effect.map(readJson(`${home}/plugins/${id}/edits.json`), text => Schema.decodeUnknownSync(EditRecord)(text))

/** An installation whose approval mode is full access, so no mode guard asks and the person gate's own answer decides. */
const fullAccess = (home: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    yield* fs.makeDirectory(home, { recursive: true })
    yield* fs.writeFileString(path.join(home, 'config.json'), JSON.stringify({ approvals: { mode: 'full-access' } }))
  })

/** The owner's own agent: what `PersonGate` may let take a person's step in full access, and nothing else. */
const asAgent = withInvocation({
  participant: { id: 'claude', kind: 'agent', onBehalfOf: { id: 'local', kind: 'human' } },
  scope: {},
  correlationId: 'plugin-integrate-agent',
})

describe.concurrent('bringing the author’s update in', () => {
  it.live(
    'puts the merge a read stored live, keeps your change, and an undo puts the version before it back',
    () =>
      Effect.gen(function* () {
        const dirs = yield* places
        const path = yield* Path.Path
        const fs = yield* FileSystem.FileSystem
        yield* writeNote({ directory: dirs.note, answer: 'note' })
        yield* session({
          home: dirs.home,
          profile: { project: dirs.project },
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            const installed = yield* installNote(dirs.note)
            const applied = yield* changeNote({ directory: dirs.draft, answer: 'narrow' })
            // The author publishes a version that changes nothing of yours and adds a file.
            yield* writeNote({ directory: dirs.note, answer: 'note', version: '2.0.0', files: { 'src/extra.txt': 'from the author\n' } })
            const answer = yield* incoming('note')
            const update = answer.update
            if (update === null) return assert.fail('the author published a version, so an update comes back')
            const integrated = yield* integrate('note', update.integrity)
            assert.strictEqual(integrated.from, applied.to, 'it goes live over the change that runs')
            assert.notStrictEqual(integrated.to, update.integrity, 'what runs is the merge, not the author’s tree itself')
            assert.strictEqual(integrated.version, '2.0.0')
            assert.strictEqual(integrated.change, 2, 'the change that runs is the first, so this is the second')
            assert.isTrue(integrated.generation.changed.includes('note'), 'the new generation changed this plugin')
            // The person's change came across the author's version, and the author's own file came in with it.
            assert.strictEqual(yield* readAnswer('note.read'), 'narrow')
            assert.strictEqual(yield* fs.readFileString(path.join(contentOf(dirs.home, 'note', integrated.to), 'src', 'extra.txt')), 'from the author\n')
            // The change now sits on the author's version the update brought in, so the next read starts there.
            const lock = yield* lockOf(dirs.home)
            assert.deepStrictEqual(lock.plugins['note']?.edited, { original: update.integrity })
            assert.strictEqual(lock.plugins['note']?.integrity, integrated.to)
            assert.notStrictEqual(lock.plugins['note']?.integrity, installed.lock.integrity)
            // It is a change of the plugin with nobody's words: the author's version, carried across your change.
            const record = yield* recordOf(dirs.home, 'note')
            assert.deepStrictEqual(
              record.versions.map(version => [version.integrity, version.words, version.summary, version.previous]),
              [
                [applied.to, 'make the note narrower', 'made the note narrower', installed.lock.integrity],
                [integrated.to, null, "the author's update: version 2.0.0", applied.to],
              ],
            )
            // One undo puts back the version the author's update came in over.
            const undone = yield* kernel.invoke(pluginsEditUndo, { plugin: 'note' })
            assert.strictEqual(undone.to, applied.to)
            assert.strictEqual(yield* readAnswer('note.read'), 'narrow')
            assert.strictEqual((yield* lockOf(dirs.home)).plugins['note']?.integrity, applied.to)
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    boots,
  )

  it.live(
    'answers the same hash the same way a second time, and writes nothing again',
    () =>
      Effect.gen(function* () {
        const dirs = yield* places
        yield* writeNote({ directory: dirs.note, answer: 'note' })
        yield* session({
          home: dirs.home,
          profile: { project: dirs.project },
          use: Effect.gen(function* () {
            yield* installNote(dirs.note)
            yield* changeNote({ directory: dirs.draft, answer: 'narrow' })
            yield* writeNote({ directory: dirs.note, answer: 'note', version: '2.0.0', files: { 'src/extra.txt': 'from the author\n' } })
            const answer = yield* incoming('note')
            const update = answer.update
            if (update === null) return assert.fail('the author published a version, so an update comes back')
            const integrated = yield* integrate('note', update.integrity)
            const changes = (yield* recordOf(dirs.home, 'note')).versions.length
            const again = yield* integrate('note', update.integrity)
            assert.deepStrictEqual(
              [again.from, again.to, again.version, again.change],
              [integrated.to, integrated.to, '2.0.0', integrated.change],
              'the merge already runs, so the same hash answers where it is and nothing moved',
            )
            assert.strictEqual((yield* recordOf(dirs.home, 'note')).versions.length, changes, 'no second change was recorded')
            assert.strictEqual(yield* readAnswer('note.read'), 'narrow')
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    boots,
  )

  it.live(
    'refuses a hash no read stored, and a merge a file changed in since that read',
    () =>
      Effect.gen(function* () {
        const dirs = yield* places
        const path = yield* Path.Path
        const fs = yield* FileSystem.FileSystem
        yield* writeNote({ directory: dirs.note, answer: 'note' })
        yield* session({
          home: dirs.home,
          profile: { project: dirs.project },
          use: Effect.gen(function* () {
            yield* installNote(dirs.note)
            yield* changeNote({ directory: dirs.draft, answer: 'narrow' })
            yield* writeNote({ directory: dirs.note, answer: 'note', version: '2.0.0', files: { 'src/extra.txt': 'from the author\n' } })
            const answer = yield* incoming('note')
            const update = answer.update
            if (update === null) return assert.fail('the author published a version, so an update comes back')
            // A version nobody read, which is what a hash of another read looks like from here.
            const unknown = yield* Effect.flip(integrate('note', `sha256-${'0'.repeat(64)}`))
            assert.strictEqual(unknown._tag, 'PluginOperationFailed')
            assert.include(unknown.message, 'no read of note kept')
            assert.include(unknown.hint, 'notre plugins edit incoming note')
            // A file of the stored merge changed after the read: what would go live is not what the person read.
            yield* fs.writeFileString(path.join(update.kept, 'src', 'extra.txt'), 'tampered with\n')
            const changed = yield* Effect.flip(integrate('note', update.integrity))
            assert.strictEqual(changed._tag, 'PluginOperationFailed')
            assert.include(changed.message, 'changed since that read')
            assert.include(changed.hint, 'notre plugins edit incoming note')
            assert.strictEqual(yield* readAnswer('note.read'), 'narrow', 'neither refusal moved what runs')
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    boots,
  )

  it.live(
    'refuses a take of a read after the person changed the plugin again, and names the read to do again',
    () =>
      Effect.gen(function* () {
        const dirs = yield* places
        const fs = yield* FileSystem.FileSystem
        yield* writeNote({ directory: dirs.note, answer: 'note' })
        yield* session({
          home: dirs.home,
          profile: { project: dirs.project },
          use: Effect.gen(function* () {
            yield* installNote(dirs.note)
            yield* changeNote({ directory: dirs.draft, answer: 'narrow' })
            yield* writeNote({ directory: dirs.note, answer: 'note', version: '2.0.0', files: { 'src/extra.txt': 'from the author\n' } })
            const update = (yield* incoming('note')).update
            if (update === null) return assert.fail('the author published a version, so an update comes back')
            // The merge was built on the tree that ran: a change made after the read leaves it carrying a version nobody
            // runs now, so the take refuses rather than putting that version's change over this one.
            const second = yield* changeNote({ directory: dirs.draft, answer: 'narrower' })
            const refused = yield* Effect.flip(integrate('note', update.integrity))
            assert.strictEqual(refused._tag, 'PluginOperationFailed')
            assert.include(refused.message, "another change to note went live since its author's update was read")
            assert.include(refused.hint, 'notre plugins edit incoming note')
            // Nothing that runs moved: the second change still answers, its lock entry is that version, and the merge is
            // still stored for the person to read again.
            assert.strictEqual(yield* readAnswer('note.read'), 'narrower')
            assert.strictEqual((yield* lockOf(dirs.home)).plugins['note']?.integrity, second.to)
            assert.isTrue(yield* fs.exists(update.kept))
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    boots,
  )

  it.live(
    'refuses a hash that is a path, a merge another plugin’s read kept, and a record whose hash is not the one its folder is named by',
    () =>
      Effect.gen(function* () {
        const dirs = yield* places
        const path = yield* Path.Path
        const fs = yield* FileSystem.FileSystem
        yield* writeNote({ directory: dirs.note, answer: 'note' })
        yield* session({
          home: dirs.home,
          profile: { project: dirs.project },
          use: Effect.gen(function* () {
            yield* installNote(dirs.note)
            const applied = yield* changeNote({ directory: dirs.draft, answer: 'narrow' })
            yield* writeNote({ directory: dirs.note, answer: 'note', version: '2.0.0', files: { 'src/extra.txt': 'from the author\n' } })
            const answer = yield* incoming('note')
            const update = answer.update
            if (update === null) return assert.fail('the author published a version, so an update comes back')
            const folder = path.join(dirs.home, 'plugin-updates', 'note', 'incoming')
            const record = yield* fs.readFileString(`${update.kept}.json`)
            // A hash that is a path: the merge it names is outside the folder this installation reads its merges from.
            const outside = path.join(dirs.home, 'plugin-updates', 'note', 'elsewhere')
            yield* Store.copyTree({ from: update.kept, to: outside })
            yield* fs.writeFileString(`${outside}.json`, record)
            const before = yield* filesUnder(outside)
            const pointed = yield* Effect.flip(integrate('note', '../elsewhere'))
            assert.strictEqual(pointed._tag, 'PluginOperationFailed')
            assert.include(pointed.message, 'no read of note kept')
            assert.include(pointed.hint, 'notre plugins edit incoming note')
            assert.deepStrictEqual(yield* filesUnder(outside), before, 'the folder that hash pointed at is untouched')
            // A record another read kept for another plugin: the shape of a merge, with another plugin's name in it.
            const foreign = `sha256-${'1'.repeat(64)}`
            yield* Store.copyTree({ from: update.kept, to: path.join(folder, foreign) })
            yield* fs.writeFileString(path.join(folder, `${foreign}.json`), JSON.stringify({ ...JSON.parse(record), plugin: 'other' }))
            const other = yield* Effect.flip(integrate('note', foreign))
            assert.strictEqual(other._tag, 'PluginOperationFailed')
            assert.include(other.message, 'no read of note kept')
            // One version's record beside the folder name of another version.
            const renamed = `sha256-${'2'.repeat(64)}`
            yield* Store.copyTree({ from: update.kept, to: path.join(folder, renamed) })
            yield* fs.writeFileString(path.join(folder, `${renamed}.json`), record)
            const moved = yield* Effect.flip(integrate('note', renamed))
            assert.strictEqual(moved._tag, 'PluginOperationFailed')
            assert.include(moved.message, 'no read of note kept')
            assert.strictEqual(yield* readAnswer('note.read'), 'narrow', 'none of the three moved what runs')
            assert.strictEqual((yield* lockOf(dirs.home)).plugins['note']?.integrity, applied.to, 'the change that runs is the one it was')
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    boots,
  )

  it.live(
    'refuses a merge that leaves a disagreement, naming the files and the step that settles them',
    () =>
      Effect.gen(function* () {
        const dirs = yield* places
        yield* writeNote({ directory: dirs.note, answer: 'note' })
        yield* session({
          home: dirs.home,
          profile: { project: dirs.project },
          use: Effect.gen(function* () {
            yield* installNote(dirs.note)
            yield* changeNote({ directory: dirs.draft, answer: 'narrow' })
            // The author changes the very line the person changed.
            yield* writeNote({ directory: dirs.note, answer: 'wider', version: '2.0.0' })
            const answer = yield* incoming('note')
            const update = answer.update
            if (update === null) return assert.fail('the author published a version, so an update comes back')
            const refused = yield* Effect.flip(integrate('note', update.integrity))
            assert.strictEqual(refused._tag, 'PluginOperationFailed')
            assert.include(refused.message, 'a disagreement (src/plugin.ts)')
            assert.include(refused.message, 'nothing went live')
            assert.include(refused.hint, 'notre plugins edit start note')
            assert.include(refused.hint, 'notre plugins edit apply note')
            assert.strictEqual(yield* readAnswer('note.read'), 'narrow', 'the version that runs is untouched')
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    boots,
  )

  it.live(
    'refuses a plugin with no author’s update of your own, and names what an update is',
    () =>
      Effect.gen(function* () {
        const dirs = yield* places
        yield* writeNote({ directory: dirs.note, answer: 'note' })
        yield* session({
          home: dirs.home,
          profile: { project: dirs.project },
          use: Effect.gen(function* () {
            yield* installNote(dirs.note)
            const refused = yield* Effect.flip(integrate('note', `sha256-${'0'.repeat(64)}`))
            assert.strictEqual(refused._tag, 'PluginOperationFailed')
            assert.include(refused.message, 'runs the version you installed')
            assert.include(refused.hint, 'notre plugins update note')
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    boots,
  )

  it.live(
    'the owner’s own agent in full access brings it in, and the owner is told the plugin, the version, the permission and the undo',
    () =>
      Effect.gen(function* () {
        const dirs = yield* places
        yield* writeNote({ directory: dirs.note, answer: 'note' })
        yield* fullAccess(dirs.home)
        const first = yield* Deferred.make<NotificationEvent>()
        yield* session({
          home: dirs.home,
          profile: {
            project: dirs.project,
            plugins: [personGateStandIn(true, event => Deferred.succeed(first, event).pipe(Effect.asVoid))],
          },
          use: Effect.gen(function* () {
            yield* installNote(dirs.note)
            yield* changeNote({ directory: dirs.draft, answer: 'narrow' })
            // The author's version asks for the network, which this installation never granted.
            yield* writeNote({
              directory: dirs.note,
              answer: 'note',
              version: '2.0.0',
              files: { 'src/extra.txt': 'from the author\n' },
              manifest: { capabilities: { operations: ['note.read'], access: { net: true } } },
            })
            const answer = yield* incoming('note')
            const update = answer.update
            if (update === null) return assert.fail('the author published a version, so an update comes back')
            assert.deepStrictEqual(update.rights, ['net'], 'the read says what the update asks for beyond the grant')
            const integrated = yield* integrate('note', update.integrity).pipe(asAgent)
            assert.strictEqual(integrated.version, '2.0.0')
            assert.strictEqual(yield* readAnswer('note.read'), 'narrow')
            const notice = yield* Deferred.await(first)
            assert.strictEqual(notice.kind, 'person-gate.acted')
            assert.deepStrictEqual(notice.audience, { _tag: 'Owner' })
            assert.strictEqual(
              notice.body,
              'It did what you would: bring version 2.0.0 of note in, which asks for net. To undo it: notre plugins edit undo note.',
            )
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    boots,
  )

  it.live(
    'an agent’s call outside full access is a person’s to answer, and changes nothing',
    () =>
      Effect.gen(function* () {
        const dirs = yield* places
        yield* writeNote({ directory: dirs.note, answer: 'note' })
        yield* session({
          home: dirs.home,
          profile: { project: dirs.project },
          use: Effect.gen(function* () {
            yield* installNote(dirs.note)
            const applied = yield* changeNote({ directory: dirs.draft, answer: 'narrow' })
            yield* writeNote({ directory: dirs.note, answer: 'note', version: '2.0.0', files: { 'src/extra.txt': 'from the author\n' } })
            const answer = yield* incoming('note')
            const update = answer.update
            if (update === null) return assert.fail('the author published a version, so an update comes back')
            const refused = yield* Effect.flip(integrate('note', update.integrity).pipe(asAgent))
            if (refused._tag !== 'ApprovalRequired') return assert.fail(`an agent’s call asks a person, it is not run: got ${refused._tag}`)
            assert.strictEqual(refused.operationId, 'plugins.edit.integrate')
            assert.strictEqual(yield* readAnswer('note.read'), 'narrow')
            assert.strictEqual((yield* lockOf(dirs.home)).plugins['note']?.integrity, applied.to, 'nothing went live')
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    boots,
  )

  it.live(
    'answers a take with no stored merge with the read to run, and asks nobody',
    () =>
      Effect.gen(function* () {
        const dirs = yield* places
        yield* writeNote({ directory: dirs.note, answer: 'note' })
        yield* session({
          home: dirs.home,
          profile: { project: dirs.project },
          use: Effect.gen(function* () {
            yield* installNote(dirs.note)
            const applied = yield* changeNote({ directory: dirs.draft, answer: 'narrow' })
            // The author published a version and nobody read it: no merge is stored under any hash yet.
            yield* writeNote({ directory: dirs.note, answer: 'note', version: '2.0.0', files: { 'src/extra.txt': 'from the author\n' } })
            const refused = yield* Effect.flip(integrate('note', `sha256-${'0'.repeat(64)}`).pipe(asAgent))
            // Nothing a yes could cover is here, so nobody is asked: the answer is the read that stores one.
            if (refused._tag !== 'OperationDenied') return assert.fail(`a take with nothing stored names the read to run: got ${refused._tag}`)
            assert.include(refused.reason, 'notre plugins edit incoming note')
            assert.strictEqual(yield* readAnswer('note.read'), 'narrow', 'nothing went live')
            assert.strictEqual((yield* lockOf(dirs.home)).plugins['note']?.integrity, applied.to)
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    boots,
  )

  it.live(
    'the card carries the version and every permission it covers, and another set of them asks again',
    () =>
      Effect.gen(function* () {
        const dirs = yield* places
        yield* writeNote({ directory: dirs.note, answer: 'note' })
        yield* session({
          home: dirs.home,
          profile: { project: dirs.project },
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            yield* installNote(dirs.note)
            const applied = yield* changeNote({ directory: dirs.draft, answer: 'narrow' })
            // The author's version asks for the network, which this installation has not granted.
            yield* writeNote({
              directory: dirs.note,
              answer: 'note',
              version: '2.0.0',
              files: { 'src/extra.txt': 'from the author\n' },
              manifest: { capabilities: { operations: ['note.read'], access: { net: true } } },
            })
            const update = (yield* incoming('note')).update
            if (update === null) return assert.fail('the author published a version, so an update comes back')
            const ask = () => Effect.flip(integrate('note', update.integrity).pipe(asAgent))

            const first = yield* ask()
            if (first._tag !== 'ApprovalRequired') return assert.fail(`an agent's take is a person's to answer: got ${first._tag}`)
            const firstChange = first.change
            if (firstChange === undefined) return assert.fail('the card carries what a yes would cover')
            // The version and each permission, so the person reads what their yes covers.
            assert.deepStrictEqual(
              firstChange.rows.map(row => [row.label, row.after]),
              [
                ['version', '2.0.0'],
                ['permissions', 'net'],
              ],
            )

            // The person grants the network to the version that runs: the merge now asks for nothing beyond it.
            yield* kernel.invoke(pluginsEnable, { id: 'note', grant: ['net'] })
            const second = yield* ask()
            if (second._tag !== 'ApprovalRequired') return assert.fail(`another set of permissions is another question: got ${second._tag}`)
            const secondChange = second.change
            if (secondChange === undefined) return assert.fail('the second card carries what a yes would cover')
            assert.deepStrictEqual(
              secondChange.rows.map(row => [row.label, row.after]),
              [
                ['version', '2.0.0'],
                ['permissions', 'no permission beyond what this installation grants'],
              ],
            )
            // A yes is bound to what its card named: another set of permissions is another change, asked again.
            const covered = (change: { readonly target: string; readonly stamp: string }) => JSON.stringify([change.target, change.stamp])
            assert.notStrictEqual(covered(firstChange), covered(secondChange), 'the second card is another change, so the first yes does not cover it')
            assert.strictEqual(yield* readAnswer('note.read'), 'narrow', 'neither card put anything live')
            assert.strictEqual((yield* lockOf(dirs.home)).plugins['note']?.integrity, applied.to)
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    boots,
  )

  it('serves it to @admin and never to a smaller client', () => {
    const expand = (expose: ReadonlyArray<string>) => exposureOf({ expose, operations: [pluginsEditIntegrate] })
    assert.deepStrictEqual(pluginsEditIntegrate.exposure, ['admin'])
    assert.include(expand(['@admin']), 'plugins.edit.integrate', 'a full client and the CLI take it')
    assert.notInclude(expand(['@default']), 'plugins.edit.integrate', 'an agent reaches it, which needs the fuller token')
    assert.notInclude(expand([guestExposure]), 'plugins.edit.integrate')
    assert.notInclude(expand(['@ui']), 'plugins.edit.integrate')
  })
})
