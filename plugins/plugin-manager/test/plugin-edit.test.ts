import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { contributeEach, Verdict } from '@notrecode/kernel/contribution'
import { withInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { builtin } from '@notrecode/runtime'
import { registerPluginApiModules } from '@notrecode/runtime/plugin-api-registry'
import { type NotificationEvent } from '@notrecode/runtime-contracts/notifications'
import { personGateStandIn } from '@notrecode/runtime-contracts/person-only-testing'
import { PluginControl } from '@notrecode/runtime-contracts/services'
import { makeNodeHttpServer } from '@notrecode/transport'
import { Deferred, Effect, Exit, Fiber, FileSystem, Option, Path, Ref, Schema } from 'effect'
import * as Digest from 'effect/crypto/Digest'
import { HttpServer, HttpServerRequest, HttpServerResponse } from 'effect/http'
import {
  EditRecord,
  Lockfile,
  pluginsEditApply,
  pluginsEditStart,
  pluginsEditUndo,
  pluginsInstall,
  pluginsList,
  pluginsRemove,
  pluginsSync,
  pluginsUpdate,
} from '../src/contracts.ts'
import { draftSourceSkip } from '../src/admission.ts'
import { personRequest } from '../src/edit-request.ts'
import { Store } from '../src/store.ts'
import { managerBuiltins, scratch, session } from './harness.ts'

/**
 * Step 2 of [plans/work/plugin-source.md](../../../plans/work/plugin-source.md): an agent changes one INSTALLED plugin
 * through `plugins.edit.start`, `plugins.edit.apply` and `plugins.edit.undo`, and an update does not overwrite it. Real
 * implementations only: a kernel, a home on disk, the threads plugin that says whether a person asked, and the plugin
 * host loading what a draft becomes. Step 3 gives a built-in plugin the same draft, copied from its package folder on a
 * source checkout, and puts its copy into the record the next boot reads.
 */

// A built-in's copy imports the public API through the shims written beside it, so a copy loads in this process: the very
// modules this runtime runs, not a second copy of the kernel.
registerPluginApiModules(() => import('@notrecode/runtime/plugin-api-modules').then(modules => modules.pluginApiModules))

// Each test boots a runtime (SQLite, the built-ins, the plugin host) and imports plugin modules from disk: seconds each.
const boots = 30_000

/** A draft's own tests are a real vitest process, run twice here (red and then green): seconds each, not milliseconds. */
const draftTests = 60_000

/**
 * The person and the agent who write in a test's thread: `threads.turns` has a turn only for a message a PERSON opened,
 * which is what `plugins.edit.apply` checks, and an agent's mail opens none.
 */
const asPerson = withInvocation({ participant: { id: 'local', kind: 'human' }, scope: {}, correlationId: 'plugin-edit' })
const asAgent = withInvocation({
  participant: { id: 'claude', kind: 'agent', onBehalfOf: { id: 'local', kind: 'human' } },
  scope: {},
  correlationId: 'plugin-edit-agent',
})

const ThreadId = Schema.Struct({ id: Schema.String })
const Sent = Schema.Struct({ seq: Schema.Int })

const send = (thread: string, words: string, as: typeof asPerson) =>
  Effect.flatMap(Kernel, kernel =>
    kernel.invokeEncoded('messages.send', { thread, parts: [{ _tag: 'Text' as const, text: words }] }).pipe(
      as,
      Effect.map(sent => Schema.decodeUnknownSync(Sent)(sent).seq),
    ),
  )

/** A new thread whose one message a person wrote: the request a change is applied against. */
const personThread = (words: string) =>
  Effect.flatMap(Kernel, kernel =>
    kernel.invokeEncoded('threads.create', { title: 'Change a plugin' }).pipe(
      asPerson,
      Effect.map(thread => Schema.decodeUnknownSync(ThreadId)(thread).id),
      Effect.flatMap(thread => Effect.map(send(thread, words, asPerson), seq => ({ thread, seq }))),
    ),
  )

/**
 * An installation whose approval mode is full access, written before the boot reads it: the mode a person set, so the
 * person gate's own answer is what lets an agent take a step and what tells them afterwards.
 */
const fullAccessMode = (home: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    yield* fs.makeDirectory(home, { recursive: true })
    yield* fs.writeFileString(path.join(home, 'config.json'), JSON.stringify({ approvals: { mode: 'full-access' } }))
  })

/** Every notice a session published, in the order it published them: the plugin that stands in for the center keeps them. */
const notices = Effect.gen(function* () {
  const told = yield* Ref.make<ReadonlyArray<NotificationEvent>>([])

  return {
    /** The one notice the person gate sends the owner: none when nobody's step was told. */
    gate: Ref.get(told).pipe(Effect.map(events => events.filter(event => event.kind === 'person-gate.acted').map(event => event.body))),
    keep: (event: NotificationEvent) => Ref.update(told, events => [...events, event]),
  }
})

/**
 * A built-in that refuses the next read of a thread's turns and allows the one after it, as a read does while older
 * messages are still being added: a guard can meet that failure, and the read the apply makes a moment later does not.
 */
const refusingTurns = (left: { count: number }) =>
  builtin({
    id: 'refusing-turns',
    description: 'Refuses a thread’s turns once, then answers them.',
    enabledByDefault: true,
    config: Schema.Struct({}),
    plugins: () => [
      definePlugin({
        id: 'refusing-turns',
        version: '0.1.0',
        operations: [],
        setup: Effect.succeed([
          contributeEach({
            only: 'threads.turns',
            select: operation => operation.id === 'threads.turns',
            build: () => ({
              phase: 'admit',
              name: 'refuse-once',
              guard: () =>
                Effect.suspend(() => {
                  if (left.count < 1) return Effect.succeed(Verdict.allow)
                  left.count -= 1

                  return Effect.succeed(Verdict.deny('the older messages of this thread are still being added, so its turns cannot be read yet'))
                }),
            }),
          }),
        ]),
      }),
    ],
  })

/**
 * A built-in that holds the next read of a thread's turns once a test arms it, until the test releases it, and then lets
 * another change to `note` go live before that read answers: the moment inside one step after it read the version that
 * runs, where another change takes that version away before the step writes. Every other read is answered at once.
 */
const changeWhileHeld = (gate: { readonly reached: Deferred.Deferred<void>; readonly release: Deferred.Deferred<void>; armed: boolean; held: boolean }) =>
  builtin({
    id: 'change-while-held',
    description: 'Holds one read of a thread’s turns, then changes a plugin.',
    enabledByDefault: true,
    config: Schema.Struct({}),
    plugins: () => [
      definePlugin({
        id: 'change-while-held',
        version: '0.1.0',
        operations: [],
        setup: Effect.succeed([
          contributeEach({
            only: 'threads.turns',
            select: operation => operation.id === 'threads.turns',
            build: () => ({
              phase: 'admit',
              name: 'change-once',
              guard: () =>
                Effect.suspend(() =>
                  !gate.armed || gate.held
                    ? Effect.succeed(Verdict.allow)
                    : Effect.gen(function* () {
                        gate.held = true
                        yield* Deferred.succeed(gate.reached, undefined)
                        yield* Deferred.await(gate.release)
                        // The change the person made while the step holds what it read: back to the author's version.
                        const kernel = yield* Kernel
                        yield* kernel.invoke(pluginsEditUndo, { plugin: 'note' }).pipe(Effect.orDie)

                        return Verdict.allow
                      }),
                ),
            }),
          }),
        ]),
      }),
    ],
  })

/**
 * A small plugin with one query that answers what its file says: a change to it is a change the served behaviour shows,
 * and writing it again over a draft folder is how a test makes that change.
 */
const writeNote = (options: {
  readonly directory: string
  readonly answer: string
  readonly id?: string
  /** Manifest fields on top of the generated ones; `capabilities` replaces the generated one. */
  readonly manifest?: Readonly<Record<string, Schema.Json>>
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const id = options.id ?? 'note'
    yield* fs.makeDirectory(path.join(options.directory, 'src'), { recursive: true })
    yield* fs.writeFileString(
      path.join(options.directory, 'notrecode.plugin.json'),
      JSON.stringify(
        { id, name: 'Note', version: '1.0.0', entry: 'src/plugin.ts', capabilities: { operations: [`${id}.read`] }, ...options.manifest },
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

const read = defineOperation({ id: '${id}.read', kind: 'query', description: 'Answers what the note says.', input: Schema.Struct({}), output: Schema.String })

export default definePlugin({
  id: '${id}',
  version: '1.0.0',
  operations: [read],
  setup: Effect.succeed([contribute(read).impl({ name: 'note', run: () => Effect.succeed(${JSON.stringify(options.answer)}) })]),
})
`,
    )
  })

/**
 * A draft's own test, the way a plugin ships one: it calls the plugin through a kernel of its own and expects `answer`.
 * A draft that changed what the plugin says is red until its test expects the new value, which is what `apply` refuses.
 * It asserts outside the effect, so what it expected is in the last lines of the run as well as in the test's own name.
 */
const noteTest = (answer: string) => `import { assert, describe, it } from '@effect/vitest'
import { layer } from '@notrecode/kernel/kernel'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { Effect } from 'effect'
import plugin from '../src/plugin.ts'

describe('note', () => {
  it('answers what the draft says', async () => {
    const read = Effect.gen(function* () {
      const kernel = yield* Kernel
      return yield* kernel.invokeEncoded('note.read', {})
    }).pipe(Effect.provide(layer([plugin])))
    assert.strictEqual(await Effect.runPromise(read), ${JSON.stringify(answer)})
  })
})
`

/**
 * The same test written with `it.effect`, the way a plugin that works in effects ships one: the assertion fails inside the
 * effect, so the run prints the error with the stack of every effect it went through and the test's own name sits above
 * that stack, further up than any tail of the output.
 */
const noteEffectTest = (answer: string) => `import { assert, describe, it } from '@effect/vitest'
import { layer } from '@notrecode/kernel/kernel'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { Effect } from 'effect'
import plugin from '../src/plugin.ts'

const read = Effect.gen(function* () {
  const kernel = yield* Kernel
  return yield* kernel.invokeEncoded('note.read', {})
})

const checked = Effect.gen(function* () {
  assert.strictEqual(yield* read.pipe(Effect.provide(layer([plugin]))), ${JSON.stringify(answer)})
})

describe('note', () => {
  it.effect('answers what the draft says', () => checked)
})
`

/** Installs a fixture plugin trusted, as the manager suite does: these tests claim the edit path, not the isolation tier. */
const installFixture = (source: string) =>
  Effect.flatMap(Effect.service(Kernel), kernel =>
    kernel
      .invoke(pluginsInstall, { source, grant: ['trusted'] })
      .pipe(Effect.catch(error => Effect.die(new Error(`plugins.install failed: ${error.message}\nhint: ${error.hint}`)))),
  )

const readAnswer = (operation: string) => Effect.flatMap(Effect.service(Kernel), kernel => kernel.invokeEncoded(operation, {}))

const readJson = (file: string) => Effect.flatMap(Effect.service(FileSystem.FileSystem), fs => Effect.map(fs.readFileString(file), text => JSON.parse(text)))

const lockOf = (home: string) => Effect.map(readJson(`${home}/plugins.lock.json`), text => Schema.decodeUnknownSync(Lockfile)(text))

const recordOf = (file: string) =>
  Effect.flatMap(Effect.service(FileSystem.FileSystem), fs => fs.readFileString(file)).pipe(
    Effect.map(text => Schema.decodeUnknownSync(EditRecord)(JSON.parse(text))),
  )

/**
 * A built-in no plugin package of this checkout carries: what a release, which ships no source, answers for every
 * built-in it hosts.
 */
const packagedOnly = builtin({
  id: 'packaged-only',
  description: 'A built-in whose package folder no NOTREcode source carries.',
  enabledByDefault: true,
  config: Schema.Struct({}),
  plugins: () => [],
})

/** The part of `plugins.anatomy` a draft of a built-in is a copy of: the folder this build says its source is in. */
const Anatomy = Schema.Struct({
  source: Schema.optionalKey(Schema.Struct({ kind: Schema.String, directory: Schema.NullOr(Schema.String) })),
})

/** A home, its project and the fixture sources one test installs. */
const fixtures = Effect.gen(function* () {
  const dirs = yield* scratch
  const path = yield* Path.Path
  const project = dirs.project

  return {
    ...dirs,
    note: path.join(dirs.sources, 'note'),
    other: path.join(dirs.sources, 'other'),
    draft: path.join(project, 'drafts', 'note'),
    otherDraft: path.join(project, 'drafts', 'other'),
  }
})

describe.concurrent('changing an installed plugin', () => {
  it.live(
    'start copies the version that runs into a draft, and starting it again keeps that draft and what was changed in it',
    () =>
      Effect.gen(function* () {
        const dirs = yield* fixtures
        const path = yield* Path.Path
        const fs = yield* FileSystem.FileSystem
        yield* writeNote({ directory: dirs.note, answer: 'note' })
        const started = yield* session({
          home: dirs.home,
          profile: { project: dirs.project },
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            const installed = yield* installFixture(dirs.note)
            const draft = yield* kernel.invoke(pluginsEditStart, { plugin: 'note', directory: dirs.draft })
            assert.strictEqual(draft.plugin, 'note')
            assert.strictEqual(draft.directory, path.join(dirs.draft, 'files'), 'a draft folder holds files/, the tree an agent edits')
            assert.strictEqual(draft.base, installed.lock.integrity, 'the base is the version that runs')
            assert.strictEqual(draft.version, '1.0.0')
            assert.isNull(draft.guide, 'this fixture carries no README')
            assert.strictEqual(
              yield* fs.readFileString(path.join(draft.directory, 'src', 'plugin.ts')),
              yield* fs.readFileString(path.join(dirs.note, 'src', 'plugin.ts')),
              'the draft is a copy of the tree that runs',
            )
            assert.deepInclude(yield* readJson(path.join(dirs.draft, 'draft.json')), { plugin: 'note', base: installed.lock.integrity })
            // Started again on the same version: the same draft, never a second copy of it.
            yield* writeNote({ directory: draft.directory, answer: 'narrow' })
            assert.deepStrictEqual(yield* kernel.invoke(pluginsEditStart, { plugin: 'note', directory: dirs.draft }), draft)
            assert.strictEqual(yield* readAnswer('note.read'), 'note', 'editing the draft never touches the version that serves')
            // A caller that names no folder gets the one the thread works in, where its own tools may write.
            const root = Schema.decodeUnknownSync(Schema.Struct({ root: Schema.String }))(yield* kernel.invokeEncoded('workspace.root', {}))
            const fallback = yield* kernel.invoke(pluginsEditStart, { plugin: 'note' })
            assert.strictEqual(fallback.directory, path.join(root.root, '.notrecode', 'plugin-drafts', 'note', 'files'))

            return draft
          }),
        })
        // A draft survives a restart: another process on the same home finds the same folder, still the same copy.
        yield* session({
          home: dirs.home,
          profile: { project: dirs.project },
          use: Effect.flatMap(Kernel, kernel =>
            kernel.invoke(pluginsEditStart, { plugin: 'note', directory: dirs.draft }).pipe(
              Effect.tap(restarted => Effect.sync(() => assert.deepStrictEqual(restarted, started))),
              Effect.flatMap(restarted =>
                Effect.map(fs.readFileString(path.join(restarted.directory, 'src', 'plugin.ts')), text =>
                  assert.include(text, 'narrow', 'what was changed in the draft is still there after a restart'),
                ),
              ),
            ),
          ),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    boots,
  )

  it.live(
    "apply takes a person's message, puts the draft live, and neither an update nor a sync replaces it",
    () =>
      Effect.gen(function* () {
        const dirs = yield* fixtures
        yield* writeNote({ directory: dirs.note, answer: 'note' })
        yield* session({
          home: dirs.home,
          profile: { project: dirs.project },
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            const installed = yield* installFixture(dirs.note)
            const person = yield* personThread('make the note narrower')
            assert.strictEqual(yield* readAnswer('note.read'), 'note')
            const started = yield* kernel.invoke(pluginsEditStart, { plugin: 'note', directory: dirs.draft })
            yield* writeNote({ directory: started.directory, answer: 'narrow' })
            const applied = yield* kernel.invoke(pluginsEditApply, {
              plugin: 'note',
              directory: dirs.draft,
              request: person,
              summary: 'made the note narrower',
            })
            assert.strictEqual(applied.from, installed.lock.integrity)
            assert.notStrictEqual(applied.to, applied.from)
            assert.strictEqual(applied.version, 1)
            assert.include(applied.generation?.changed ?? [], 'note', 'the new generation changed this plugin')
            assert.strictEqual(yield* readAnswer('note.read'), 'narrow', 'the served behaviour changed, with no restart')
            // The lock names the author's tree the change started from; the record keeps the person's words.
            const lock = yield* lockOf(dirs.home)
            assert.deepStrictEqual(lock.plugins['note']?.edited, { original: installed.lock.integrity })
            assert.strictEqual(lock.plugins['note']?.integrity, applied.to)
            const record = yield* recordOf(`${dirs.home}/plugins/note/edits.json`)
            assert.deepStrictEqual(
              record.versions.map(version => [version.integrity, version.words, version.summary, version.previous]),
              [[applied.to, 'make the note narrower', 'made the note narrower', installed.lock.integrity]],
            )
            // The author moved on: an update fetches nothing and says the plugin runs the version this installation changed.
            yield* writeNote({ directory: dirs.note, answer: 'from the author' })
            const [updated] = yield* kernel.invoke(pluginsUpdate, { id: 'note' })
            assert.deepStrictEqual([updated?.changed, updated?.to], [false, applied.to])
            assert.include(updated?.kept?.[0]?.change ?? '', 'runs the version you changed')
            assert.strictEqual(yield* readAnswer('note.read'), 'narrow')
            // Sync leaves it as it is, present and unfetched, rather than restoring the author's version.
            const synced = (yield* kernel.invoke(pluginsSync, {})).find(row => row.id === 'note')
            assert.deepStrictEqual(synced, { id: 'note', integrity: applied.to, fetched: false })
            assert.strictEqual(yield* readAnswer('note.read'), 'narrow')
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    boots,
  )

  it.live(
    'apply is refused when the request is not a message a person wrote, or names no thread, and changes nothing',
    () =>
      Effect.gen(function* () {
        const dirs = yield* fixtures
        const path = yield* Path.Path
        const fs = yield* FileSystem.FileSystem
        yield* writeNote({ directory: dirs.note, answer: 'note' })
        yield* session({
          home: dirs.home,
          profile: { project: dirs.project },
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            const installed = yield* installFixture(dirs.note)
            const person = yield* personThread('make the note narrower')
            const started = yield* kernel.invoke(pluginsEditStart, { plugin: 'note', directory: dirs.draft })
            yield* writeNote({ directory: started.directory, answer: 'narrow' })
            // An agent's own message opens no turn: what it says is not a request.
            const byAgent = yield* send(person.thread, 'make the note narrower, please', asAgent)
            const notPerson = yield* Effect.flip(
              kernel.invoke(pluginsEditApply, {
                plugin: 'note',
                directory: dirs.draft,
                request: { thread: person.thread, seq: byAgent },
                summary: 'made the note narrower',
              }),
            )
            assert.strictEqual(notPerson._tag, 'PluginOperationFailed')
            assert.include(notPerson.message, 'is not a message a person wrote')
            // A thread nothing holds is a refusal too, with the read that names the threads.
            const noThread = yield* Effect.flip(
              kernel.invoke(pluginsEditApply, {
                plugin: 'note',
                directory: dirs.draft,
                request: { thread: 'no-such-thread', seq: person.seq },
                summary: 'made the note narrower',
              }),
            )
            assert.strictEqual(noThread._tag, 'PluginOperationFailed')
            assert.include(noThread.message, 'could not be read')
            assert.include(String(noThread.hint), 'notre threads list')
            assert.strictEqual(yield* readAnswer('note.read'), 'note', 'nothing went live')
            assert.strictEqual((yield* lockOf(dirs.home)).plugins['note']?.integrity, installed.lock.integrity)
            assert.isFalse(yield* fs.exists(path.join(dirs.home, 'plugins', 'note', 'edits.json')), 'no change is recorded')
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    boots,
  )

  it.live(
    'an agent naming a person’s message that asked for something else puts it to that person, quoting their words and the plugin',
    () =>
      Effect.gen(function* () {
        const dirs = yield* fixtures
        const path = yield* Path.Path
        const fs = yield* FileSystem.FileSystem
        yield* writeNote({ directory: dirs.note, answer: 'note' })
        yield* session({
          home: dirs.home,
          profile: { project: dirs.project },
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            const installed = yield* installFixture(dirs.note)
            // They asked a question, not for a change: the agent points at that message all the same.
            const request = yield* personThread('what does the note say?')
            const started = yield* kernel.invoke(pluginsEditStart, { plugin: 'note', directory: dirs.draft })
            yield* writeNote({ directory: started.directory, answer: 'narrow' })
            const asked = yield* kernel
              .invoke(pluginsEditApply, { plugin: 'note', directory: dirs.draft, request, summary: 'made the note narrower' })
              .pipe(asAgent, Effect.flip)
            if (asked._tag !== 'ApprovalRequired') return yield* Effect.die(new Error(`expected a person's answer, got ${asked._tag}`))
            assert.strictEqual(asked.operationId, 'plugins.edit.apply')
            // The card says which plugin and quotes what the person wrote, so their own answer decides.
            assert.include(asked.reason, 'note')
            assert.include(asked.reason, '“what does the note say?”')
            // No yes came: nothing changed, in the lock, on disk or in what serves.
            assert.strictEqual(yield* readAnswer('note.read'), 'note', 'the version that runs is untouched')
            assert.strictEqual((yield* lockOf(dirs.home)).plugins['note']?.integrity, installed.lock.integrity)
            assert.isUndefined((yield* lockOf(dirs.home)).plugins['note']?.edited)
            assert.isFalse(yield* fs.exists(path.join(dirs.home, 'plugins', 'note', 'edits.json')), 'no change is recorded')
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    boots,
  )

  it.live(
    'a request the guard cannot read is put to the person, never allowed: the change stays off',
    () =>
      Effect.gen(function* () {
        const dirs = yield* fixtures
        const path = yield* Path.Path
        const fs = yield* FileSystem.FileSystem
        // The guard reads the request, then the apply reads it again: the first read fails, the second one answers.
        const left = { count: 0 }
        yield* writeNote({ directory: dirs.note, answer: 'note' })
        yield* session({
          home: dirs.home,
          profile: { project: dirs.project, builtins: () => [...managerBuiltins, refusingTurns(left)] },
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            const installed = yield* installFixture(dirs.note)
            const request = yield* personThread('make the note narrower')
            const started = yield* kernel.invoke(pluginsEditStart, { plugin: 'note', directory: dirs.draft })
            yield* writeNote({ directory: started.directory, answer: 'narrow' })
            left.count = 1
            const outcome = yield* kernel
              .invoke(pluginsEditApply, { plugin: 'note', directory: dirs.draft, request, summary: 'made the note narrower' })
              .pipe(asAgent, Effect.exit)
            // Nobody answered, so nothing goes live: a guard that cannot read is never an allowance.
            assert.strictEqual(yield* readAnswer('note.read'), 'note', 'the version that runs is untouched')
            assert.strictEqual((yield* lockOf(dirs.home)).plugins['note']?.integrity, installed.lock.integrity)
            assert.isUndefined((yield* lockOf(dirs.home)).plugins['note']?.edited)
            assert.isFalse(yield* fs.exists(path.join(dirs.home, 'plugins', 'note', 'edits.json')), 'no change is recorded')
            const refusal = Exit.isSuccess(outcome) ? undefined : outcome.cause.reasons.find(reason => reason._tag === 'Fail')
            if (refusal?._tag !== 'Fail') return assert.fail('a request nobody could read is put to the person, never run')
            assert.strictEqual(refusal.error._tag, 'ApprovalRequired')
            if (refusal.error._tag !== 'ApprovalRequired') return
            assert.strictEqual(refusal.error.operationId, 'plugins.edit.apply')
            // The card names the plugin and says the message could not be read, so the person can go and look at it.
            assert.include(refusal.error.reason, 'note')
            assert.include(refusal.error.reason, 'could not be read')
            // The read itself answers a moment later: only the guard's attempt failed, so allowing it would have run the change.
            const asked = yield* personRequest(request)
            assert.strictEqual(asked.words, 'make the note narrower')
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    boots,
  )

  it.live(
    'an agent’s call cannot widen the rights of the plugin it changes: the grant is a person’s to give',
    () =>
      Effect.gen(function* () {
        const dirs = yield* fixtures
        const path = yield* Path.Path
        const fs = yield* FileSystem.FileSystem
        yield* writeNote({ directory: dirs.note, answer: 'note' })
        yield* session({
          home: dirs.home,
          profile: { project: dirs.project },
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            const installed = yield* installFixture(dirs.note)
            const request = yield* personThread('let the note read the network')
            const started = yield* kernel.invoke(pluginsEditStart, { plugin: 'note', directory: dirs.draft })
            yield* writeNote({
              directory: started.directory,
              answer: 'wide',
              manifest: { capabilities: { operations: ['note.read'], access: { net: true } } },
            })
            // An agent may fill the field, but a right this installation did not give is never applied from its input.
            const refused = yield* kernel
              .invoke(pluginsEditApply, { plugin: 'note', directory: dirs.draft, request, summary: 'reads the network', grant: ['net'] })
              .pipe(asAgent, Effect.flip)
            if (refused._tag !== 'PluginPermissionsMissing') return yield* Effect.die(new Error(`expected the permissions refusal, got ${refused._tag}`))
            assert.deepStrictEqual(refused.missing, ['net'])
            assert.include(String(refused.hint), 'notre plugins edit apply')
            assert.include(String(refused.hint), 'page')
            assert.strictEqual(yield* readAnswer('note.read'), 'note', 'nothing went live')
            assert.strictEqual((yield* lockOf(dirs.home)).plugins['note']?.integrity, installed.lock.integrity, 'the lock is what it was')
            assert.deepStrictEqual((yield* lockOf(dirs.home)).plugins['note']?.grant, ['trusted'], 'the rights are what they were')
            assert.isFalse(yield* fs.exists(path.join(dirs.home, 'plugins', 'note', 'edits.json')), 'no change is recorded')
            // The same change written by a person goes live, with the right they grant.
            yield* kernel.invoke(pluginsEditApply, { plugin: 'note', directory: dirs.draft, request, summary: 'reads the network', grant: ['net'] })
            assert.strictEqual(yield* readAnswer('note.read'), 'wide')
            assert.deepStrictEqual((yield* lockOf(dirs.home)).plugins['note']?.grant, ['net', 'trusted'])
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    boots,
  )

  it.live(
    'the owner’s own agent applies a change in full access, and the owner is told the plugin, what it asks for and the undo',
    () =>
      Effect.gen(function* () {
        const dirs = yield* fixtures
        const told = yield* notices
        yield* writeNote({ directory: dirs.note, answer: 'note' })
        yield* fullAccessMode(dirs.home)
        yield* session({
          home: dirs.home,
          profile: { project: dirs.project, plugins: [personGateStandIn(true, told.keep)] },
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            const installed = yield* installFixture(dirs.note)
            const request = yield* personThread('make the note narrower')
            const started = yield* kernel.invoke(pluginsEditStart, { plugin: 'note', directory: dirs.draft })
            yield* writeNote({ directory: started.directory, answer: 'narrow' })
            const applied = yield* kernel
              .invoke(pluginsEditApply, { plugin: 'note', directory: dirs.draft, request, summary: 'made the note narrower' })
              .pipe(asAgent)
            // It took the step the person would have, and the version that runs is the one the draft held.
            assert.notStrictEqual(applied.to, installed.lock.integrity)
            assert.strictEqual(yield* readAnswer('note.read'), 'narrow')
            // One notice, naming the plugin, what the change asks for and the command that puts the version before it back.
            assert.deepStrictEqual(yield* told.gate, [
              'It did what you would: apply your change to note, which asks for no permission beyond what this installation grants. To undo it: notre plugins edit undo note.',
            ])
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    boots,
  )

  it.live(
    'a person’s own apply tells nobody: the step was theirs to take',
    () =>
      Effect.gen(function* () {
        const dirs = yield* fixtures
        const told = yield* notices
        yield* writeNote({ directory: dirs.note, answer: 'note' })
        yield* session({
          home: dirs.home,
          profile: { project: dirs.project, plugins: [personGateStandIn(false, told.keep)] },
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            yield* installFixture(dirs.note)
            const request = yield* personThread('make the note narrower')
            const started = yield* kernel.invoke(pluginsEditStart, { plugin: 'note', directory: dirs.draft })
            yield* writeNote({ directory: started.directory, answer: 'narrow' })
            yield* kernel.invoke(pluginsEditApply, { plugin: 'note', directory: dirs.draft, request, summary: 'made the note narrower' })
            assert.strictEqual(yield* readAnswer('note.read'), 'narrow')
            assert.deepStrictEqual(yield* told.gate, [], 'nobody is told that a person took their own step')
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    boots,
  )

  it.live(
    'an agent’s apply outside full access is a person’s to answer, and tells nobody',
    () =>
      Effect.gen(function* () {
        const dirs = yield* fixtures
        const told = yield* notices
        yield* writeNote({ directory: dirs.note, answer: 'note' })
        yield* session({
          home: dirs.home,
          profile: { project: dirs.project, plugins: [personGateStandIn(false, told.keep)] },
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            const installed = yield* installFixture(dirs.note)
            const request = yield* personThread('make the note narrower')
            const started = yield* kernel.invoke(pluginsEditStart, { plugin: 'note', directory: dirs.draft })
            yield* writeNote({ directory: started.directory, answer: 'narrow' })
            const asked = yield* kernel
              .invoke(pluginsEditApply, { plugin: 'note', directory: dirs.draft, request, summary: 'made the note narrower' })
              .pipe(asAgent, Effect.flip)
            if (asked._tag !== 'ApprovalRequired') return yield* Effect.die(new Error(`expected a person to be asked, got ${asked._tag}`))
            assert.strictEqual(asked.operationId, 'plugins.edit.apply')
            assert.strictEqual(yield* readAnswer('note.read'), 'note', 'nothing went live')
            assert.strictEqual((yield* lockOf(dirs.home)).plugins['note']?.integrity, installed.lock.integrity)
            assert.deepStrictEqual(yield* told.gate, [], 'the card reaches the person; a notice would reach them a second time')
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    boots,
  )

  it.live(
    'apply is refused when another change goes live while it runs, and writes nothing over it',
    () =>
      Effect.gen(function* () {
        const dirs = yield* fixtures
        yield* writeNote({ directory: dirs.note, answer: 'note' })
        const gate = { reached: yield* Deferred.make<void>(), release: yield* Deferred.make<void>(), armed: false, held: false }
        yield* session({
          home: dirs.home,
          profile: { project: dirs.project, builtins: () => [...managerBuiltins, changeWhileHeld(gate)] },
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            yield* installFixture(dirs.note)
            const request = yield* personThread('make the note narrower')
            const started = yield* kernel.invoke(pluginsEditStart, { plugin: 'note', directory: dirs.draft })
            yield* writeNote({ directory: started.directory, answer: 'narrow' })
            const first = yield* kernel.invoke(pluginsEditApply, { plugin: 'note', directory: dirs.draft, request, summary: 'made the note narrower' })
            // A second change, started from the version that runs now, so its base is that version.
            const again = yield* kernel.invoke(pluginsEditStart, { plugin: 'note', directory: dirs.draft })
            assert.strictEqual(again.base, first.to, 'the draft starts from the version that runs, so only a change made while it runs can refuse it')
            yield* writeNote({ directory: again.directory, answer: 'narrower' })
            // The apply reads the version that runs, then stops on what the person asked for.
            gate.armed = true
            const calling = yield* Effect.forkChild(
              kernel.invoke(pluginsEditApply, { plugin: 'note', directory: dirs.draft, request, summary: 'made the note narrower still' }),
            )
            yield* Deferred.await(gate.reached).pipe(Effect.timeout('8 seconds'))
            // It goes on once the change that runs is undone: back to the author's version, made while it held still.
            yield* Deferred.succeed(gate.release, undefined)
            const refused = yield* Fiber.join(calling).pipe(Effect.timeout('10 seconds'), Effect.flip)
            if (refused._tag !== 'PluginOperationFailed') return assert.fail(`another change taking the version away is refused: got ${refused._tag}`)
            assert.include(refused.message, 'another change went live')
            assert.include(refused.hint, 'notre plugins edit start note')
            assert.strictEqual(yield* readAnswer('note.read'), 'note', 'the version the undo put back is the one that runs')
            assert.strictEqual((yield* lockOf(dirs.home)).plugins['note']?.integrity, first.from, 'the undo is not written over')
            assert.strictEqual(
              (yield* recordOf(`${dirs.home}/plugins/note/edits.json`)).versions.length,
              2,
              'the undo is the second change, and the apply that lost its version recorded nothing',
            )
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    boots * 2,
  )

  it.live(
    'apply is refused when another change went live since the draft started, and starting again picks the version that runs',
    () =>
      Effect.gen(function* () {
        const dirs = yield* fixtures
        yield* writeNote({ directory: dirs.note, answer: 'note' })
        yield* session({
          home: dirs.home,
          profile: { project: dirs.project },
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            yield* installFixture(dirs.note)
            const request = yield* personThread('make the note narrower')
            const started = yield* kernel.invoke(pluginsEditStart, { plugin: 'note', directory: dirs.draft })
            yield* writeNote({ directory: started.directory, answer: 'narrow' })
            const first = yield* kernel.invoke(pluginsEditApply, { plugin: 'note', directory: dirs.draft, request, summary: 'made the note narrower' })
            // The same draft again: it started from a version that no longer runs, so it must not go live over this one.
            const stale = yield* Effect.flip(kernel.invoke(pluginsEditApply, { plugin: 'note', directory: dirs.draft, request, summary: 'again' }))
            assert.strictEqual(stale._tag, 'PluginOperationFailed')
            assert.strictEqual(stale.message, 'another change went live since this draft started: run plugins.edit.start again')
            assert.strictEqual(yield* readAnswer('note.read'), 'narrow', 'the version that runs is untouched')
            // What that hint promises: start again copies the version that runs, and the next change starts from it.
            const restarted = yield* kernel.invoke(pluginsEditStart, { plugin: 'note', directory: dirs.draft })
            assert.strictEqual(restarted.base, first.to)
            assert.strictEqual(yield* readAnswer('note.read'), 'narrow', 'the refreshed draft holds the version that runs')
            yield* writeNote({ directory: restarted.directory, answer: 'narrower' })
            const second = yield* kernel.invoke(pluginsEditApply, { plugin: 'note', directory: dirs.draft, request, summary: 'made the note narrower still' })
            assert.strictEqual(second.version, 2)
            assert.strictEqual(yield* readAnswer('note.read'), 'narrower')
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    boots,
  )

  it.live(
    'a draft that asks for a new permission is refused with PluginPermissionsMissing until the person grants it',
    () =>
      Effect.gen(function* () {
        const dirs = yield* fixtures
        yield* writeNote({ directory: dirs.note, answer: 'note' })
        yield* session({
          home: dirs.home,
          profile: { project: dirs.project },
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            yield* installFixture(dirs.note)
            const request = yield* personThread('let the note read the network')
            const started = yield* kernel.invoke(pluginsEditStart, { plugin: 'note', directory: dirs.draft })
            yield* writeNote({
              directory: started.directory,
              answer: 'wide',
              manifest: { capabilities: { operations: ['note.read'], access: { net: true } } },
            })
            const missing = yield* Effect.flip(
              kernel.invoke(pluginsEditApply, { plugin: 'note', directory: dirs.draft, request, summary: 'reads the network' }),
            )
            assert.strictEqual(missing._tag, 'PluginPermissionsMissing')
            if (missing._tag !== 'PluginPermissionsMissing') return
            assert.deepStrictEqual(missing.missing, ['net'])
            assert.strictEqual(yield* readAnswer('note.read'), 'note', 'nothing went live')
            // Asked once: the grant comes with the same application, and the change goes live.
            const applied = yield* kernel.invoke(pluginsEditApply, {
              plugin: 'note',
              directory: dirs.draft,
              request,
              summary: 'reads the network',
              grant: ['net'],
            })
            assert.strictEqual(yield* readAnswer('note.read'), 'wide')
            assert.deepStrictEqual((yield* lockOf(dirs.home)).plugins['note']?.grant, ['net', 'trusted'])
            assert.strictEqual(applied.version, 1)
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    boots,
  )

  it.live(
    'a draft whose code throws while loading leaves the version that runs serving, and records nothing',
    () =>
      Effect.gen(function* () {
        const dirs = yield* fixtures
        const path = yield* Path.Path
        const fs = yield* FileSystem.FileSystem
        yield* writeNote({ directory: dirs.note, answer: 'note' })
        yield* session({
          home: dirs.home,
          profile: { project: dirs.project },
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            const installed = yield* installFixture(dirs.note)
            const request = yield* personThread('make the note narrower')
            const started = yield* kernel.invoke(pluginsEditStart, { plugin: 'note', directory: dirs.draft })
            yield* fs.writeFileString(path.join(started.directory, 'src', 'plugin.ts'), 'throw new Error("the draft throws while loading")\n')
            const refused = yield* Effect.flip(kernel.invoke(pluginsEditApply, { plugin: 'note', directory: dirs.draft, request, summary: 'narrower' }))
            assert.strictEqual(refused._tag, 'PluginOperationFailed')
            assert.strictEqual(yield* readAnswer('note.read'), 'note', 'make before break: the old version still serves')
            assert.strictEqual((yield* lockOf(dirs.home)).plugins['note']?.integrity, installed.lock.integrity)
            assert.isFalse(yield* fs.exists(path.join(dirs.home, 'plugins', 'note', 'edits.json')), 'a refused draft records nothing')
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    boots,
  )

  it.live(
    'a draft whose own tests fail is refused with the test that failed, changes nothing, and applies once they pass',
    () =>
      Effect.gen(function* () {
        const dirs = yield* fixtures
        const path = yield* Path.Path
        const fs = yield* FileSystem.FileSystem
        yield* writeNote({ directory: dirs.note, answer: 'note' })
        yield* session({
          home: dirs.home,
          profile: { project: dirs.project },
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            const installed = yield* installFixture(dirs.note)
            const request = yield* personThread('make the note narrower')
            const started = yield* kernel.invoke(pluginsEditStart, { plugin: 'note', directory: dirs.draft })
            yield* writeNote({ directory: started.directory, answer: 'narrow' })
            // The draft carries a test of its own that still expects the note the version that runs answers: red.
            yield* fs.makeDirectory(path.join(started.directory, 'test'), { recursive: true })
            const test = path.join(started.directory, 'test', 'note.test.ts')
            yield* fs.writeFileString(test, noteTest('note'))
            const refused = yield* Effect.flip(
              kernel.invoke(pluginsEditApply, { plugin: 'note', directory: dirs.draft, request, summary: 'made the note narrower' }),
            )
            assert.strictEqual(refused._tag, 'PluginOperationFailed')
            if (refused._tag !== 'PluginOperationFailed') return
            // The refusal quotes the failing test by name and says what to do next, so the person knows what to fix.
            assert.include(refused.message, 'fails its own tests')
            assert.include(String(refused.hint), 'test/note.test.ts > note > answers what the draft says')
            assert.include(String(refused.hint), "expected 'narrow' to equal 'note'")
            assert.include(String(refused.hint), `Fix the draft under ${started.directory} and apply it again.`)
            // Nothing went live and nothing was recorded: the same note serves, the lock says what it did, no record.
            assert.strictEqual(yield* readAnswer('note.read'), 'note', 'the version that runs is untouched')
            assert.strictEqual((yield* lockOf(dirs.home)).plugins['note']?.integrity, installed.lock.integrity)
            assert.isUndefined((yield* lockOf(dirs.home)).plugins['note']?.edited)
            assert.isFalse(yield* fs.exists(path.join(dirs.home, 'plugins', 'note', 'edits.json')), 'a red draft records nothing')
            // The draft is kept, its failing test with it, so it can be fixed where it is.
            assert.isTrue(yield* fs.exists(test), 'the draft folder stays, with the test that failed')
            // Fixed to expect what the draft says: the same draft applies, and that value is the one that serves.
            yield* fs.writeFileString(test, noteTest('narrow'))
            const applied = yield* kernel.invoke(pluginsEditApply, {
              plugin: 'note',
              directory: dirs.draft,
              request,
              summary: 'made the note narrower',
            })
            assert.strictEqual(applied.from, installed.lock.integrity)
            assert.strictEqual(applied.version, 1)
            assert.strictEqual(yield* readAnswer('note.read'), 'narrow')
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    draftTests,
  )

  it.live(
    'a draft whose own test fails inside its effect is refused with that test named, under a stack longer than the tail',
    () =>
      Effect.gen(function* () {
        const dirs = yield* fixtures
        const path = yield* Path.Path
        const fs = yield* FileSystem.FileSystem
        yield* writeNote({ directory: dirs.note, answer: 'note' })
        yield* session({
          home: dirs.home,
          profile: { project: dirs.project },
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            const installed = yield* installFixture(dirs.note)
            const request = yield* personThread('make the note narrower')
            const started = yield* kernel.invoke(pluginsEditStart, { plugin: 'note', directory: dirs.draft })
            yield* writeNote({ directory: started.directory, answer: 'narrow' })
            // The draft's test fails inside its effect and expects the note the version that runs answers: red.
            yield* fs.makeDirectory(path.join(started.directory, 'test'), { recursive: true })
            const test = path.join(started.directory, 'test', 'note.test.ts')
            yield* fs.writeFileString(test, noteEffectTest('note'))
            const refused = yield* Effect.flip(
              kernel.invoke(pluginsEditApply, { plugin: 'note', directory: dirs.draft, request, summary: 'made the note narrower' }),
            )
            assert.strictEqual(refused._tag, 'PluginOperationFailed')
            if (refused._tag !== 'PluginOperationFailed') return
            // Whatever the shape of the test, the refusal names it: a stack pushed it out of the tail the refusal quotes.
            assert.include(refused.message, 'fails its own tests')
            const hint = String(refused.hint)
            assert.isTrue(hint.includes('failed: test/note.test.ts > note > answers what the draft says\n'), hint)
            assert.include(hint, `Fix the draft under ${started.directory} and apply it again.`)
            // Nothing went live and nothing was recorded: the same note serves, the lock says what it did, no record.
            assert.strictEqual(yield* readAnswer('note.read'), 'note', 'the version that runs is untouched')
            assert.strictEqual((yield* lockOf(dirs.home)).plugins['note']?.integrity, installed.lock.integrity)
            assert.isFalse(yield* fs.exists(path.join(dirs.home, 'plugins', 'note', 'edits.json')), 'a red draft records nothing')
            // Fixed to expect what the draft says: the same draft applies, and that value is the one that serves.
            yield* fs.writeFileString(test, noteEffectTest('narrow'))
            const applied = yield* kernel.invoke(pluginsEditApply, {
              plugin: 'note',
              directory: dirs.draft,
              request,
              summary: 'made the note narrower',
            })
            assert.strictEqual(applied.version, 1)
            assert.strictEqual(yield* readAnswer('note.read'), 'narrow')
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    draftTests,
  )

  it.live(
    'undo puts the previous version back, and a second plugin changed in between keeps its own change',
    () =>
      Effect.gen(function* () {
        const dirs = yield* fixtures
        const path = yield* Path.Path
        yield* writeNote({ directory: dirs.note, answer: 'note' })
        yield* writeNote({ directory: dirs.other, id: 'other', answer: 'other' })
        yield* session({
          home: dirs.home,
          profile: { project: dirs.project },
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            yield* installFixture(dirs.note)
            yield* installFixture(dirs.other)
            const request = yield* personThread('make the note narrower')
            yield* kernel.invoke(pluginsEditStart, { plugin: 'note', directory: dirs.draft })
            yield* writeNote({ directory: path.join(dirs.draft, 'files'), answer: 'narrow' })
            const first = yield* kernel.invoke(pluginsEditApply, { plugin: 'note', directory: dirs.draft, request, summary: 'made the note narrower' })
            // A second plugin changes in between, then the note changes once more.
            const otherDraft = yield* kernel.invoke(pluginsEditStart, { plugin: 'other', directory: dirs.otherDraft })
            yield* writeNote({ directory: otherDraft.directory, id: 'other', answer: 'other narrow' })
            const other = yield* kernel.invoke(pluginsEditApply, { plugin: 'other', directory: dirs.otherDraft, request, summary: 'made the other narrower' })
            const restarted = yield* kernel.invoke(pluginsEditStart, { plugin: 'note', directory: dirs.draft })
            yield* writeNote({ directory: restarted.directory, answer: 'narrower' })
            const second = yield* kernel.invoke(pluginsEditApply, { plugin: 'note', directory: dirs.draft, request, summary: 'made the note narrower still' })
            assert.deepStrictEqual([first.version, other.version, second.version], [1, 1, 2])
            assert.strictEqual(yield* readAnswer('note.read'), 'narrower')
            assert.strictEqual(yield* readAnswer('other.read'), 'other narrow')
            // One undo moves one plugin: the note goes back to its first change, the other keeps its own.
            const back = yield* kernel.invoke(pluginsEditUndo, { plugin: 'note' })
            assert.deepStrictEqual([back.from, back.to, back.version], [second.to, first.to, 3])
            assert.strictEqual(yield* readAnswer('note.read'), 'narrow')
            assert.strictEqual(yield* readAnswer('other.read'), 'other narrow', 'the other plugin did not move')
            assert.strictEqual((yield* lockOf(dirs.home)).plugins['other']?.integrity, other.to)
            // And back to the author's own version, which drops `edited` so an update may take it again.
            const original = yield* kernel.invoke(pluginsEditUndo, { plugin: 'note', to: 'original' })
            assert.strictEqual(original.to, first.from)
            assert.strictEqual(yield* readAnswer('note.read'), 'note')
            assert.isUndefined((yield* lockOf(dirs.home)).plugins['note']?.edited)
            assert.strictEqual(yield* readAnswer('other.read'), 'other narrow')
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    boots,
  )

  it.live(
    'removal keeps the edited copy and the record of the change under plugin-edits',
    () =>
      Effect.gen(function* () {
        const dirs = yield* fixtures
        const fs = yield* FileSystem.FileSystem
        yield* writeNote({ directory: dirs.note, answer: 'note' })
        yield* session({
          home: dirs.home,
          profile: { project: dirs.project },
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            yield* installFixture(dirs.note)
            const request = yield* personThread('make the note narrower')
            const started = yield* kernel.invoke(pluginsEditStart, { plugin: 'note', directory: dirs.draft })
            yield* writeNote({ directory: started.directory, answer: 'narrow' })
            const applied = yield* kernel.invoke(pluginsEditApply, { plugin: 'note', directory: dirs.draft, request, summary: 'made the note narrower' })
            const removed = yield* kernel.invoke(pluginsRemove, { id: 'note', confirm: true })
            const kept = removed.files.filter(change => change.file.includes('plugin-edits'))
            assert.isAtLeast(kept.length, 2, 'the edited tree and the record are both kept')
            const recordFile = kept.find(change => change.file.endsWith('edits.json'))
            assert.isDefined(recordFile)
            if (recordFile === undefined) return
            const record = yield* recordOf(recordFile.file)
            assert.deepStrictEqual(
              record.versions.map(version => version.integrity),
              [applied.to],
            )
            assert.strictEqual(record.versions[0]?.words, 'make the note narrower')
            const tree = kept.find(change => !change.file.endsWith('edits.json'))
            assert.isDefined(tree)
            if (tree === undefined) return
            assert.include(yield* fs.readFileString(`${tree.file}/src/plugin.ts`), 'narrow')
            assert.isFalse(yield* fs.exists(`${dirs.home}/plugins/note`))
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    boots,
  )

  it.live(
    'the original a change records is the version that runs, after an undo to the author’s and an update',
    () =>
      Effect.gen(function* () {
        const dirs = yield* fixtures
        const path = yield* Path.Path
        const again = path.join(dirs.project, 'drafts', 'note-2')
        yield* writeNote({ directory: dirs.note, answer: 'note' })
        yield* session({
          home: dirs.home,
          profile: { project: dirs.project },
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            yield* installFixture(dirs.note)
            const request = yield* personThread('make the note narrower')
            const started = yield* kernel.invoke(pluginsEditStart, { plugin: 'note', directory: dirs.draft })
            yield* writeNote({ directory: started.directory, answer: 'narrow' })
            yield* kernel.invoke(pluginsEditApply, { plugin: 'note', directory: dirs.draft, request, summary: 'made the note narrower' })
            // Back to the author's version, and the author moved on since.
            yield* kernel.invoke(pluginsEditUndo, { plugin: 'note', to: 'original' })
            yield* writeNote({ directory: dirs.note, answer: 'from the author' })
            const [updated] = yield* kernel.invoke(pluginsUpdate, { id: 'note' })
            assert.isTrue(updated?.changed, 'the plugin runs the author’s new version')
            const now = (yield* lockOf(dirs.home)).plugins['note']?.integrity
            assert.isString(now)
            if (now === undefined) return
            // A change made now starts from the version that runs, so that is the original it records.
            const second = yield* kernel.invoke(pluginsEditStart, { plugin: 'note', directory: again })
            yield* writeNote({ directory: second.directory, answer: 'narrower again' })
            const applied = yield* kernel.invoke(pluginsEditApply, { plugin: 'note', directory: again, request, summary: 'made it narrower again' })
            assert.strictEqual(applied.from, now)
            assert.strictEqual(
              (yield* recordOf(`${dirs.home}/plugins/note/edits.json`)).original.integrity,
              now,
              'the record’s original is the version that ran',
            )
            // The change before this one is the version it started from, not the one the first change did.
            const back = yield* kernel.invoke(pluginsEditUndo, { plugin: 'note' })
            assert.strictEqual(back.to, now)
            assert.strictEqual(yield* readAnswer('note.read'), 'from the author')
            // And it can be undone again from there, back to the version the undo put back.
            const third = yield* kernel.invoke(pluginsEditStart, { plugin: 'note', directory: again })
            yield* writeNote({ directory: third.directory, answer: 'narrower still' })
            yield* kernel.invoke(pluginsEditApply, { plugin: 'note', directory: again, request, summary: 'made it narrower still' })
            const original = yield* kernel.invoke(pluginsEditUndo, { plugin: 'note', to: 'original' })
            assert.strictEqual(original.to, now)
            assert.strictEqual(yield* readAnswer('note.read'), 'from the author')
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    boots,
  )

  it.live(
    'starting again after another change moves the draft’s own edits beside it, and names the folder',
    () =>
      Effect.gen(function* () {
        const dirs = yield* fixtures
        const path = yield* Path.Path
        const fs = yield* FileSystem.FileSystem
        const second = path.join(dirs.project, 'drafts', 'note-2')
        yield* writeNote({ directory: dirs.note, answer: 'note' })
        yield* session({
          home: dirs.home,
          profile: { project: dirs.project },
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            yield* installFixture(dirs.note)
            const request = yield* personThread('make the note narrower')
            const first = yield* kernel.invoke(pluginsEditStart, { plugin: 'note', directory: dirs.draft })
            yield* writeNote({ directory: first.directory, answer: 'narrow' })
            yield* kernel.invoke(pluginsEditApply, { plugin: 'note', directory: dirs.draft, request, summary: 'made the note narrower' })
            // A second draft, started from what runs now, goes live: the first one's base is no longer what runs.
            const other = yield* kernel.invoke(pluginsEditStart, { plugin: 'note', directory: second })
            yield* writeNote({ directory: other.directory, answer: 'narrower' })
            const applied = yield* kernel.invoke(pluginsEditApply, { plugin: 'note', directory: second, request, summary: 'made the note narrower still' })
            const started = yield* kernel.invoke(pluginsEditStart, { plugin: 'note', directory: dirs.draft })
            const kept = Schema.decodeUnknownSync(Schema.Struct({ kept: Schema.optionalKey(Schema.String) }))(started).kept
            assert.isString(kept, 'the folder the draft’s edits were moved to is named')
            if (kept === undefined) return
            assert.isTrue(kept.startsWith(`${dirs.draft}.`), 'the folder sits beside the draft')
            assert.include(yield* fs.readFileString(path.join(kept, 'src', 'plugin.ts')), 'narrow', 'the edits are kept, not thrown away')
            assert.include(yield* fs.readFileString(path.join(started.directory, 'src', 'plugin.ts')), 'narrower', 'the draft holds the version that runs now')
            assert.strictEqual(started.base, applied.to)
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    boots,
  )

  it.live(
    'an agent drafts only in the folder its thread works in, and the default folder comes from there',
    () =>
      Effect.gen(function* () {
        const dirs = yield* fixtures
        const path = yield* Path.Path
        const fs = yield* FileSystem.FileSystem
        const outside = path.join(dirs.sources, 'elsewhere')
        yield* writeNote({ directory: dirs.note, answer: 'note' })
        yield* session({
          home: dirs.home,
          profile: { project: dirs.project },
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            yield* installFixture(dirs.note)
            const root = Schema.decodeUnknownSync(Schema.Struct({ root: Schema.String }))(yield* kernel.invokeEncoded('workspace.root', {}))
            // The default folder is the one the thread's own tools resolve against, not the server's folder.
            const started = yield* kernel.invoke(pluginsEditStart, { plugin: 'note' }).pipe(asAgent)
            assert.strictEqual(started.directory, path.join(root.root, '.notrecode', 'plugin-drafts', 'note', 'files'))
            // An agent that names a folder outside its workspace is refused, and nothing is written there.
            const refused = yield* kernel.invoke(pluginsEditStart, { plugin: 'note', directory: outside }).pipe(asAgent, Effect.flip)
            assert.strictEqual(refused._tag, 'PluginOperationFailed')
            if (refused._tag !== 'PluginOperationFailed') return
            assert.include(refused.message, outside)
            assert.include(String(refused.hint), '.notrecode/plugin-drafts')
            assert.isFalse(yield* fs.exists(outside), 'nothing was written outside the workspace')
            // A person may keep a draft where they like.
            const named = yield* kernel.invoke(pluginsEditStart, { plugin: 'note', directory: outside })
            assert.strictEqual(named.directory, path.join(outside, 'files'))
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    boots,
  )
})

/**
 * Step 3.5 of [plans/work/plugin-source.md](../../../plans/work/plugin-source.md): on a release, `plugins.edit.start`
 * fetches a built-in's own files at the commit the release was built from and checks them against the index that build
 * wrote, for a built-in whose package folder this checkout does not carry. Real implementations only: a kernel, a home on
 * disk, and a small repository served on a local port. The index is keyed the way the build keys it, by package name
 * (`@notrecode/packaged-only`), while an edit names the plugin (`packaged-only`).
 */

/** The package the fixture built-in's entry comes from, and the commit its release was built from. */
const releasePackage = '@notrecode/packaged-only'
const releasePlugin = 'packaged-only'
const commit = 'b'.repeat(40)
const later = 'd'.repeat(40)

/** The files of the package at that commit: what the repository serves and what the index hashed. */
const files = {
  'package.json': '{"name":"@notrecode/packaged-only","version":"1.2.3"}',
  'src/index.ts': 'export const packaged = 1\n',
}

/**
 * What a release carries: `builtin-sources.json`, keyed by package name, each package with its folder, its version and
 * the sha256 of every file of that folder at `sourceCommit`.
 */
const releaseIndex = (sourceCommit: string) =>
  Effect.gen(function* () {
    const digest = yield* Digest.Digest
    const listed = yield* Effect.forEach(
      Object.entries(files),
      ([path, text]) => Effect.map(digest.digestHex(Digest.sha256, new TextEncoder().encode(text)), sha256 => ({ path, sha256 })),
      { concurrency: 4 },
    )

    return JSON.stringify({
      format: 'notrecode.builtin-sources',
      version: 1,
      sourceCommit,
      packages: { [releasePackage]: { directory: 'plugins/packaged-only', version: '1.2.3', ids: [releasePlugin], files: listed } },
    })
  }).pipe(Effect.provide(Digest.layerWebCrypto))

/** A small repository serving the package at both commits, with a switch that takes it offline. */
const repository = (up: Ref.Ref<boolean>, at: string = commit) =>
  Effect.gen(function* () {
    const server = yield* makeNodeHttpServer({ port: 0, host: '127.0.0.1' })
    yield* server.serve(
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest
        // 503 is what an address answers when nothing is behind it, as an offline machine or a mirror that is down.
        if (!(yield* Ref.get(up))) return HttpServerResponse.text('down', { status: 503 })
        const asked = Object.entries(files).find(([file]) => decodeURIComponent(request.url) === `/${at}/plugins/packaged-only/${file}`)

        return asked === undefined ? HttpServerResponse.text('not found', { status: 404 }) : HttpServerResponse.text(asked[1])
      }),
    )

    return `${HttpServer.formatAddress(server.address)}/{commit}/{path}`
  })

/** Where this installation reads a built-in's files from: the fixture repository, written before the boot reads it. */
const pointAt = (home: string, url: string) =>
  Effect.flatMap(FileSystem.FileSystem, fs =>
    fs
      .makeDirectory(home, { recursive: true })
      .pipe(
        Effect.andThen(
          fs.writeFileString(`${home}/config.json`, JSON.stringify({ plugins: { builtin: { 'plugin-manager': { config: { builtinSource: { url } } } } } })),
        ),
      ),
  )

// One at a time: the three share the process-wide `NOTRE_BUILTIN_SOURCES` the boot reads the release's index from.
describe('drafting a built-in from the source its release was built from', () => {
  it.live(
    'drafts the plugin its own package holds the files of, fetched at the commit and checked against the index',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const dirs = yield* scratch
        const up = yield* Ref.make(true)
        const url = yield* repository(up)
        yield* pointAt(dirs.home, url)
        globalThis.NOTRE_BUILTIN_SOURCES = yield* releaseIndex(commit)
        const draft = path.join(dirs.root, 'draft')
        try {
          yield* session({
            home: dirs.home,
            profile: { project: dirs.project, builtins: () => [...managerBuiltins, packagedOnly] },
            use: Effect.gen(function* () {
              const kernel = yield* Kernel
              const started = yield* kernel.invoke(pluginsEditStart, { plugin: releasePlugin, directory: draft }).pipe(asPerson)

              assert.strictEqual(started.plugin, releasePlugin)
              assert.strictEqual(started.directory, path.join(draft, 'files'))
              assert.strictEqual(started.version, '1.2.3')
              assert.strictEqual(started.base, `builtin:${commit}`, 'the draft says which commit it started from')
              assert.strictEqual(yield* fs.readFileString(path.join(started.directory, 'src', 'index.ts')), files['src/index.ts'])
              assert.deepInclude(JSON.parse(yield* fs.readFileString(path.join(draft, 'draft.json'))), {
                plugin: releasePlugin,
                base: `builtin:${commit}`,
              })
            }),
          })
        } finally {
          globalThis.NOTRE_BUILTIN_SOURCES = undefined
        }
      }).pipe(Effect.provide(NodeServices.layer)),
    boots,
  )

  it.live(
    'a fetch that fails leaves no draft folder behind, and the next try drafts it',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const dirs = yield* scratch
        const up = yield* Ref.make(false)
        const url = yield* repository(up)
        yield* pointAt(dirs.home, url)
        globalThis.NOTRE_BUILTIN_SOURCES = yield* releaseIndex(commit)
        const draft = path.join(dirs.root, 'draft')
        try {
          yield* session({
            home: dirs.home,
            profile: { project: dirs.project, builtins: () => [...managerBuiltins, packagedOnly] },
            use: Effect.gen(function* () {
              const kernel = yield* Kernel
              const refused = yield* kernel.invoke(pluginsEditStart, { plugin: releasePlugin, directory: draft }).pipe(asPerson, Effect.flip)

              assert.include(refused.message, releasePlugin)
              assert.include(refused.hint, `notre plugins edit start ${releasePlugin}`, 'the hint names the command a person runs')
              assert.isFalse(yield* fs.exists(draft), 'a refused fetch keeps nothing, not even an empty draft folder')
              // The same draft, once the address answers: nothing of the failed try was in the way.
              yield* Ref.set(up, true)
              const started = yield* kernel.invoke(pluginsEditStart, { plugin: releasePlugin, directory: draft }).pipe(asPerson)
              assert.strictEqual(yield* fs.readFileString(path.join(started.directory, 'src', 'index.ts')), files['src/index.ts'])
            }),
          })
        } finally {
          globalThis.NOTRE_BUILTIN_SOURCES = undefined
        }
      }).pipe(Effect.provide(NodeServices.layer)),
    boots,
  )

  it.live(
    'a fetch that fails leaves an older draft exactly as it was: its files, its draft record and no folder beside it',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const dirs = yield* scratch
        const up = yield* Ref.make(true)
        const url = yield* repository(up)
        yield* pointAt(dirs.home, url)
        globalThis.NOTRE_BUILTIN_SOURCES = yield* releaseIndex(commit)
        const draft = path.join(dirs.root, 'draft')
        try {
          yield* session({
            home: dirs.home,
            profile: { project: dirs.project, builtins: () => [...managerBuiltins, packagedOnly] },
            use: Effect.gen(function* () {
              const kernel = yield* Kernel
              const older = yield* kernel.invoke(pluginsEditStart, { plugin: releasePlugin, directory: draft }).pipe(asPerson)
              // The person's own change in the draft, and the record that says where it started.
              const edited = `${files['src/index.ts']}// narrower\n`
              yield* fs.writeFileString(path.join(older.directory, 'src', 'index.ts'), edited)
              const record = yield* fs.readFileString(path.join(draft, 'draft.json'))
              // A newer release, whose source this installation cannot read: the draft must survive the attempt.
              globalThis.NOTRE_BUILTIN_SOURCES = yield* releaseIndex(later)
              yield* Ref.set(up, false)
              const refused = yield* kernel.invoke(pluginsEditStart, { plugin: releasePlugin, directory: draft }).pipe(asPerson, Effect.flip)

              assert.include(refused.hint, `notre plugins edit start ${releasePlugin}`)
              assert.strictEqual(yield* fs.readFileString(path.join(draft, 'draft.json')), record, 'the draft record is unchanged')
              assert.strictEqual(yield* fs.readFileString(path.join(draft, 'files', 'src', 'index.ts')), edited, 'the change is still there')
              assert.deepStrictEqual((yield* fs.readDirectory(draft)).toSorted(), ['draft.json', 'files'], 'nothing was moved beside the draft')
            }),
          })
        } finally {
          globalThis.NOTRE_BUILTIN_SOURCES = undefined
        }
      }).pipe(Effect.provide(NodeServices.layer)),
    boots,
  )
})

/** The installation's record of edited built-ins, as the boot reads it. */
const OverridesRecord = Schema.Struct({
  overrides: Schema.Array(Schema.Struct({ plugin: Schema.String, directory: Schema.String, base: Schema.String })),
})

/**
 * The inspect panel turned on, the way a person turns one on: it is off by default, and a test that reads which copy
 * serves needs it loaded. Written before the boot reads the installation's config.
 */
const enableInspect = (home: string, mode?: 'full-access') =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    yield* fs.makeDirectory(home, { recursive: true })
    yield* fs.writeFileString(
      path.join(home, 'config.json'),
      JSON.stringify({
        ...(mode === undefined ? {} : { approvals: { mode } }),
        plugins: { builtin: { inspect: { enabled: true } } },
      }),
    )
  })

const overridesOf = (home: string) =>
  Effect.flatMap(Effect.service(FileSystem.FileSystem), fs => fs.readFileString(`${home}/plugin-overrides.json`)).pipe(
    Effect.map(text => Schema.decodeUnknownSync(Schema.fromJsonString(OverridesRecord))(text)),
    Effect.option,
  )

/** What the boot says about the edited copies it selected: the reason a copy is not the one serving, and the ones serving. */
const editsOf = Effect.flatMap(Effect.service(PluginControl), control => control.active)

/** The plugin of the catalog named `id`, as `plugins.list` answers it. */
const summaryOf = (id: string) =>
  Effect.flatMap(Effect.service(Kernel), kernel => kernel.invoke(pluginsList, {})).pipe(Effect.map(rows => rows.find(row => row.id === id)))

const copyTest = (id: string, answer: string) => `import { assert, describe, it } from '@effect/vitest'
import { layer } from '@notrecode/kernel/kernel'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { Effect } from 'effect'
import plugin from '../src/copy.ts'

describe('${id}', () => {
  it('answers what the copy says', async () => {
    const read = Effect.gen(function* () {
      const kernel = yield* Kernel
      return yield* kernel.invokeEncoded('${id}.read', {})
    }).pipe(Effect.provide(layer([plugin])))
    assert.strictEqual(await Effect.runPromise(read), ${JSON.stringify(answer)})
  })
})
`

/**
 * A draft of a built-in as a test changes it: the copy's package names the built-in and the entry the boot imports, that
 * entry declares `id` and loads a plugin that answers `answer` at `<id>.read`, and the copy's own `test/` holds the one
 * test that says so. `manifest` is what the copy's package asks for beyond the built-in — the rights and the plugin
 * dependencies a person is asked about. The package's own tests are replaced, because a draft folder runs its own.
 */
const writeBuiltinCopy = (options: {
  readonly directory: string
  readonly id: string
  readonly answer: string
  readonly manifest?: Readonly<Record<string, Schema.Json>>
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    yield* fs.makeDirectory(path.join(options.directory, 'src'), { recursive: true })
    yield* fs.writeFileString(
      path.join(options.directory, 'package.json'),
      JSON.stringify(
        {
          name: `@notrecode/${options.id}`,
          version: '0.0.0',
          private: true,
          type: 'module',
          exports: { './builtin': './src/builtin.ts' },
          notrecode: { id: options.id, ...options.manifest },
        },
        null,
        2,
      ),
    )
    yield* fs.writeFileString(
      path.join(options.directory, 'src', 'copy.ts'),
      `import { contribute } from '@notrecode/kernel/contribution'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { Effect, Schema } from 'effect'

const read = defineOperation({ id: '${options.id}.read', kind: 'query', description: 'Answers what the copy says.', input: Schema.Struct({}), output: Schema.String })

export default definePlugin({
  id: '${options.id}',
  version: '0.0.1',
  operations: [read],
  setup: Effect.succeed([contribute(read).impl({ name: 'copy', run: () => Effect.succeed(${JSON.stringify(options.answer)}) })]),
})
`,
    )
    yield* fs.writeFileString(
      path.join(options.directory, 'src', 'builtin.ts'),
      `import { Schema } from 'effect'
import plugin from './copy.ts'

export const editedBuiltin = {
  id: '${options.id}',
  description: 'The copy this installation runs.',
  config: Schema.Struct({}),
  load: async () => [plugin],
}
`,
    )
    yield* fs.remove(path.join(options.directory, 'test'), { recursive: true, force: true })
    yield* fs.makeDirectory(path.join(options.directory, 'test'), { recursive: true })
    yield* fs.writeFileString(path.join(options.directory, 'test', 'copy.test.ts'), copyTest(options.id, options.answer))
  })

describe.concurrent('changing a built-in plugin', () => {
  it.live(
    'start copies the package folder of a built-in on a source checkout into a draft, without its dependencies or a build',
    () =>
      Effect.gen(function* () {
        const dirs = yield* fixtures
        const path = yield* Path.Path
        const fs = yield* FileSystem.FileSystem
        yield* session({
          home: dirs.home,
          profile: { project: dirs.project },
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            const anatomy = Schema.decodeUnknownSync(Anatomy)(yield* kernel.invokeEncoded('plugins.anatomy', { id: 'inspect' }))
            const source = anatomy.source?.directory
            assert.strictEqual(anatomy.source?.kind, 'builtin', 'this build runs from a checkout, so it names the folder a built-in comes from')
            assert.isString(source)
            if (typeof source !== 'string') return
            const draft = yield* kernel.invoke(pluginsEditStart, { plugin: 'inspect', directory: dirs.draft })
            assert.strictEqual(draft.plugin, 'inspect')
            assert.strictEqual(draft.directory, path.join(dirs.draft, 'files'), 'a draft folder holds files/, the tree an agent edits')
            assert.match(draft.base, /^sha256-/u, 'the base is the content hash of the files the draft holds')
            assert.strictEqual(draft.version, '0.0.0')
            assert.strictEqual(draft.guide, path.join(draft.directory, 'README.md'), "the author's guide comes with it")
            assert.isUndefined(draft.kept)
            assert.strictEqual(
              yield* fs.readFileString(path.join(draft.directory, 'package.json')),
              yield* fs.readFileString(path.join(source, 'package.json')),
              'the draft is a copy of the package folder the anatomy names',
            )
            assert.strictEqual(
              yield* fs.readFileString(path.join(draft.directory, 'src', 'plugin.ts')),
              yield* fs.readFileString(path.join(source, 'src', 'plugin.ts')),
              'its sources come with it',
            )
            // The package folder has its dependencies installed beside it, and a build could have written folders: neither
            // is source, so a draft holds neither.
            assert.isTrue(yield* fs.exists(path.join(source, 'node_modules')), 'the package folder has its dependencies installed')
            assert.isFalse(yield* fs.exists(path.join(draft.directory, 'node_modules')), 'a draft holds no dependencies')
            assert.isFalse(yield* fs.exists(path.join(draft.directory, '.git')), 'a draft holds no version control metadata')
            // Started again on the same source: the same draft, never a second copy of it, and nothing moved aside.
            assert.deepStrictEqual(yield* kernel.invoke(pluginsEditStart, { plugin: 'inspect', directory: dirs.draft }), draft)
            yield* fs.writeFileString(path.join(draft.directory, 'WHAT-I-CHANGED.md'), 'narrower\n')
            const again = yield* kernel.invoke(pluginsEditStart, { plugin: 'inspect', directory: dirs.draft })
            assert.strictEqual(again.base, draft.base)
            assert.isUndefined(again.kept, 'the source did not change, so nothing was moved beside the draft')
            assert.isTrue(yield* fs.exists(path.join(draft.directory, 'WHAT-I-CHANGED.md')), 'what was changed in the draft stays')
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    boots,
  )

  it.live(
    'a built-in whose source this installation does not carry is refused, and the hint names what to do',
    () =>
      Effect.gen(function* () {
        const dirs = yield* fixtures
        yield* session({
          home: dirs.home,
          profile: { project: dirs.project, builtins: () => [...managerBuiltins, packagedOnly] },
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            const refused = yield* Effect.flip(kernel.invoke(pluginsEditStart, { plugin: 'packaged-only', directory: dirs.draft }))
            assert.strictEqual(refused._tag, 'PluginOperationFailed')
            if (refused._tag !== 'PluginOperationFailed') return
            assert.include(refused.message, 'built-in')
            assert.include(String(refused.hint), 'source checkout', 'the hint says what a person does instead')
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    boots,
  )

  it.live(
    'apply writes the record of edited built-ins, and the next boot runs the copy instead of the built-in',
    () =>
      Effect.gen(function* () {
        const dirs = yield* fixtures
        const path = yield* Path.Path
        const fs = yield* FileSystem.FileSystem
        yield* enableInspect(dirs.home)
        yield* session({
          home: dirs.home,
          profile: { project: dirs.project },
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            const request = yield* personThread('make the inspect panel narrower')
            const draft = yield* kernel.invoke(pluginsEditStart, { plugin: 'inspect', directory: dirs.draft })
            yield* writeBuiltinCopy({ directory: draft.directory, id: 'inspect', answer: 'narrower' })
            const applied = yield* kernel.invoke(pluginsEditApply, {
              plugin: 'inspect',
              directory: dirs.draft,
              request,
              summary: 'made the inspect panel narrower',
            })
            assert.strictEqual(applied.plugin, 'inspect')
            assert.strictEqual(applied.from, draft.base, 'the copy started from the files this installation carries')
            assert.notStrictEqual(applied.to, draft.base, 'the copy is what the change holds')
            assert.isUndefined(applied.version, 'a built-in numbers no changes: its record holds one copy')
            assert.isUndefined(applied.generation, 'nothing reloads: a built-in cannot be swapped while it serves')
            assert.strictEqual(
              applied.next,
              'inspect runs the copy from the next start: restart NOTREcode (`notre serve --restart`, or Restart server in Update NOTREcode).',
              'the answer says a restart is needed, and how',
            )
            // The record names the one copy, with the base it started from: what the boot reads before it composes.
            const record = yield* overridesOf(dirs.home)
            assert.isTrue(record._tag === 'Some', 'the record was written')
            if (record._tag !== 'Some') return
            const kept = record.value.overrides[0]
            assert.strictEqual(record.value.overrides.length, 1, 'one active copy per built-in')
            assert.strictEqual(kept?.plugin, 'inspect')
            assert.strictEqual(kept?.base, draft.base)
            assert.isTrue(
              String(kept?.directory).startsWith(path.join(dirs.home, 'plugin-builtins', 'inspect')),
              'the copy lives in the installation’s own data',
            )
            assert.notStrictEqual(kept?.directory, draft.directory, 'the draft is not what the record names')
            assert.strictEqual(
              yield* fs.readFileString(path.join(String(kept?.directory), 'src', 'copy.ts')),
              yield* fs.readFileString(path.join(draft.directory, 'src', 'copy.ts')),
              'the copy holds the draft’s files as they were applied',
            )
            // Nothing reloaded in the process that wrote it: the copy is the next start's.
            assert.strictEqual((yield* Effect.exit(kernel.invokeEncoded('inspect.read', {})))._tag, 'Failure', 'the copy does not run inside the call')
            assert.isFalse(yield* fs.exists(path.join(dirs.home, 'plugins', 'inspect')), 'no installed copy of a built-in is written')
            // The version the change started from is kept beside the copy: an installation update merges the two, and it
            // has the version the change was made against only from here (`builtin-carry.ts`).
            const madeAgainst = path.join(dirs.home, 'plugin-builtins', 'inspect', Store.contentDirectory(draft.base))
            assert.isTrue(yield* fs.exists(madeAgainst), 'the version the change was made against is kept')
            assert.strictEqual(
              yield* Store.contentHash(madeAgainst, draftSourceSkip).pipe(Effect.provide(Digest.layerWebCrypto)),
              draft.base,
              'and it is that version, by its own hash',
            )
          }),
        })
        // Its next boot: the catalog is composed with the copy, which serves in place of the built-in's package.
        yield* session({
          home: dirs.home,
          profile: { project: dirs.project },
          use: Effect.gen(function* () {
            assert.strictEqual(yield* readAnswer('inspect.read'), 'narrower', 'the boot composed its catalog with the copy')
            const listed = yield* summaryOf('inspect')
            assert.isDefined(listed)
            if (listed === undefined) return
            assert.strictEqual(listed.kind, 'builtin', 'an edited built-in is still a built-in')
            assert.strictEqual(listed.status, 'enabled', 'the copy serves')
            assert.deepStrictEqual(listed.diagnostics, [], 'nothing is wrong with this copy')
            const active = yield* editsOf
            assert.isUndefined(active.edits.inspect, 'the copy serves, so no reason is reported for it')
            assert.deepStrictEqual(active.members.inspect, ['inspect'], 'one copy of the built-in serves')
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    draftTests,
  )

  it.live(
    'undo drops the entry, and the next boot runs the built-in again',
    () =>
      Effect.gen(function* () {
        const dirs = yield* fixtures
        yield* enableInspect(dirs.home)
        yield* session({
          home: dirs.home,
          profile: { project: dirs.project },
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            const request = yield* personThread('make the inspect panel narrower')
            const draft = yield* kernel.invoke(pluginsEditStart, { plugin: 'inspect', directory: dirs.draft })
            yield* writeBuiltinCopy({ directory: draft.directory, id: 'inspect', answer: 'narrower' })
            const applied = yield* kernel.invoke(pluginsEditApply, {
              plugin: 'inspect',
              directory: dirs.draft,
              request,
              summary: 'made the inspect panel narrower',
            })
            // A built-in keeps no numbered changes: its record holds one copy, so only a number is refused.
            const numbered = yield* Effect.flip(kernel.invoke(pluginsEditUndo, { plugin: 'inspect', to: 1 }))
            assert.strictEqual(numbered._tag, 'PluginOperationFailed')
            if (numbered._tag === 'PluginOperationFailed') assert.include(numbered.message, 'keeps no numbered changes')
            const undone = yield* kernel.invoke(pluginsEditUndo, { plugin: 'inspect' })
            assert.strictEqual(undone.plugin, 'inspect')
            assert.strictEqual(undone.from, applied.to, 'the copy that ran is what the undo moved away from')
            assert.notStrictEqual(undone.to, applied.to, "the built-in's own files are what runs again")
            assert.isUndefined(undone.version, 'an undo of a built-in numbers nothing')
            assert.isUndefined(undone.generation, 'nothing reloads')
            assert.include(String(undone.next), 'notre serve --restart', 'the answer names the restart that runs the built-in again')
            const record = yield* overridesOf(dirs.home)
            assert.isTrue(record._tag === 'Some')
            if (record._tag === 'Some') assert.deepStrictEqual(record.value.overrides, [], 'the record names no copy of it any more')
            // Nothing to undo twice: the built-in is what this installation ships.
            const again = yield* Effect.flip(kernel.invoke(pluginsEditUndo, { plugin: 'inspect' }))
            assert.strictEqual(again._tag, 'PluginOperationFailed')
            if (again._tag === 'PluginOperationFailed') assert.include(again.message, 'runs the version notrecode ships')
          }),
        })
        yield* session({
          home: dirs.home,
          profile: { project: dirs.project },
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            assert.strictEqual((yield* Effect.exit(kernel.invokeEncoded('inspect.read', {})))._tag, 'Failure', 'the built-in runs again')
            const listed = yield* summaryOf('inspect')
            assert.isDefined(listed)
            if (listed === undefined) return
            assert.strictEqual(listed.status, 'enabled')
            assert.deepStrictEqual(listed.diagnostics, [])
            const active = yield* editsOf
            assert.deepStrictEqual(active.edits, {}, 'no copy is reported as skipped')
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    draftTests,
  )

  it.live(
    "an agent's apply of a built-in's change asks like an installed plugin's",
    () =>
      Effect.gen(function* () {
        const dirs = yield* fixtures
        yield* enableInspect(dirs.home)
        yield* session({
          home: dirs.home,
          profile: { project: dirs.project },
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            const request = yield* personThread('make the inspect panel narrower')
            const draft = yield* kernel.invoke(pluginsEditStart, { plugin: 'inspect', directory: dirs.draft })
            yield* writeBuiltinCopy({ directory: draft.directory, id: 'inspect', answer: 'narrower' })
            // Nothing added, and the agent's call is put to the person all the same: the same order the installed branch
            // takes, and the words they wrote are what the card carries.
            const asked = yield* kernel
              .invoke(pluginsEditApply, { plugin: 'inspect', directory: dirs.draft, request, summary: 'made the inspect panel narrower' })
              .pipe(asAgent, Effect.flip)
            if (asked._tag !== 'ApprovalRequired') return yield* Effect.die(new Error(`expected a person's answer, got ${asked._tag}`))
            assert.strictEqual(asked.operationId, 'plugins.edit.apply')
            assert.include(asked.reason, 'inspect')
            assert.include(asked.reason, '“make the inspect panel narrower”', "the card quotes the person's words")
            // A right the copy adds is named on the same card, beside those words.
            yield* writeBuiltinCopy({ directory: draft.directory, id: 'inspect', answer: 'wide', manifest: { capabilities: { access: { net: true } } } })
            const added = yield* kernel
              .invoke(pluginsEditApply, { plugin: 'inspect', directory: dirs.draft, request, summary: 'let the panel read the network' })
              .pipe(asAgent, Effect.flip)
            if (added._tag !== 'ApprovalRequired') return yield* Effect.die(new Error(`expected a person's answer, got ${added._tag}`))
            assert.include(added.reason, 'net', 'the card names the right the copy adds')
            assert.isTrue((yield* overridesOf(dirs.home))._tag === 'None', 'an ask records nothing')
            // Their own call runs: the yes is theirs to give, and the copy keeps the built-in's own rights.
            yield* kernel.invoke(pluginsEditApply, { plugin: 'inspect', directory: dirs.draft, request, summary: 'let the panel read the network' })
            const recorded = yield* overridesOf(dirs.home)
            assert.isTrue(recorded._tag === 'Some')
            if (recorded._tag === 'Some') assert.strictEqual(recorded.value.overrides[0]?.plugin, 'inspect')
            // A built-in keeps its own rights, so a grant is refused whoever names it, never quietly ignored.
            const byPerson = yield* Effect.flip(
              kernel.invoke(pluginsEditApply, { plugin: 'inspect', directory: dirs.draft, request, summary: 'granted net', grant: ['net'] }),
            )
            assert.strictEqual(byPerson._tag, 'PluginOperationFailed')
            if (byPerson._tag === 'PluginOperationFailed') assert.include(byPerson.message, 'a grant adds nothing')
            const grantByAgent = yield* kernel
              .invoke(pluginsEditApply, { plugin: 'inspect', directory: dirs.draft, request, summary: 'granted net', grant: ['net'] })
              .pipe(asAgent, Effect.flip)
            assert.strictEqual(grantByAgent._tag, 'PluginOperationFailed')
            if (grantByAgent._tag === 'PluginOperationFailed') assert.include(grantByAgent.message, 'a built-in', 'the same refusal reaches an agent')
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    draftTests,
  )

  it.live(
    "an agent's apply of a built-in's change runs in full access without asking, and the owner is told what it did",
    () =>
      Effect.gen(function* () {
        const dirs = yield* fixtures
        const path = yield* Path.Path
        const told = yield* notices
        // The installation's own mode, read before the boot: full access is what a person set, and it asks them nothing.
        yield* enableInspect(dirs.home, 'full-access')
        yield* session({
          home: dirs.home,
          profile: { project: dirs.project, plugins: [personGateStandIn(true, told.keep)] },
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            const request = yield* personThread('make the inspect panel narrower')
            const draft = yield* kernel.invoke(pluginsEditStart, { plugin: 'inspect', directory: dirs.draft })
            yield* writeBuiltinCopy({ directory: draft.directory, id: 'inspect', answer: 'narrower' })
            const applied = yield* kernel
              .invoke(pluginsEditApply, { plugin: 'inspect', directory: dirs.draft, request, summary: 'made the inspect panel narrower' })
              .pipe(asAgent)
            assert.strictEqual(applied.plugin, 'inspect')
            assert.isUndefined(applied.generation, 'nothing reloads')
            // One notice: the built-in it changed, that its copy keeps the built-in's own rights, and the undo.
            assert.deepStrictEqual(yield* told.gate, [
              'It did what you would: apply your change to the built-in inspect, which keeps its own rights. To undo it: notre plugins edit undo inspect.',
            ])
            const record = yield* overridesOf(dirs.home)
            assert.isTrue(record._tag === 'Some', 'the copy was recorded')
            if (record._tag !== 'Some') return
            assert.strictEqual(record.value.overrides.length, 1, 'one active copy per built-in')
            assert.isTrue(
              String(record.value.overrides[0]?.directory).startsWith(path.join(dirs.home, 'plugin-builtins', 'inspect')),
              'the copy the apply kept is the one it recorded',
            )
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    draftTests,
  )

  it.live(
    "a no leaves the record of a built-in's change as it was",
    () =>
      Effect.gen(function* () {
        const dirs = yield* fixtures
        yield* enableInspect(dirs.home)
        yield* session({
          home: dirs.home,
          profile: { project: dirs.project },
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            const request = yield* personThread('make the inspect panel narrower')
            const draft = yield* kernel.invoke(pluginsEditStart, { plugin: 'inspect', directory: dirs.draft })
            yield* writeBuiltinCopy({ directory: draft.directory, id: 'inspect', answer: 'narrower' })
            yield* kernel.invoke(pluginsEditApply, { plugin: 'inspect', directory: dirs.draft, request, summary: 'made the inspect panel narrower' })
            const before = yield* overridesOf(dirs.home)
            assert.isTrue(before._tag === 'Some', 'the first change was recorded')
            // A second change, asked for by an agent: it is put to the person, who does not say yes.
            yield* writeBuiltinCopy({ directory: draft.directory, id: 'inspect', answer: 'wider' })
            const asked = yield* kernel
              .invoke(pluginsEditApply, { plugin: 'inspect', directory: dirs.draft, request, summary: 'made the panel wider' })
              .pipe(asAgent, Effect.flip)
            assert.strictEqual(asked._tag, 'ApprovalRequired')
            assert.deepStrictEqual(yield* overridesOf(dirs.home), before, 'the record is exactly what it was')
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    draftTests,
  )

  it.live(
    'the copy a start runs is the one that was applied',
    () =>
      Effect.gen(function* () {
        const dirs = yield* fixtures
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        yield* enableInspect(dirs.home)
        yield* session({
          home: dirs.home,
          profile: { project: dirs.project },
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            const request = yield* personThread('make the inspect panel narrower')
            const draft = yield* kernel.invoke(pluginsEditStart, { plugin: 'inspect', directory: dirs.draft })
            yield* writeBuiltinCopy({ directory: draft.directory, id: 'inspect', answer: 'narrower' })
            yield* kernel.invoke(pluginsEditApply, { plugin: 'inspect', directory: dirs.draft, request, summary: 'made the inspect panel narrower' })
            // What a person writes in the draft afterwards is theirs, and is not what this installation runs.
            yield* writeBuiltinCopy({ directory: draft.directory, id: 'inspect', answer: 'wider' })
            // And a draft started again on another base re-copies the files, which the record does not follow either.
            yield* fs.writeFileString(
              path.join(dirs.draft, 'draft.json'),
              JSON.stringify({ plugin: 'inspect', base: `sha256-${'e'.repeat(64)}`, createdAt: 0 }),
            )
            const again = yield* kernel.invoke(pluginsEditStart, { plugin: 'inspect', directory: dirs.draft })
            assert.isDefined(again.kept, 'the draft’s files moved beside it, so nothing was lost')
            const recopied = yield* fs.readFileString(path.join(again.directory, 'src', 'copy.ts')).pipe(Effect.option)
            assert.isTrue(Option.isNone(recopied), 'the files are the checkout’s own again')
          }),
        })
        // The start after them: the copy the apply kept is the one that serves.
        yield* session({
          home: dirs.home,
          profile: { project: dirs.project },
          use: Effect.gen(function* () {
            assert.strictEqual(yield* readAnswer('inspect.read'), 'narrower', 'the copy that was applied is what runs')
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    draftTests,
  )

  it.live(
    'a draft that changes during an apply records nothing',
    () =>
      Effect.gen(function* () {
        const dirs = yield* fixtures
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const kept = path.join(dirs.home, 'plugin-builtins', 'inspect')
        yield* enableInspect(dirs.home)
        yield* session({
          home: dirs.home,
          profile: { project: dirs.project },
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            const request = yield* personThread('make the inspect panel narrower')
            const draft = yield* kernel.invoke(pluginsEditStart, { plugin: 'inspect', directory: dirs.draft })
            yield* writeBuiltinCopy({ directory: draft.directory, id: 'inspect', answer: 'narrower' })
            assert.isTrue((yield* overridesOf(dirs.home))._tag === 'None', 'nothing is recorded before an apply')
            // The draft changes inside the copy the apply keeps, after it hashed that draft: what the copy holds is then
            // not the tree that passed the checks, so nothing may be recorded. This draft only: the tests beside this one
            // copy their own drafts in the same worker.
            const copying = Store.copyTree
            Object.assign(Store, {
              copyTree: (options: Parameters<typeof copying>[0]) =>
                options.from === draft.directory
                  ? Effect.andThen(fs.writeFileString(path.join(draft.directory, 'src', 'copy.ts'), 'export default null\n'), copying(options))
                  : copying(options),
            })
            try {
              const refused = yield* Effect.flip(
                kernel.invoke(pluginsEditApply, { plugin: 'inspect', directory: dirs.draft, request, summary: 'made the inspect panel narrower' }),
              )
              assert.strictEqual(refused._tag, 'PluginOperationFailed')
              if (refused._tag === 'PluginOperationFailed') assert.include(refused.message, 'changed while they were being copied')
            } finally {
              Object.assign(Store, { copyTree: copying })
            }
            assert.isTrue((yield* overridesOf(dirs.home))._tag === 'None', 'the record names no copy')
            assert.isTrue(yield* fs.exists(kept), 'the folder an apply keeps was made')
            assert.deepStrictEqual(yield* fs.readDirectory(path.join(kept, 'content')), [], 'and holds no half-written copy')
            assert.strictEqual(
              yield* fs.readFileString(path.join(draft.directory, 'src', 'copy.ts')),
              'export default null\n',
              'the draft is exactly as the person left it',
            )
          }),
        })
        // The start after it: the built-in this release ships runs, because nothing was recorded.
        yield* session({
          home: dirs.home,
          profile: { project: dirs.project },
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            assert.strictEqual((yield* Effect.exit(kernel.invokeEncoded('inspect.read', {})))._tag, 'Failure', 'the shipped built-in serves')
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    draftTests,
  )

  it.live(
    "a built-in's draft that fails its own tests is refused, and the files that run stay",
    () =>
      Effect.gen(function* () {
        const dirs = yield* fixtures
        yield* session({
          home: dirs.home,
          profile: { project: dirs.project },
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            const request = yield* personThread('make the inspect panel narrower')
            const draft = yield* kernel.invoke(pluginsEditStart, { plugin: 'inspect', directory: dirs.draft })
            // The copy answers `narrower`, and the test it ships still expects the answer it had before.
            yield* writeBuiltinCopy({ directory: draft.directory, id: 'inspect', answer: 'narrower' })
            const path = yield* Path.Path
            const fs = yield* FileSystem.FileSystem
            yield* fs.writeFileString(path.join(draft.directory, 'test', 'copy.test.ts'), copyTest('inspect', 'a stale answer'))
            const refused = yield* Effect.flip(
              kernel.invoke(pluginsEditApply, { plugin: 'inspect', directory: dirs.draft, request, summary: 'made the inspect panel narrower' }),
            )
            assert.strictEqual(refused._tag, 'PluginOperationFailed')
            if (refused._tag !== 'PluginOperationFailed') return
            assert.include(refused.message, 'fails its own tests')
            assert.include(String(refused.hint), 'answers what the copy says', 'the refusal names the test that failed')
            assert.isTrue((yield* overridesOf(dirs.home))._tag === 'None', 'nothing was recorded, so nothing new runs')
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    draftTests,
  )
})

describe('copying the package folder a draft of a built-in starts from', () => {
  it.live('copies its sources, manifest and guide, and never a dependency, a build or a link', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const path = yield* Path.Path
      const fs = yield* FileSystem.FileSystem
      const from = path.join(dirs.root, 'package')
      const to = path.join(dirs.root, 'draft')
      yield* fs.makeDirectory(path.join(from, 'src'), { recursive: true })
      yield* fs.makeDirectory(path.join(from, 'node_modules', 'dependency'), { recursive: true })
      for (const built of ['dist', 'build', 'out']) yield* fs.makeDirectory(path.join(from, built), { recursive: true })
      yield* fs.writeFileString(path.join(from, 'src', 'plugin.ts'), 'export default 1\n')
      yield* fs.writeFileString(path.join(from, 'package.json'), '{ "name": "built-in", "version": "0.0.0" }\n')
      yield* fs.writeFileString(path.join(from, 'README.md'), 'How to change this plugin.\n')
      yield* fs.writeFileString(path.join(from, 'node_modules', 'dependency', 'index.js'), 'installed\n')
      for (const built of ['dist', 'build', 'out']) yield* fs.writeFileString(path.join(from, built, 'bundle.js'), 'built\n')
      yield* fs.symlink(path.join(from, 'src', 'plugin.ts'), path.join(from, 'linked.ts'))
      yield* Store.copyTree({ from, to, skip: draftSourceSkip })
      assert.deepStrictEqual((yield* fs.readDirectory(to)).sort(), ['README.md', 'package.json', 'src'], 'only source comes with it')
      assert.strictEqual(yield* fs.readFileString(path.join(to, 'src', 'plugin.ts')), 'export default 1\n')
      // The base a built-in's draft records is the hash of the files it holds, so it is the same before and after a copy.
      assert.strictEqual(yield* Store.contentHash(from, draftSourceSkip), yield* Store.contentHash(to))
    }).pipe(Effect.provide(NodeServices.layer), Effect.provide(Digest.layerWebCrypto)),
  )
})
