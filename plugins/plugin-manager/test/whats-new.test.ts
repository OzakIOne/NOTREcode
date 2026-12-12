import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Kernel } from '@maocode/kernel'
import { Effect, FileSystem, Path } from 'effect'
import { pluginsUpdate, pluginsWhatsNew, pluginsWhatsNewAck } from '../src/contracts.ts'
import { NoteCursors, parseChangeNotes } from '../src/whats-new.ts'
import { scratch, session, writeGreeter } from './harness.ts'

/**
 * Change notes (Discover G): a plugin says what changed in its own words, one authored file per plugin under
 * `docs/catalog/changes`, and a person reads them once. The tests drive the two operations the CLI, agents and the web
 * panel call, on a real runtime boot with a fixture notes directory: nothing here stubs the manager.
 *
 * The notes directory is the fixture (`NOTRECODE_WHATS_NEW_DIR`), the plugin is the greeter fixture installed from a local
 * directory, and every step that claims "after a restart" is a second `session` on the same home — a new process, not a
 * second call.
 */

/** Each test boots the runtime once per `session` (SQLite, built-ins, the plugin host): seconds each, not milliseconds. */
const boots = 60_000

const noteFile = (plugin: string, sections: ReadonlyArray<{ readonly version: string; readonly date: string; readonly lines: ReadonlyArray<string> }>) =>
  ['---', `plugin: ${plugin}`, '---', '']
    .concat(sections.flatMap(section => [`## ${section.version} — ${section.date}`, '', ...section.lines.map(line => `- ${line}`), '']))
    .join('\n')

/** The two releases the fixture plugin documents: the one it is installed at, and the one an update brings. */
const greeterNotes = noteFile('greeter', [
  { version: '1.0.0', date: '2026-11-20', lines: ['Greets you in the greeting you configured.'] },
  { version: '1.1.0', date: '2026-11-29', lines: ['Greets twice when the config asks for it.'] },
])

const writeNotes = (directory: string, files: Readonly<Record<string, string>>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    yield* fs.makeDirectory(directory, { recursive: true })
    for (const [plugin, text] of Object.entries(files)) yield* fs.writeFileString(path.join(directory, `${plugin}.md`), text)
  })

/** `plugins.whatsNew`, as the CLI, an agent and the panel call it. */
const read = (input: { readonly since?: string } = {}) => Effect.flatMap(Effect.service(Kernel), kernel => kernel.invoke(pluginsWhatsNew, input))

const ack = (through: string) => Effect.flatMap(Effect.service(Kernel), kernel => kernel.invoke(pluginsWhatsNewAck, { through }))

/** The install the manager itself performs: no grant beyond what the fixture manifest asks for. */
const install = (source: string) =>
  Effect.flatMap(Effect.service(Kernel), kernel =>
    kernel
      .invokeEncoded('plugins.install', { source, grant: ['trusted'] })
      .pipe(Effect.catch(error => Effect.die(new Error(`plugins.install failed: ${String(error)}\nhint: ${JSON.stringify(error)}`)))),
  )

const update = (id: string) =>
  Effect.flatMap(Effect.service(Kernel), kernel =>
    kernel.invoke(pluginsUpdate, { id }).pipe(Effect.catch(error => Effect.die(new Error(`plugins.update failed: ${JSON.stringify(error)}`)))),
  )

const versions = (report: { readonly notes: ReadonlyArray<{ readonly version: string }> }) => report.notes.map(note => note.version)

describe('what’s new', () => {
  it.effect(
    'registers plugins.whatsNew and plugins.whatsNewAck, so the CLI, agents and the web offer them',
    () =>
      Effect.gen(function* () {
        const { home } = yield* scratch
        const ids = yield* session({
          home,
          use: Effect.flatMap(Effect.service(Kernel), kernel => Effect.map(kernel.operations, operations => operations.map(operation => operation.id))),
        })
        assert.include(ids, 'plugins.whatsNew')
        assert.include(ids, 'plugins.whatsNewAck')
      }).pipe(Effect.provide(NodeServices.layer)),
    30_000,
  )

  it.live(
    'a first boot records where reading starts, an update shows its note once, and a restart keeps the cursor',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const path = yield* Path.Path
        const source = path.join(dirs.sources, 'greeter')
        const changes = path.join(dirs.sources, 'changes')
        yield* writeGreeter({ directory: source, version: '1.0.0' })
        // A plugin this installation never installs: its note is never news here.
        yield* writeNotes(changes, {
          greeter: greeterNotes,
          'not-installed': noteFile('not-installed', [{ version: '2.0.0', date: '2026-11-29', lines: ['Never shown here.'] }]),
        })
        yield* session({
          home: dirs.home,
          env: { NOTRECODE_WHATS_NEW_DIR: changes },
          use: install(source),
        })

        // A second process: the plugin is installed now, so the boot records 1.0.0 as the version reading starts from.
        yield* session({
          home: dirs.home,
          env: { NOTRECODE_WHATS_NEW_DIR: changes },
          use: Effect.gen(function* () {
            const first = yield* read()
            assert.deepStrictEqual(versions(first), [], 'the note of the version that was already installed is history, not news')
            assert.deepStrictEqual(first.read, [{ plugin: 'greeter', through: '1.0.0' }])

            // An update to 1.1.0: the note of that release is the one thing this person has not read.
            yield* writeGreeter({ directory: source, version: '1.1.0' })
            yield* update('greeter')
            const updated = yield* read()
            assert.deepStrictEqual(versions(updated), ['1.1.0'])
            assert.deepStrictEqual(updated.notes[0]?.lines, ['Greets twice when the config asks for it.'])

            const marked = yield* ack('1.1.0')
            assert.deepStrictEqual(versions(marked), [], 'marking read answers the state after the write')
            assert.deepStrictEqual(marked.read, [{ plugin: 'greeter', through: '1.1.0' }])
          }),
        })

        // A third process: the cursor is in the installation's home, so the note stays read.
        const afterRestart = yield* session({ home: dirs.home, env: { NOTRECODE_WHATS_NEW_DIR: changes }, use: read() })
        assert.deepStrictEqual(versions(afterRestart), [])
        assert.deepStrictEqual(afterRestart.read, [{ plugin: 'greeter', through: '1.1.0' }])
      }).pipe(Effect.provide(NodeServices.layer)),
    boots,
  )

  it.live(
    'a rolled-back plugin shows no note from the version it left',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const path = yield* Path.Path
        const source = path.join(dirs.sources, 'greeter')
        const changes = path.join(dirs.sources, 'changes')
        yield* writeGreeter({ directory: source, version: '1.0.0' })
        yield* writeNotes(changes, { greeter: greeterNotes })
        yield* session({ home: dirs.home, env: { NOTRECODE_WHATS_NEW_DIR: changes }, use: install(source) })

        yield* session({
          home: dirs.home,
          env: { NOTRECODE_WHATS_NEW_DIR: changes },
          use: Effect.gen(function* () {
            yield* writeGreeter({ directory: source, version: '1.1.0' })
            yield* update('greeter')
            assert.deepStrictEqual(versions(yield* read()), ['1.1.0'])
            yield* ack('1.1.0')
            // Back to 1.0.0: the 1.1.0 section is still in the file, and describes changes this installation no longer has.
            yield* writeGreeter({ directory: source, version: '1.0.0' })
            yield* update('greeter')
            const rolledBack = yield* read()
            assert.deepStrictEqual(versions(rolledBack), [], 'a note newer than the version this installation runs is left out')
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    boots,
  )

  it.live(
    'since answers from a version without moving the read cursor',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const path = yield* Path.Path
        const source = path.join(dirs.sources, 'greeter')
        const changes = path.join(dirs.sources, 'changes')
        yield* writeGreeter({ directory: source, version: '1.0.0' })
        yield* writeNotes(changes, { greeter: greeterNotes })
        yield* session({ home: dirs.home, env: { NOTRECODE_WHATS_NEW_DIR: changes }, use: install(source) })

        yield* session({
          home: dirs.home,
          env: { NOTRECODE_WHATS_NEW_DIR: changes },
          use: Effect.gen(function* () {
            assert.deepStrictEqual(versions(yield* read()), [])
            // Asking what changed since 0.9.0 tells the story again, and leaves the cursor where it was.
            assert.deepStrictEqual(versions(yield* read({ since: '0.9.0' })), ['1.0.0'])
            const cursor = yield* read()
            assert.deepStrictEqual(cursor.read, [{ plugin: 'greeter', through: '1.0.0' }])
            assert.deepStrictEqual(versions(cursor), [])
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    boots,
  )

  /**
   * Owner round 33 item 18: before a first release every plugin stays at 0.1.0, so a cursor that only knew versions read
   * every later note of 0.1.0 as already read, and an automated note could never show. The cursor now holds the day too.
   */
  it('a later note of the version already read is still news; one of an older day or version is not', () => {
    const note = (version: string, date: string) => ({ plugin: 'greeter', version, date, lines: ['x'] as const })
    const read = NoteCursors.parse('0.1.0@2026-11-29')
    assert.isTrue(NoteCursors.unread(read, note('0.1.0', '2026-12-05')))
    assert.isFalse(NoteCursors.unread(read, note('0.1.0', '2026-11-29')))
    assert.isFalse(NoteCursors.unread(read, note('0.0.9', '2026-12-05')))
    assert.isTrue(NoteCursors.unread(read, note('0.2.0', '2026-11-01')))
    // A cursor written before it held a day (or a lockfile's version at first boot) reads its whole version as read.
    assert.isFalse(NoteCursors.unread(NoteCursors.parse('0.1.0'), note('0.1.0', '2026-12-05')))
    assert.strictEqual(NoteCursors.parse('0.1.0@2026-11-29').version, '0.1.0')
    // Marking read never moves a cursor back.
    assert.strictEqual(NoteCursors.later('0.1.0@2026-12-05', { version: '0.1.0', date: '2026-11-29' }), '0.1.0@2026-12-05')
    assert.strictEqual(NoteCursors.later('0.1.0@2026-11-29', { version: '0.1.0', date: '2026-12-05' }), '0.1.0@2026-12-05')
    assert.strictEqual(NoteCursors.later(undefined, { version: '0.1.0', date: '2026-12-05' }), '0.1.0@2026-12-05')
    assert.strictEqual(NoteCursors.later('0.1.0', { version: '0.1.0', date: '2026-12-05' }), '0.1.0@2026-12-05', 'a cursor without a day takes one')
    assert.strictEqual(NoteCursors.later('0.2.0', { version: '0.1.0', date: '2026-12-05' }), '0.2.0')
  })

  it.effect('parses one authored file: the plugin it is for, its releases, and the line that is neither', () =>
    Effect.gen(function* () {
      const notes = yield* parseChangeNotes({ plugin: 'greeter', file: 'docs/catalog/changes/greeter.md', text: greeterNotes })
      assert.deepStrictEqual(
        notes.map(note => [note.plugin, note.version, note.date, note.lines.length]),
        [
          ['greeter', '1.0.0', '2026-11-20', 1],
          ['greeter', '1.1.0', '2026-11-29', 1],
        ],
      )

      const renamed = yield* Effect.flip(parseChangeNotes({ plugin: 'greeter', file: 'docs/catalog/changes/greeter.md', text: noteFile('watchtower', []) }))
      assert.include(renamed.message, 'describes watchtower, but the file is named for greeter')

      const stray = yield* Effect.flip(parseChangeNotes({ plugin: 'greeter', file: 'docs/catalog/changes/greeter.md', text: `${greeterNotes}\nStray prose.` }))
      assert.include(stray.message, '“Stray prose.” is neither a “## <version> — <date>” heading nor a “- ” line')
      assert.include(stray.hint, '## <version> — <date>')
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
