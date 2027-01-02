import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { exposureOf, guestExposure } from '@notrecode/runtime-contracts/exposure-groups'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { type PluginIncoming, pluginsEditApply, pluginsEditIncoming, pluginsEditStart, pluginsInstall } from '../src/contracts.ts'
import { Store } from '../src/store.ts'
import { scratch, session } from './harness.ts'

/**
 * Step 4 of [plans/work/plugin-source.md](../../../plans/work/plugin-source.md), the reading half: `plugins.edit.incoming`
 * fetches the author's newer version from the source the lock records, checks it, merges it with the version this
 * installation changed, and answers as data — with nothing from that version run. Real implementations only: a kernel, a
 * home on disk, the fixture sources a test writes, and the plugin host loading what an edit puts live.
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
