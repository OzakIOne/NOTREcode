import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { EventBus, EventBuses, type EventBusShape } from '@notrecode/events-bus'
import { CurrentInvocation, type Invocation, withInvocation } from '@notrecode/kernel/invocation'
import { makeKernel } from '@notrecode/kernel/kernel'
import { Kernel, type KernelShape } from '@notrecode/kernel/kernel-service'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin, type Plugin } from '@notrecode/kernel/plugin'
import { SqlitePlatform, temporaryDatabase, withDatabaseFile } from '@notrecode/storage-test/database'
import { agent, human } from '@notrecode/kernel-test/invocation'
import {
  type PanelPlace,
  SharedPanelFailure,
  SharedPanelRefused,
  sharedPanelsLook,
  sharedPanelsSet,
  sharedPanelsShow,
  sharedPanelsWatch,
} from '@notrecode/runtime-contracts/shared-panel-feed'
import { adminExposure, defaultExposure, exposureOf, guestExposure, uiExposure } from '@notrecode/runtime-contracts/exposure-groups'
import {
  SharedPanels,
  SharedText,
  sharedPanelsKinds,
  sharedPanelsSeed,
  sharedPanelsSeen,
  sharedPanelsSeenChanged,
  sharePanel,
} from '@notrecode/runtime-contracts/shared-panels'
import { threadsPlugin } from '@notrecode/threads'
import { threadsCreate } from '@notrecode/threads/contracts'
import { Deferred, Effect, Exit, Fiber, Layer, Queue, Ref, Result, Schema, Stream } from 'effect'
import { Base64 } from 'effect/encoding'
import * as Y from 'yjs'
import { SqlClient } from 'effect/sql'
import { TestClock } from 'effect/testing'
import {
  sharedPanelsCompact,
  sharedPanelsChange,
  sharedPanelsHistory,
  sharedPanelsRestore,
  sharedPanelsRevertRun,
  sharedPanelsGet,
  sharedPanelsUndo,
} from '../src/contracts.ts'
import { entries } from '../src/exposures.ts'
import { sharedPanelsPlugin } from '../src/index.ts'
import { makeSharedPanelStore } from '../src/store.ts'

const database = temporaryDatabase('shared-panels.db')
const alice = human('alice')

type Options = Parameters<typeof sharePanel>[0]
type Services = SqlClient.SqlClient | EventBus

/** A plugin that shares one kind of panel, `board` unless the test says otherwise. */
const owner = (options: Partial<Options> = {}, id = 'boards') =>
  definePlugin({ id, version: '1', operations: [], setup: Effect.succeed(sharePanel({ kind: 'board', plugin: id, ...options })) })

const start = (plugins: ReadonlyArray<Plugin<Services>> = [owner()], bus?: EventBusShape) =>
  Effect.gen(function* () {
    const shared = bus ?? (yield* EventBuses.inProcess())
    return yield* makeKernel([sharedPanelsPlugin(), ...plugins]).pipe(Effect.provideService(EventBus, shared))
  })

/** The same on a connection of its own to one file. */
const startAt = (filename: string, bus?: EventBusShape, plugins: ReadonlyArray<Plugin<Services>> = [owner()]) =>
  Effect.gen(function* () {
    const context = yield* Layer.build(SqlitePlatform.node({ filename }))
    return yield* start(plugins, bus).pipe(Effect.provideContext(context))
  })

const panel = { thread: 't1', kind: 'board', id: 'one' }

type Change = (typeof sharedPanelsSet.input.Type)['changes'][number]
interface Write {
  readonly client: string
  readonly count: number
  readonly changes: ReadonlyArray<Change>
  readonly together?: boolean
  readonly at?: Partial<typeof panel>
  readonly as?: Invocation
}

const set = (kernel: KernelShape, write: Write) =>
  kernel
    .invoke(sharedPanelsSet, {
      ...panel,
      ...write.at,
      changes: write.changes,
      ...(write.together === undefined ? {} : { together: write.together }),
      write: { client: write.client, count: write.count },
    })
    .pipe(withInvocation(write.as ?? alice))

const refusal = (kernel: KernelShape, write: Write) =>
  Effect.gen(function* () {
    const error = yield* Effect.flip(set(kernel, write))

    assert.instanceOf(error, SharedPanelRefused)
    assert.isAbove(error.hint.length, 0)
    return error
  })

/** A call from outside this process, which is where the form of an input is checked. */
// oxlint-disable-next-line antislop/no-unknown-parameters -- inputs of a wrong form, on purpose
const refusedAtBoundary = (kernel: KernelShape, operation: string, input: unknown) =>
  Effect.gen(function* () {
    const error = yield* Effect.flip(kernel.invokeEncoded(operation, input).pipe(withInvocation(alice)))
    assert.strictEqual(error._tag, 'InvalidInput')
  })

const get = (kernel: KernelShape, input: typeof sharedPanelsGet.input.Type = { thread: 't1' }) =>
  kernel.invoke(sharedPanelsGet, input).pipe(withInvocation(alice))

const valuesOf = (kernel: KernelShape) => Effect.map(get(kernel), answer => answer.panels[0]?.values)

const watch = (kernel: KernelShape, at: Partial<typeof panel> & Pick<typeof sharedPanelsWatch.input.Type, 'since'> = {}, as: Invocation = alice) =>
  Effect.gen(function* () {
    const elements = yield* Queue.unbounded<typeof sharedPanelsWatch.output.Type, unknown>()
    yield* kernel.stream(sharedPanelsWatch, { ...panel, ...at }).pipe(
      Stream.provideService(CurrentInvocation, as),
      Stream.runForEach(element => Queue.offer(elements, element)),
      Effect.catch(error => Queue.fail(elements, error)),
      Effect.forkScoped,
    )

    return { first: yield* Queue.take(elements), next: Queue.take(elements) }
  })

const empty = { _tag: 'Values', panel: 'one', closed: null, all: true, entries: [], you: null, upTo: 0, personal: null } as const

describe('what is kept', () => {
  it.effect('a mixed write contributes no undo or redo revisions and neither key can be reversed alone', () =>
    Effect.gen(function* () {
      const kernel = yield* start([owner({ value: key => (key === 'body' ? SharedText : Schema.Number) })])
      const doc = new Y.Doc()
      doc.getText('text').insert(0, 'keep')
      const update = Base64.encode(Y.encodeStateAsUpdate(doc))
      doc.destroy()
      const saved = yield* kernel
        .invoke(sharedPanelsSet, {
          ...panel,
          history: true,
          write: { client: 'red', count: 1 },
          changes: [
            { key: 'count', value: 1 },
            { key: 'body', update },
          ],
        })
        .pipe(withInvocation(alice))
      assert.deepEqual(saved.revisions, [])
      const before = yield* get(kernel)
      for (const revision of [1, 2]) {
        const error = yield* kernel.invoke(sharedPanelsUndo, { ...panel, panel: 'one', revision }).pipe(withInvocation(alice), Effect.flip)
        assert.include(error.hint, 'Yjs UndoManager')
      }
      assert.deepEqual(yield* get(kernel), before)
    }).pipe(Effect.scoped, Effect.provide(database)),
  )

  it.effect('refuses SharedText undo and restore without appending a revision', () =>
    Effect.gen(function* () {
      const kernel = yield* start([owner({ value: SharedText })])
      const doc = new Y.Doc()
      doc.getText('text').insert(0, 'keep')
      const update = Base64.encode(Y.encodeStateAsUpdate(doc))
      doc.destroy()
      yield* set(kernel, { client: 'red', count: 1, changes: [{ key: 'body', update }] })
      const before = yield* get(kernel)
      const error = yield* kernel.invoke(sharedPanelsUndo, { ...panel, panel: 'one', revision: 1 }).pipe(withInvocation(alice), Effect.flip)
      assert.instanceOf(error, SharedPanelRefused)
      assert.include(error.hint, 'Yjs UndoManager')
      const restoreError = yield* kernel.invoke(sharedPanelsRestore, { ...panel, panel: 'one', seq: 0 }).pipe(withInvocation(alice), Effect.flip)
      assert.instanceOf(restoreError, SharedPanelRefused)
      assert.include(restoreError.hint, 'Yjs UndoManager')
      assert.deepEqual(yield* get(kernel), before)
    }).pipe(Effect.scoped, Effect.provide(database)),
  )

  it.effect('concurrent inserts converge on both replicas and survive reopening the panel', () =>
    withDatabaseFile('shared-panels.db', filename =>
      Effect.gen(function* () {
        const open = () => startAt(filename, undefined, [owner({ value: SharedText })])
        const kernel = yield* open()
        const replicas = yield* Effect.forEach(['red', 'blue'], client =>
          Effect.gen(function* () {
            const feed = yield* watch(kernel)
            const doc = new Y.Doc()
            doc.getText('text').insert(0, client)
            const update = Base64.encode(Y.encodeStateAsUpdate(doc))

            return { doc, feed, write: set(kernel, { client, count: 1, changes: [{ key: 'body', update }] }) }
          }),
        )
        yield* Effect.all(
          replicas.map(replica => replica.write),
          { concurrency: 'unbounded' },
        )
        const fresh = yield* valuesOf(yield* open())
        assert.include(['redblue', 'bluered'], fresh?.body)
        for (const { doc, feed } of replicas) {
          let seen = yield* feed.next
          while (seen.upTo < 2) seen = yield* feed.next
          const state = seen.entries[0]?.state
          if (!state) throw new Error('missing text snapshot')
          Y.applyUpdate(doc, Result.getOrThrow(Base64.decode(state)))
          assert.strictEqual(doc.getText('text').toString(), fresh?.body)
          doc.destroy()
        }
      }),
    ),
  )

  it.effect('a value set through one connection reaches a second and is there after a new kernel opens the file', () =>
    withDatabaseFile('shared-panels.db', filename =>
      Effect.gen(function* () {
        const bus = yield* EventBuses.inProcess()
        const one = yield* startAt(filename, bus)
        const two = yield* startAt(filename, bus)
        const watcher = yield* watch(two)
        assert.deepStrictEqual(watcher.first, empty)

        const answer = yield* set(one, { client: 'laptop', count: 1, changes: [{ key: 'done/passport', value: true }] })
        const entry = { key: 'done/passport', value: true, revision: 1 }
        assert.deepStrictEqual(answer, { panel: 'one', changes: [{ saved: true, entry }] })
        assert.deepStrictEqual(yield* watcher.next, { ...empty, all: false, entries: [entry], upTo: 1 })

        const listed = yield* get(yield* startAt(filename))
        assert.deepStrictEqual(
          listed.panels.map(each => [each.kind, each.panel, each.owner, each.values]),
          [['board', 'one', 'on', { 'done/passport': true }]],
        )
        assert.isNumber(listed.panels[0]?.updatedAt)
      }),
    ),
  )

  it.effect('two clients change different keys at once and both stay; of one key the later stays, on both', () =>
    Effect.gen(function* () {
      const kernel = yield* start()
      const one = yield* watch(kernel)
      const two = yield* watch(kernel)
      yield* Effect.all(
        [
          set(kernel, { client: 'laptop', count: 1, changes: [{ key: 'left', value: 1 }] }),
          set(kernel, { client: 'phone', count: 1, changes: [{ key: 'right', value: 2 }] }),
        ],
        { concurrency: 'unbounded' },
      )
      assert.deepStrictEqual(yield* valuesOf(kernel), { left: 1, right: 2 })

      const answers = yield* Effect.all(
        [
          set(kernel, { client: 'laptop', count: 2, changes: [{ key: 'same', value: 'from laptop' }] }),
          set(kernel, { client: 'phone', count: 2, changes: [{ key: 'same', value: 'from phone' }] }),
        ],
        { concurrency: 'unbounded' },
      )
      const later = answers.flatMap(answer => answer.changes.map(change => change.entry)).find(entry => entry.revision === 4)
      if (later?.value === undefined) throw new Error('expected one of the two writes to get revision 4')
      for (const watcher of [one, two]) {
        let seen = yield* watcher.next
        while (!seen.entries.some(entry => entry.revision === 4)) seen = yield* watcher.next
        assert.deepStrictEqual(seen.entries.at(-1), later)
      }
      assert.deepStrictEqual(yield* valuesOf(kernel), { left: 1, right: 2, same: later.value })
    }).pipe(Effect.scoped, Effect.provide(database)),
  )

  it.effect('the value that is there already raises no revision and tells nobody', () =>
    Effect.gen(function* () {
      const kernel = yield* start()
      yield* set(kernel, { client: 'laptop', count: 1, changes: [{ key: 'prefs', value: { a: 1, b: 2 } }] })
      const watcher = yield* watch(kernel)
      const same = yield* set(kernel, { client: 'phone', count: 1, changes: [{ key: 'prefs', value: { b: 2, a: 1 } }] })
      assert.isTrue(same.changes[0]?.saved)
      assert.strictEqual(same.changes[0]?.entry.revision, 1)
      yield* set(kernel, { client: 'phone', count: 2, changes: [{ key: 'other', value: null }] })
      assert.deepStrictEqual((yield* watcher.next).entries, [{ key: 'other', value: null, revision: 2 }])
      assert.deepStrictEqual(yield* valuesOf(kernel), { prefs: { a: 1, b: 2 }, other: null })
    }).pipe(Effect.scoped, Effect.provide(database)),
  )

  it.live('two stores on one file write 50 times each at once: 100 changes, 100 revisions, no failure', () =>
    withDatabaseFile('shared-panels.db', filename =>
      Effect.gen(function* () {
        const one = yield* startAt(filename)
        const two = yield* startAt(filename)
        const fifty = (kernel: KernelShape, name: string) =>
          Effect.forEach(
            Array.from({ length: 50 }, (_, index) => `${name}-${index}`),
            each => set(kernel, { client: each, count: 1, changes: [{ key: each, value: each }] }),
            { concurrency: 'unbounded' },
          )
        const answers = (yield* Effect.all([fifty(one, 'one'), fifty(two, 'two')], { concurrency: 'unbounded' })).flat()
        const revisions = answers.flatMap(answer => answer.changes.map(change => change.entry.revision))
        assert.strictEqual(new Set(revisions).size, 100)
        assert.strictEqual(Math.max(...revisions), 100)
        assert.lengthOf(Object.keys((yield* valuesOf(one)) ?? {}), 100)
      }),
    ),
  )
})

describe('a call sent again', () => {
  it.effect('does not undo what somebody else set since, and is answered as saved with the newer value', () =>
    Effect.gen(function* () {
      const kernel = yield* start()
      const lost: Write = { client: 'laptop', count: 1, changes: [{ key: 'done', value: true }] }
      yield* set(kernel, lost)
      yield* set(kernel, { client: 'phone', count: 1, changes: [{ key: 'done', value: false }] })
      const again = yield* set(kernel, lost)
      assert.deepStrictEqual(again.changes, [{ saved: true, entry: { key: 'done', value: false, revision: 2 } }])
      assert.deepStrictEqual(yield* valuesOf(kernel), { done: false })
    }).pipe(Effect.scoped, Effect.provide(database)),
  )

  it.effect('does not undo it either when the first call had set the value that was there', () =>
    Effect.gen(function* () {
      const kernel = yield* start()
      const lost: Write = { client: 'laptop', count: 1, changes: [{ key: 'done', value: true }] }
      yield* set(kernel, { client: 'tablet', count: 1, changes: [{ key: 'done', value: true }] })
      yield* set(kernel, lost)
      yield* set(kernel, { client: 'phone', count: 1, changes: [{ key: 'done', value: false }] })
      const again = yield* set(kernel, lost)
      assert.deepStrictEqual(again.changes, [{ saved: true, entry: { key: 'done', value: false, revision: 2 } }])
      assert.deepStrictEqual(yield* valuesOf(kernel), { done: false })
    }).pipe(Effect.scoped, Effect.provide(database)),
  )

  it.effect('says again which change gave way, and another person with the same client name is not a repeat', () =>
    Effect.gen(function* () {
      const kernel = yield* start()
      yield* set(kernel, { client: 'phone', count: 1, changes: [{ key: 'a', value: 1 }] })
      const held: Write = {
        client: 'laptop',
        count: 1,
        changes: [
          { key: 'a', value: 2, held: 0 },
          { key: 'b', value: 2, held: 0 },
        ],
      }
      const first = yield* set(kernel, held)
      assert.deepStrictEqual(yield* set(kernel, held), first)
      const bob = yield* set(kernel, { client: 'laptop', count: 1, changes: [{ key: 'b', value: 3 }], as: human('bob') })
      assert.strictEqual(bob.changes[0]?.entry.value, 3)
    }).pipe(Effect.scoped, Effect.provide(database)),
  )
})

describe('a call that comes too late', () => {
  it.effect('is refused after a later call of its client was stored, and nothing of it is kept or counted', () =>
    Effect.gen(function* () {
      const kernel = yield* start()
      const second: Write = { client: 'laptop', count: 2, changes: [{ key: 'b', value: 2 }] }
      const stored = yield* set(kernel, second)
      const late = yield* refusal(kernel, { client: 'laptop', count: 1, changes: [{ key: 'a', value: 1 }] })
      assert.strictEqual(late.reason, 'late')
      assert.deepStrictEqual(yield* valuesOf(kernel), { b: 2 })
      // The late call left the record of the second one alone: that one is still a repeat.
      assert.deepStrictEqual(yield* set(kernel, second), stored)
    }).pipe(Effect.scoped, Effect.provide(database)),
  )
})

describe('a change held back while the connection was gone', () => {
  it.effect('gives way to another client’s newer value and to its removal, and the rest of the call is saved', () =>
    Effect.gen(function* () {
      const kernel = yield* start()
      yield* set(kernel, {
        client: 'laptop',
        count: 1,
        changes: [
          { key: 'a', value: 1 },
          { key: 'b', value: 1 },
        ],
      })
      yield* set(kernel, { client: 'phone', count: 1, changes: [{ key: 'a', value: 2 }, { key: 'b' }] })
      const held = yield* set(kernel, {
        client: 'laptop',
        count: 2,
        changes: [
          { key: 'a', value: 3, held: 1 },
          { key: 'b', value: 3, held: 2 },
          { key: 'c', value: 3, held: 0 },
        ],
      })
      assert.deepStrictEqual(held.changes, [
        { saved: false, entry: { key: 'a', value: 2, revision: 3 } },
        { saved: false, entry: { key: 'b', revision: 4 } },
        { saved: true, entry: { key: 'c', value: 3, revision: 5 } },
      ])
      assert.deepStrictEqual(yield* valuesOf(kernel), { a: 2, c: 3 })
    }).pipe(Effect.scoped, Effect.provide(database)),
  )

  it.effect('does not give way to its own client', () =>
    Effect.gen(function* () {
      const kernel = yield* start()
      yield* set(kernel, { client: 'laptop', count: 1, changes: [{ key: 'done', value: true }] })
      const own = yield* set(kernel, { client: 'laptop', count: 2, changes: [{ key: 'done', value: false, held: 0 }] })
      assert.deepStrictEqual(own.changes, [{ saved: true, entry: { key: 'done', value: false, revision: 2 } }])
    }).pipe(Effect.scoped, Effect.provide(database)),
  )
})

describe('what a call may hold', () => {
  it.effect('three changes arrive together in one element', () =>
    Effect.gen(function* () {
      const kernel = yield* start()
      const watcher = yield* watch(kernel)
      yield* set(kernel, { client: 'laptop', count: 1, changes: ['a', 'b', 'c'].map(key => ({ key, value: 1 })) })
      assert.deepStrictEqual((yield* watcher.next).entries, [
        { key: 'a', value: 1, revision: 1 },
        { key: 'b', value: 1, revision: 2 },
        { key: 'c', value: 1, revision: 3 },
      ])
    }).pipe(Effect.scoped, Effect.provide(database)),
  )

  it.effect('one value the kind does not take stores nothing, and the refusal names the key and not the value', () =>
    Effect.gen(function* () {
      const kernel = yield* start([owner({ value: Schema.Int })])
      const refused = yield* refusal(kernel, {
        client: 'laptop',
        count: 1,
        changes: [
          { key: 'good', value: 1 },
          { key: 'wrong', value: 'MARKER' },
        ],
      })
      assert.strictEqual(refused.reason, 'bad-value')
      assert.include(refused.message, 'wrong')
      assert.notInclude(`${refused.message} ${refused.hint}`, 'MARKER')
      assert.deepStrictEqual((yield* get(kernel)).panels, [])
      // The refused call was not counted: its number is free for the corrected one.
      const corrected = yield* set(kernel, { client: 'laptop', count: 1, changes: [{ key: 'wrong', value: 2 }] })
      assert.deepStrictEqual(corrected.changes[0]?.entry, { key: 'wrong', value: 2, revision: 1 })
    }).pipe(Effect.scoped, Effect.provide(database)),
  )

  it.effect('one change over a limit stores nothing, and a removed key does not count', () =>
    Effect.gen(function* () {
      const kernel = yield* start([owner({ limits: { keys: 2, valueBytes: 20, totalBytes: 30 } })])
      const long = yield* refusal(kernel, {
        client: 'laptop',
        count: 1,
        changes: [
          { key: 'a', value: 1 },
          { key: 'long', value: 'MARKER'.repeat(4) },
        ],
      })
      assert.strictEqual(long.reason, 'too-large')
      assert.include(long.message, 'long')
      assert.notInclude(`${long.message} ${long.hint}`, 'MARKER')

      const heavy = ['a', 'b'].map(key => ({ key, value: 'x'.repeat(16) }))
      assert.strictEqual((yield* refusal(kernel, { client: 'laptop', count: 1, changes: heavy })).reason, 'too-large')
      const three = ['a', 'b', 'c'].map(key => ({ key, value: 1 }))
      assert.strictEqual((yield* refusal(kernel, { client: 'laptop', count: 1, changes: three })).reason, 'too-many')
      assert.deepStrictEqual((yield* get(kernel)).panels, [])

      yield* set(kernel, { client: 'laptop', count: 1, changes: three.slice(0, 2) })
      assert.strictEqual((yield* refusal(kernel, { client: 'laptop', count: 2, changes: three.slice(2) })).reason, 'too-many')
      yield* set(kernel, { client: 'laptop', count: 2, changes: [{ key: 'a' }, { key: 'c', value: 1 }] })
      assert.deepStrictEqual(yield* valuesOf(kernel), { b: 1, c: 1 })
    }).pipe(Effect.scoped, Effect.provide(database)),
  )

  it.effect('a kind that names no limit takes 16,000 bytes a value, and the ceiling of the installation wins over a kind', () =>
    Effect.gen(function* () {
      const kernel = yield* start()
      const fits = 'x'.repeat(15_998)
      yield* set(kernel, { client: 'laptop', count: 1, changes: [{ key: 'a', value: fits }] })
      const over = yield* refusal(kernel, { client: 'laptop', count: 2, changes: [{ key: 'a', value: `${fits}x` }] })
      assert.strictEqual(over.reason, 'too-large')

      const bus = yield* EventBuses.inProcess()
      const low = yield* makeKernel([sharedPanelsPlugin({ ceiling: { keys: 1 } }), owner({ limits: { keys: 9 } })]).pipe(Effect.provideService(EventBus, bus))
      const two = ['a', 'b'].map(key => ({ key, value: 1 }))
      assert.strictEqual((yield* refusal(low, { client: 'laptop', count: 1, changes: two, at: { thread: 't2' } })).reason, 'too-many')
    }).pipe(Effect.scoped, Effect.provide(database)),
  )

  it.effect('one key twice, or no change, is not a call', () =>
    Effect.gen(function* () {
      const kernel = yield* start()
      const at = { thread: 't1', kind: 'board', id: 'one', write: { client: 'laptop', count: 1 } }
      yield* refusedAtBoundary(kernel, 'sharedPanels.set', { ...at, changes: [{ key: 'a', value: 1 }, { key: 'a' }] })
      yield* refusedAtBoundary(kernel, 'sharedPanels.set', { ...at, changes: [] })
      assert.deepStrictEqual((yield* get(kernel)).panels, [])
    }).pipe(Effect.scoped, Effect.provide(database)),
  )
})

describe('a watch that resumes from the revision the client holds', () => {
  /** Three changes of the panel `one`, on the revisions 1, 2 and 3. */
  const three = (kernel: KernelShape) =>
    Effect.gen(function* () {
      yield* set(kernel, { client: 'laptop', count: 1, changes: [{ key: 'a', value: 1 }] })
      yield* set(kernel, { client: 'laptop', count: 2, changes: [{ key: 'b', value: 1 }] })
      yield* set(kernel, { client: 'laptop', count: 3, changes: [{ key: 'c', value: 1 }] })
    })

  it.effect('carries only the entries after the revision the client holds, and upTo is the newest', () =>
    Effect.gen(function* () {
      const kernel = yield* start()
      yield* three(kernel)
      const watcher = yield* watch(kernel, { since: { panel: 'one', revision: 1 } })
      assert.deepStrictEqual(watcher.first, {
        _tag: 'Values',
        panel: 'one',
        closed: null,
        all: false,
        entries: [
          { key: 'b', value: 1, revision: 2 },
          { key: 'c', value: 1, revision: 3 },
        ],
        you: null,
        personal: null,
        upTo: 3,
      })
    }).pipe(Effect.scoped, Effect.provide(database)),
  )

  it.effect('a revision held of another panel starts the feed from every entry', () =>
    Effect.gen(function* () {
      const kernel = yield* start()
      yield* three(kernel)
      const watcher = yield* watch(kernel, { since: { panel: 'two', revision: 1 } })
      assert.strictEqual(watcher.first.all, true)
      assert.strictEqual(watcher.first.entries.length, 3)
      assert.strictEqual(watcher.first.upTo, 3)
    }).pipe(Effect.scoped, Effect.provide(database)),
  )

  it.effect('a revision held further back than the removed keys the kind remembers starts from every entry', () =>
    Effect.gen(function* () {
      const kernel = yield* start([owner({ limits: { keys: 1 } })])
      yield* set(kernel, { client: 'laptop', count: 1, changes: [{ key: 'a', value: 1 }] })
      yield* set(kernel, { client: 'laptop', count: 2, changes: [{ key: 'a' }] })
      yield* set(kernel, { client: 'laptop', count: 3, changes: [{ key: 'b', value: 1 }] })
      yield* set(kernel, { client: 'laptop', count: 4, changes: [{ key: 'b' }] })
      const watcher = yield* watch(kernel, { since: { panel: 'one', revision: 1 } })
      assert.deepStrictEqual(watcher.first, { ...empty, all: true, entries: [{ key: 'b', revision: 4 }], upTo: 4 })
    }).pipe(Effect.scoped, Effect.provide(database)),
  )

  it.effect('a revision held ahead of the panel, as after its file was replaced, starts from every entry', () =>
    Effect.gen(function* () {
      const kernel = yield* start()
      yield* three(kernel)
      const watcher = yield* watch(kernel, { since: { panel: 'one', revision: 9 } })
      assert.strictEqual(watcher.first.all, true)
      assert.strictEqual(watcher.first.entries.length, 3)
      assert.strictEqual(watcher.first.upTo, 3)
    }).pipe(Effect.scoped, Effect.provide(database)),
  )

  it.effect('with nothing changed since the revision held, the first element is empty and upTo is that revision', () =>
    Effect.gen(function* () {
      const kernel = yield* start()
      yield* three(kernel)
      const watcher = yield* watch(kernel, { since: { panel: 'one', revision: 3 } })
      assert.deepStrictEqual(watcher.first, { ...empty, all: false, upTo: 3 })
    }).pipe(Effect.scoped, Effect.provide(database)),
  )
})

describe('removing a key', () => {
  it.effect('takes it out of get, tells watchers, and it can be set again', () =>
    Effect.gen(function* () {
      const kernel = yield* start()
      yield* set(kernel, { client: 'laptop', count: 1, changes: [{ key: 'done', value: true }] })
      const watcher = yield* watch(kernel)
      const removed = yield* set(kernel, { client: 'laptop', count: 2, changes: [{ key: 'done' }] })
      const entry = { key: 'done', revision: 2 }
      assert.deepStrictEqual(removed.changes, [{ saved: true, entry }])
      assert.deepStrictEqual((yield* watcher.next).entries, [entry])
      assert.deepStrictEqual((yield* get(kernel)).panels, [], 'a panel with no value left is not listed')

      yield* set(kernel, { client: 'laptop', count: 3, changes: [{ key: 'done', value: false }] })
      assert.deepStrictEqual((yield* watcher.next).entries, [{ key: 'done', value: false, revision: 3 }])
      assert.deepStrictEqual(yield* valuesOf(kernel), { done: false })
    }).pipe(Effect.scoped, Effect.provide(database)),
  )

  it.effect('forgets the oldest removed keys past the limit on keys', () =>
    Effect.gen(function* () {
      const kernel = yield* start([owner({ limits: { keys: 1 } })])
      yield* set(kernel, { client: 'laptop', count: 1, changes: [{ key: 'a', value: 1 }] })
      yield* set(kernel, { client: 'laptop', count: 2, changes: [{ key: 'a' }, { key: 'b', value: 1 }] })
      yield* set(kernel, { client: 'laptop', count: 3, changes: [{ key: 'b' }] })
      assert.deepStrictEqual((yield* watch(kernel)).first.entries, [{ key: 'b', revision: 4 }])
    }).pipe(Effect.scoped, Effect.provide(database)),
  )

  it.effect('reaches a watch that was busy while more keys were removed than are remembered', () =>
    Effect.gen(function* () {
      const asked = yield* Deferred.make<void>()
      const answer = yield* Deferred.make<void>()
      // Only the first question after the refresh waits: it is the one of the watch.
      let hold = false
      const resolve: Options['resolve'] = input =>
        Effect.gen(function* () {
          if (hold) {
            hold = false
            yield* Deferred.succeed(asked, undefined)
            yield* Deferred.await(answer)
          }

          return { panel: input.id }
        })
      const kernel = yield* start([owner({ limits: { keys: 1 }, resolve })])
      yield* set(kernel, { client: 'laptop', count: 1, changes: [{ key: 'a', value: 1 }] })
      const watcher = yield* watch(kernel)
      assert.deepStrictEqual(watcher.first.entries, [{ key: 'a', value: 1, revision: 1 }])

      hold = true
      yield* SharedPanels.refresh({ thread: 't1', kind: 'board' }).pipe(Effect.provideService(Kernel, kernel), withInvocation(alice))
      yield* Deferred.await(asked)
      yield* set(kernel, { client: 'laptop', count: 2, changes: [{ key: 'a' }] })
      yield* set(kernel, { client: 'laptop', count: 3, changes: [{ key: 'b', value: 1 }] })
      yield* set(kernel, { client: 'laptop', count: 4, changes: [{ key: 'b' }] })
      yield* Deferred.succeed(answer, undefined)
      // The row that said `a` was removed is gone, so only a full list tells the watcher.
      assert.deepStrictEqual(yield* watcher.next, { ...empty, entries: [{ key: 'b', revision: 4 }], upTo: 4 })
    }).pipe(Effect.scoped, Effect.provide(database)),
  )
})

describe('a change made from a revision', () => {
  /** A board whose shapes keep what was stored first: each value is a shape with the id of its key. */
  const Shape = (id: string) => Schema.Struct({ id: Schema.Literal(id), color: Schema.optionalKey(Schema.String), x: Schema.optionalKey(Schema.Number) })
  const shapes = owner({
    startsFrom: 'shape:',
    value: key => (key.startsWith('shape:') ? Shape(key.slice('shape:'.length)) : key.startsWith('view:') ? Schema.Json : undefined),
  })
  const box = (fields: { readonly color?: string; readonly x?: number }) => ({ id: 'box', ...fields })

  it.effect('is taken while its revision is the stored one; made on a replaced one it gives way, whoever replaced it', () =>
    Effect.gen(function* () {
      const kernel = yield* start([shapes])
      const created = yield* set(kernel, { client: 'laptop', count: 1, changes: [{ key: 'shape:box', value: box({}), from: 0 }] })
      assert.deepStrictEqual(created.changes, [{ saved: true, entry: { key: 'shape:box', value: box({}), revision: 1 } }])

      // Both made their change on revision 1: the one stored first stays, the other is told with what stays.
      const red = yield* set(kernel, { client: 'laptop', count: 2, changes: [{ key: 'shape:box', value: box({ color: 'red' }), from: 1 }] })
      const moved = yield* set(kernel, { client: 'phone', count: 1, changes: [{ key: 'shape:box', value: box({ x: 40 }), from: 1 }] })
      assert.isTrue(red.changes[0]?.saved)
      assert.deepStrictEqual(moved.changes, [{ saved: false, entry: { key: 'shape:box', value: box({ color: 'red' }), revision: 2 } }])

      // Its own earlier change counts as replaced too, and a new shape whose id is in use gives way.
      const own = yield* set(kernel, { client: 'laptop', count: 3, changes: [{ key: 'shape:box', value: box({ color: 'blue' }), from: 1 }] })
      const again = yield* set(kernel, { client: 'phone', count: 2, changes: [{ key: 'shape:box', value: box({ x: 1 }), from: 0 }] })
      assert.isFalse(own.changes[0]?.saved)
      assert.isFalse(again.changes[0]?.saved)
      assert.deepStrictEqual(yield* valuesOf(kernel), { 'shape:box': box({ color: 'red' }) })

      // From the revision it brought back, the change is taken.
      const retried = yield* set(kernel, { client: 'phone', count: 3, changes: [{ key: 'shape:box', value: box({ color: 'red', x: 40 }), from: 2 }] })
      assert.isTrue(retried.changes[0]?.saved)
    }).pipe(Effect.scoped, Effect.provide(database)),
  )

  it.effect('a change held back while the connection was gone follows the same rule, and the other keys keep theirs', () =>
    Effect.gen(function* () {
      const kernel = yield* start([shapes])
      yield* set(kernel, {
        client: 'laptop',
        count: 1,
        changes: [
          { key: 'shape:box', value: box({}), from: 0 },
          { key: 'view:grid', value: 20 },
        ],
      })
      yield* set(kernel, {
        client: 'laptop',
        count: 2,
        changes: [
          { key: 'shape:box', value: box({ x: 5 }), from: 1 },
          { key: 'view:grid', value: 10 },
        ],
      })
      const away = yield* set(kernel, {
        client: 'phone',
        count: 1,
        changes: [
          // `held` would let it win over the laptop's change, which it did not see: `from` decides for a shape.
          { key: 'shape:box', value: box({ color: 'green' }), from: 1, held: 3 },
          { key: 'view:grid', value: 40 },
        ],
      })
      assert.deepStrictEqual(
        away.changes.map(change => change.saved),
        [false, true],
      )
      assert.deepStrictEqual(yield* valuesOf(kernel), { 'shape:box': box({ x: 5 }), 'view:grid': 40 })
    }).pipe(Effect.scoped, Effect.provide(database)),
  )

  it.effect('changes that belong together are saved all or none, and a refused group is answered again the same', () =>
    Effect.gen(function* () {
      const kernel = yield* start([shapes])
      const watcher = yield* watch(kernel)
      yield* set(kernel, { client: 'laptop', count: 1, changes: [{ key: 'shape:box', value: box({}), from: 0 }] })
      yield* watcher.next
      yield* set(kernel, { client: 'laptop', count: 2, changes: [{ key: 'shape:box', value: box({ x: 9 }), from: 1 }] })
      yield* watcher.next

      const label = { key: 'shape:label', value: { id: 'label' }, from: 0 }
      const group = { client: 'phone', count: 1, together: true, changes: [{ key: 'shape:box', value: box({ color: 'red' }), from: 1 }, label] }
      const refused = yield* set(kernel, group)
      assert.deepStrictEqual(refused.changes, [
        { saved: false, entry: { key: 'shape:box', value: box({ x: 9 }), revision: 2 } },
        { saved: false, entry: { key: 'shape:label', revision: 0 } },
      ])
      assert.deepStrictEqual(yield* valuesOf(kernel), { 'shape:box': box({ x: 9 }) }, 'the label came neither with nor without its box')
      assert.deepStrictEqual(yield* set(kernel, group), refused, 'sent again after a lost answer')

      // Without `together` the same call keeps what fits.
      const apart = yield* set(kernel, { ...group, count: 2, together: false })
      assert.deepStrictEqual(
        apart.changes.map(change => change.saved),
        [false, true],
      )
      assert.deepStrictEqual(
        (yield* watcher.next).entries,
        [{ key: 'shape:label', value: { id: 'label' }, revision: 3 }],
        'nothing of the refused group was told',
      )
    }).pipe(Effect.scoped, Effect.provide(database)),
  )

  it.effect('a shape without `from` or without a value, or with the id of another key, is refused and nothing is saved', () =>
    Effect.gen(function* () {
      const kernel = yield* start([shapes])
      yield* set(kernel, { client: 'laptop', count: 1, changes: [{ key: 'shape:box', value: box({}), from: 0 }] })
      const tries: ReadonlyArray<ReadonlyArray<Change>> = [
        [{ key: 'shape:box', value: box({ x: 1 }) }],
        [{ key: 'shape:box', from: 1 }],
        [{ key: 'shape:other', value: box({}), from: 0 }],
        [{ key: 'unknown', value: 1 }],
      ]
      for (const [index, changes] of tries.entries()) {
        const error = yield* refusal(kernel, { client: 'laptop', count: 2 + index, changes: [{ key: 'view:grid', value: index }, ...changes] })
        assert.strictEqual(error.reason, 'bad-value')
      }
      assert.deepStrictEqual(yield* valuesOf(kernel), { 'shape:box': box({}) })
      const kinds = yield* kernel.invoke(sharedPanelsKinds, {}).pipe(withInvocation(alice))
      assert.deepStrictEqual(
        kinds.map(each => [each.kind, each.startsFrom]),
        [['board', 'shape:']],
      )
    }).pipe(Effect.scoped, Effect.provide(database)),
  )
})

describe('who owns a kind', () => {
  it('both reads a person is sent to answer a paired client, not only the terminal of the installation', () => {
    assert.deepStrictEqual([sharedPanelsGet.exposure, sharedPanelsKinds.exposure], [['default'], ['default']])
  })

  it.effect('a kind nobody declared is refused with the step; with its owner off, get still lists the values', () =>
    Effect.gen(function* () {
      const kernel = yield* start()
      yield* set(kernel, { client: 'laptop', count: 1, changes: [{ key: 'done', value: true }] })
      yield* kernel.reload([sharedPanelsPlugin()])

      const refused = yield* refusal(kernel, { client: 'laptop', count: 2, changes: [{ key: 'done', value: false }] })
      assert.strictEqual(refused.reason, 'unknown-kind')
      assert.include(refused.hint, 'notre plugins enable')
      const watched = yield* Effect.flip(watch(kernel))
      assert.instanceOf(watched, SharedPanelRefused)
      assert.strictEqual(watched.reason, 'unknown-kind')

      const listed = yield* get(kernel, { thread: 't1', kind: 'board', panel: 'one' })
      assert.deepStrictEqual(
        listed.panels.map(each => [each.owner, each.values]),
        [['off', { done: true }]],
      )
      assert.deepStrictEqual((yield* get(kernel, { thread: 't1', kind: 'other' })).panels, [])
      yield* refusedAtBoundary(kernel, 'sharedPanels.get', { thread: 't1', panel: 'one' })
    }).pipe(Effect.scoped, Effect.provide(database)),
  )

  it.effect('the kernel refuses to load a second owner of one kind', () =>
    Effect.gen(function* () {
      const kernel = yield* start()
      const rejected = yield* Effect.flip(kernel.reload([sharedPanelsPlugin(), owner(), owner({}, 'other-boards')]))
      assert.strictEqual(rejected._tag, 'GenerationRejected')
      if (rejected._tag !== 'GenerationRejected') return
      assert.deepStrictEqual(
        rejected.errors.map(error => [error.kind, error.operationId]),
        [['ImplConflict', 'sharedPanels.check']],
      )
    }).pipe(Effect.scoped, Effect.provide(database)),
  )

  it.effect('people write by default; an agent writes only where the kind says anyone, also when it acts for a person', () =>
    Effect.gen(function* () {
      const kernel = yield* start([owner(), owner({ kind: 'open', writers: 'anyone' }, 'open-boards')])
      const write = { client: 'agent', count: 1, changes: [{ key: 'done', value: true }] }
      const forAlice = agent('coder', { onBehalfOf: alice.participant })
      for (const as of [agent('coder'), forAlice]) {
        assert.strictEqual((yield* refusal(kernel, { ...write, as })).reason, 'people-only')
      }
      const saved = yield* set(kernel, { ...write, at: { kind: 'open' }, as: forAlice })
      assert.isTrue(saved.changes[0]?.saved)
    }).pipe(Effect.scoped, Effect.provide(database)),
  )

  it.effect('a closed panel refuses with the owner’s words, and after a refresh an open watch follows to the other panel', () =>
    Effect.gen(function* () {
      let answer: { readonly panel: string; readonly closed?: string } | undefined
      const kernel = yield* start([owner({ resolve: () => Effect.sync(() => answer) })])
      const refresh = SharedPanels.refresh({ thread: 't1', kind: 'board' }).pipe(Effect.provideService(Kernel, kernel), withInvocation(alice))
      const write = (count: number): Write => ({ client: 'laptop', count, changes: [{ key: 'done', value: count }] })

      const watcher = yield* watch(kernel)
      assert.deepStrictEqual(watcher.first, { ...empty, panel: null })
      assert.strictEqual((yield* refusal(kernel, write(1))).reason, 'unknown-panel')

      answer = { panel: 'first' }
      yield* refresh
      assert.deepStrictEqual(yield* watcher.next, { ...empty, panel: 'first' })
      yield* set(kernel, write(1))
      const entry = { key: 'done', value: 1, revision: 1 }
      assert.deepStrictEqual(yield* watcher.next, { ...empty, panel: 'first', all: false, entries: [entry], upTo: 1 })

      answer = { panel: 'first', closed: 'This board is finished' }
      yield* refresh
      assert.deepStrictEqual(yield* watcher.next, { ...empty, panel: 'first', closed: 'This board is finished', all: false, upTo: 1 })
      const refused = yield* refusal(kernel, write(2))
      assert.strictEqual(refused.reason, 'closed')
      assert.include(refused.message, 'This board is finished')

      answer = { panel: 'second' }
      yield* refresh
      assert.deepStrictEqual(yield* watcher.next, { ...empty, panel: 'second' })
      answer = { panel: 'first' }
      yield* refresh
      assert.deepStrictEqual(yield* watcher.next, { ...empty, panel: 'first', entries: [entry], upTo: 1 })
    }).pipe(Effect.scoped, Effect.provide(database)),
  )
})

describe('which thread', () => {
  it.effect('a thread that does not exist is refused, and one that does is not', () =>
    Effect.gen(function* () {
      const kernel = yield* start([threadsPlugin, owner()])
      const write = { client: 'laptop', count: 1, changes: [{ key: 'done', value: true }] }
      assert.strictEqual((yield* refusal(kernel, write)).reason, 'unknown-panel')
      const thread = yield* kernel.invoke(threadsCreate, { title: 'Trip' }).pipe(withInvocation(alice))
      assert.isTrue((yield* set(kernel, { ...write, at: { thread: thread.id } })).changes[0]?.saved)
    }).pipe(Effect.scoped, Effect.provide(database)),
  )

  it.effect('an owner that never answers ends in a failure after the limit and holds no other thread', () =>
    Effect.gen(function* () {
      const asked = yield* Deferred.make<void>()
      const resolve: Options['resolve'] = input =>
        input.thread === 'slow' ? Effect.andThen(Deferred.succeed(asked, undefined), Effect.never) : Effect.succeed({ panel: input.id })
      const kernel = yield* start([owner({ resolve })])
      const write = { client: 'laptop', count: 1, changes: [{ key: 'done', value: true }] }
      const slow = yield* Effect.forkScoped(Effect.exit(set(kernel, { ...write, at: { thread: 'slow' } })))
      yield* Deferred.await(asked)
      assert.isTrue((yield* set(kernel, write)).changes[0]?.saved)

      yield* TestClock.adjust('5 seconds')
      const ended = yield* Effect.flip(Effect.flatten(Fiber.join(slow)))
      assert.instanceOf(ended, SharedPanelFailure)
      assert.isTrue(Exit.isSuccess(yield* Effect.exit(set(kernel, { ...write, count: 2 }))))
    }).pipe(Effect.scoped, Effect.provide(database)),
  )
})

describe('the first values of a panel', () => {
  const seed = (kernel: KernelShape, values: ReadonlyArray<{ readonly key: string; readonly value: Schema.Json }>, at: Partial<typeof panel> = {}) =>
    kernel.invoke(sharedPanelsSeed, { ...panel, ...at, values }).pipe(withInvocation(alice))

  it.effect('are stored all at once, reach an open view, and a second copy changes nothing', () =>
    Effect.gen(function* () {
      const kernel = yield* start()
      const watcher = yield* watch(kernel)
      assert.deepStrictEqual(watcher.first, empty)

      const values = Array.from({ length: 600 }, (_, index) => ({ key: `item/${String(index)}`, value: index }))
      const first = yield* seed(kernel, values)
      assert.deepStrictEqual(first, { panel: 'one', seeded: true, revision: 600 })
      const told = yield* watcher.next
      assert.strictEqual(told.entries.length, 600)

      // Made again, as when two people open the board at once: the copy that came first stays.
      const second = yield* seed(kernel, [{ key: 'item/0', value: 'other' }])
      assert.deepStrictEqual(second, { panel: 'one', seeded: false, revision: 600 })
      assert.strictEqual((yield* valuesOf(kernel))?.['item/0'], 0)
    }).pipe(Effect.scoped, Effect.provide(database)),
  )

  it.effect('are not stored into a panel somebody wrote in, nor past its limits, nor when its owner refuses one', () =>
    Effect.gen(function* () {
      const kernel = yield* start([owner({ limits: { keys: 2 }, value: key => (key === 'bad' ? undefined : Schema.Json) })])
      yield* set(kernel, { client: 'laptop', count: 1, changes: [{ key: 'a', value: 1 }] })
      assert.isFalse((yield* seed(kernel, [{ key: 'b', value: 2 }])).seeded)

      const tooMany = yield* Effect.flip(
        seed(
          kernel,
          [1, 2, 3].map(index => ({ key: String(index), value: index })),
          { id: 'two' },
        ),
      )
      assert.instanceOf(tooMany, SharedPanelRefused)
      assert.strictEqual(tooMany.reason, 'too-many')
      const bad = yield* Effect.flip(seed(kernel, [{ key: 'bad', value: 1 }], { id: 'two' }))
      assert.instanceOf(bad, SharedPanelRefused)
      assert.strictEqual(bad.reason, 'bad-value')
      assert.deepStrictEqual(
        (yield* get(kernel)).panels.map(each => each.panel),
        ['one'],
      )
    }).pipe(Effect.scoped, Effect.provide(database)),
  )

  it.effect('are stored into a panel its owner keeps closed while it copies', () =>
    Effect.gen(function* () {
      const kernel = yield* start([owner({ resolve: ({ id }) => Effect.succeed({ panel: id, closed: 'This board is being copied.' }) })])
      assert.isTrue((yield* seed(kernel, [{ key: 'a', value: 1 }])).seeded)
      const closed = yield* refusal(kernel, { client: 'laptop', count: 1, changes: [{ key: 'a', value: 2 }] })
      assert.strictEqual(closed.reason, 'closed')
    }).pipe(Effect.scoped, Effect.provide(database)),
  )
})

describe('what must hold inside the write', () => {
  /** A card: once `answered` holds a value, nothing but `answered` itself changes. */
  const card = owner({
    admit: input =>
      Effect.succeed({
        conditions: input.changes.some(change => change.key !== 'answered')
          ? [{ _tag: 'Unset' as const, key: 'answered', or: [], refused: 'This card was answered.' }]
          : [],
      }),
  })

  it.effect('a condition the kind derives from the keys refuses the whole call with its words, and keeps the rest', () =>
    Effect.gen(function* () {
      const kernel = yield* start([card])
      yield* set(kernel, { client: 'laptop', count: 1, changes: [{ key: 'name', value: 'Ada' }] })
      yield* set(kernel, { client: 'laptop', count: 2, changes: [{ key: 'answered', value: ['Send'] }] })

      const refused = yield* refusal(kernel, {
        client: 'phone',
        count: 1,
        changes: [
          { key: 'name', value: 'Grace' },
          { key: 'note', value: 1 },
        ],
      })
      assert.strictEqual(refused.reason, 'condition')
      assert.include(refused.message, 'This card was answered.')
      assert.deepStrictEqual(yield* valuesOf(kernel), { name: 'Ada', answered: ['Send'] })
    }).pipe(Effect.scoped, Effect.provide(database)),
  )

  it.effect('is read in the transaction: a value another process stores after the check and before the write refuses it', () =>
    withDatabaseFile('shared-panels.db', filename =>
      Effect.gen(function* () {
        const checked = yield* Deferred.make<void>()
        const go = yield* Deferred.make<void>()
        // This process looks at the call, then waits while the other one answers the card.
        const slow = owner({
          admit: () =>
            Effect.gen(function* () {
              yield* Deferred.succeed(checked, undefined)
              yield* Deferred.await(go)

              return { conditions: [{ _tag: 'Unset' as const, key: 'answered', or: [], refused: 'This card was answered.' }] }
            }),
        })
        const one = yield* startAt(filename, undefined, [slow])
        const two = yield* startAt(filename, undefined, [card])

        const late = yield* Effect.forkScoped(Effect.exit(set(one, { client: 'laptop', count: 1, changes: [{ key: 'name', value: 'Ada' }] })))
        yield* Deferred.await(checked)
        yield* set(two, { client: 'phone', count: 1, changes: [{ key: 'answered', value: ['Send'] }] })
        yield* Deferred.succeed(go, undefined)

        const exit = yield* Fiber.join(late)
        assert.isTrue(Exit.isFailure(exit))
        assert.deepStrictEqual(yield* valuesOf(two), { answered: ['Send'] })
      }),
    ),
  )

  it.effect('a revision named in a condition must still be the stored one, 0 for a key never set', () =>
    Effect.gen(function* () {
      let revision = 0
      const kernel = yield* start([
        owner({ admit: () => Effect.sync(() => ({ conditions: [{ _tag: 'Revision' as const, key: 'title', revision, refused: 'The title changed.' }] })) }),
      ])
      assert.isTrue((yield* set(kernel, { client: 'laptop', count: 1, changes: [{ key: 'title', value: 'Trip' }] })).changes[0]?.saved)
      assert.strictEqual((yield* refusal(kernel, { client: 'laptop', count: 2, changes: [{ key: 'title', value: 'Walk' }] })).reason, 'condition')
      revision = 1
      assert.isTrue((yield* set(kernel, { client: 'laptop', count: 3, changes: [{ key: 'title', value: 'Walk' }] })).changes[0]?.saved)
    }).pipe(Effect.scoped, Effect.provide(database)),
  )
})

describe('values each person keeps', () => {
  const bob = human('bob')
  const votes = owner({ personal: true, writers: 'anyone' })

  it.effect('`me/` is stored under the person who writes, two people keep their own, and each watcher is told its own keys', () =>
    Effect.gen(function* () {
      const kernel = yield* start([votes])
      const alices = yield* watch(kernel)
      const bobs = yield* watch(kernel, {}, bob)
      assert.match(alices.first.you ?? '', /^person\/[0-9a-f]{16}\/$/u)
      assert.notStrictEqual(alices.first.you, bobs.first.you)

      const saved = yield* set(kernel, { client: 'laptop', count: 1, changes: [{ key: 'me/vote', value: 'yes' }] })
      assert.strictEqual(saved.changes[0]?.entry.key, `${alices.first.you}vote`)
      yield* set(kernel, { client: 'phone', count: 1, changes: [{ key: 'me/vote', value: 'no' }], as: bob })

      assert.deepStrictEqual(yield* valuesOf(kernel), { [`${alices.first.you}vote`]: 'yes', [`${bobs.first.you}vote`]: 'no' })
      // Without presence nobody may be shown, so each reads only whose their own keys are; presence names who shows.
      const { people } = yield* get(kernel)
      assert.deepStrictEqual(
        people.map(each => [`person/${each.person}/`, each.participant]),
        [[alices.first.you, alice.participant.id]],
      )
      // Their own keys, written as stored, are theirs too.
      const again = yield* set(kernel, { client: 'laptop', count: 2, changes: [{ key: `${alices.first.you}vote`, value: 'maybe' }] })
      assert.isTrue(again.changes[0]?.saved)
    }).pipe(Effect.scoped, Effect.provide(database)),
  )

  it.effect('nobody writes the values of another person, and a program writes no person’s values, also for a person', () =>
    Effect.gen(function* () {
      const kernel = yield* start([votes])
      const bobs = yield* watch(kernel, {}, bob)
      const other = yield* refusal(kernel, { client: 'laptop', count: 1, changes: [{ key: `${bobs.first.you}vote`, value: 'yes' }] })
      assert.strictEqual(other.reason, 'bad-value')
      for (const as of [agent('coder'), agent('coder', { onBehalfOf: alice.participant })]) {
        assert.strictEqual((yield* refusal(kernel, { client: 'agent', count: 1, changes: [{ key: 'me/vote', value: 'yes' }], as })).reason, 'people-only')
      }
      const twice = yield* refusal(kernel, {
        client: 'laptop',
        count: 2,
        changes: [
          { key: 'me/vote', value: 'yes' },
          { key: `${(yield* watch(kernel)).first.you}vote`, value: 'no' },
        ],
      })
      assert.strictEqual(twice.reason, 'bad-value')
      assert.isUndefined(yield* valuesOf(kernel))
    }).pipe(Effect.scoped, Effect.provide(database)),
  )

  it.effect('a kind that keeps no values per person stores `me/` as it is and tells no watcher keys of its own', () =>
    Effect.gen(function* () {
      const kernel = yield* start()
      assert.isNull((yield* watch(kernel)).first.you)
      yield* set(kernel, { client: 'laptop', count: 1, changes: [{ key: 'me/vote', value: 'yes' }] })
      assert.deepStrictEqual(yield* valuesOf(kernel), { 'me/vote': 'yes' })
    }).pipe(Effect.scoped, Effect.provide(database)),
  )
})

describe('a secret kind shows a reader only their own values', () => {
  const bob = human('bob')
  const guest = human('guest')
  /** Alice approves and manages, Bob may write, the guest may only read. */
  const rightsOf = new Map<string, ReadonlyArray<string>>([
    ['alice', ['read', 'comment', 'edit', 'queue', 'steer', 'approve', 'manage']],
    ['bob', ['read', 'edit', 'queue']],
    ['guest', ['read', 'comment']],
  ])
  const threadAccess = defineOperation({
    id: 'threads.access',
    kind: 'query',
    description: 'Says what the caller may do on a thread. Read-only.',
    input: Schema.Struct({ thread: Schema.String }),
    output: Schema.Struct({ enforced: Schema.Boolean, rights: Schema.Array(Schema.String) }),
  })
  /** A members plugin of three people, the one that decides what a watcher may do on the thread. */
  const members = definePlugin({
    id: 'members-stand-in',
    version: '1',
    operations: [threadAccess],
    setup: Effect.succeed([
      contribute(threadAccess).impl({
        name: 'three-people',
        run: () => Effect.map(CurrentInvocation, ({ participant }) => ({ enforced: true, rights: rightsOf.get(participant.id) ?? [] })),
      }),
    ]),
  })
  const secretVotes = owner({ personal: true, writers: 'anyone', secret: true })
  const openVotes = owner({ personal: true, writers: 'anyone' })

  /** Alice, Bob and the guest each keep their vote. */
  const everyoneVotes = (kernel: KernelShape) =>
    Effect.gen(function* () {
      yield* set(kernel, { client: 'laptop', count: 1, changes: [{ key: 'me/vote', value: 'yes' }] })
      yield* set(kernel, { client: 'phone', count: 1, changes: [{ key: 'me/vote', value: 'no' }], as: bob })
      yield* set(kernel, { client: 'tablet', count: 1, changes: [{ key: 'me/vote', value: 'maybe' }], as: guest })
    })

  it.effect('a reader who may only read gets their own values and no other person’s, when the kind is secret', () =>
    Effect.gen(function* () {
      const kernel = yield* start([secretVotes, members])
      yield* everyoneVotes(kernel)
      const guests = yield* watch(kernel, {}, guest)

      assert.deepStrictEqual(
        guests.first.entries.map(each => each.key),
        [`${guests.first.you}vote`],
      )
      assert.strictEqual(guests.first.personal, 'secret')
    }).pipe(Effect.scoped, Effect.provide(database)),
  )

  it.effect('a later vote of someone else does not reach the reader, while their own vote still does', () =>
    Effect.gen(function* () {
      const kernel = yield* start([secretVotes, members])
      const guests = yield* watch(kernel, {}, guest)
      yield* set(kernel, { client: 'laptop', count: 1, changes: [{ key: 'me/vote', value: 'yes' }] })
      yield* set(kernel, { client: 'tablet', count: 1, changes: [{ key: 'me/vote', value: 'maybe' }], as: guest })
      const later = yield* guests.next

      assert.deepStrictEqual(
        later.entries.map(each => [each.key, each.value]),
        [[`${guests.first.you}vote`, 'maybe']],
      )
    }).pipe(Effect.scoped, Effect.provide(database)),
  )

  it.effect('a reader who may only read gets no other person’s vote, neither under me/ nor through you', () =>
    Effect.gen(function* () {
      const kernel = yield* start([secretVotes, members])
      const guests = yield* watch(kernel, {}, guest)
      const you = guests.first.you ?? ''
      assert.match(you, /^person\/[^/]+\/$/u)

      yield* everyoneVotes(kernel)
      const own = yield* guests.next

      assert.strictEqual(own.you, you)
      assert.isTrue(own.entries.every(each => each.key.startsWith(you)))
      assert.deepStrictEqual(
        own.entries.map(each => [each.key, each.value]),
        [[`${you}vote`, 'maybe']],
      )
    }).pipe(Effect.scoped, Effect.provide(database)),
  )

  it.effect('a since answer of a secret kind carries a reader only their own vote, and an editor every later vote', () =>
    Effect.gen(function* () {
      const kernel = yield* start([secretVotes, members])
      yield* everyoneVotes(kernel)
      const readerSince = yield* watch(kernel, { since: { panel: 'one', revision: 1 } }, guest)
      const editorSince = yield* watch(kernel, { since: { panel: 'one', revision: 1 } }, bob)
      const you = readerSince.first.you ?? ''

      assert.strictEqual(readerSince.first.all, false)
      assert.deepStrictEqual(
        readerSince.first.entries.map(each => [each.key, each.value]),
        [[`${you}vote`, 'maybe']],
      )
      assert.strictEqual(editorSince.first.entries.length, 2)
    }).pipe(Effect.scoped, Effect.provide(database)),
  )

  it.effect('an approver sees every person’s values of a secret kind', () =>
    Effect.gen(function* () {
      const kernel = yield* start([secretVotes, members])
      yield* everyoneVotes(kernel)
      const approver = yield* watch(kernel)

      assert.strictEqual(approver.first.entries.length, 3)
      assert.deepStrictEqual(approver.first.entries.map(each => each.value).sort(), ['maybe', 'no', 'yes'])
    }).pipe(Effect.scoped, Effect.provide(database)),
  )

  it.effect('with the option off a reader sees each vote, and the watch says the votes are shared', () =>
    Effect.gen(function* () {
      const kernel = yield* start([openVotes, members])
      yield* everyoneVotes(kernel)
      const guests = yield* watch(kernel, {}, guest)

      assert.strictEqual(guests.first.entries.length, 3)
      assert.strictEqual(guests.first.personal, 'shared')
    }).pipe(Effect.scoped, Effect.provide(database)),
  )

  it.effect('a kind that keeps no values per person says so, with `personal` null', () =>
    Effect.gen(function* () {
      const kernel = yield* start([owner(), members])
      assert.isNull((yield* watch(kernel, {}, guest)).first.personal)
    }).pipe(Effect.scoped, Effect.provide(database)),
  )

  it.effect('sharedPanels.get gives a reader of a secret kind their own values and the names of no one else', () =>
    Effect.gen(function* () {
      const kernel = yield* start([secretVotes, members])
      yield* everyoneVotes(kernel)
      const answer = yield* kernel.invoke(sharedPanelsGet, { thread: 't1', kind: 'board' }).pipe(withInvocation(guest))
      const own = (yield* watch(kernel, {}, guest)).first.you

      assert.deepStrictEqual(Object.keys(answer.panels[0]?.values ?? {}), [`${own}vote`])
      assert.deepStrictEqual(
        answer.people.map(each => each.participant),
        [guest.participant.id],
      )
    }).pipe(Effect.scoped, Effect.provide(database)),
  )
})

describe('who looks at a panel', () => {
  const bob = human('bob')
  const names = new Map([
    [alice.participant.id, 'Alice'],
    [bob.participant.id, 'Bob'],
  ])

  /** Stands for presence: everyone is shown by name, except who hides. */
  const presence = (hidden: Ref.Ref<ReadonlySet<string>>) =>
    definePlugin({
      id: 'presence-stand-in',
      version: '1',
      operations: [],
      setup: Effect.succeed([
        contribute(sharedPanelsSeen).impl({
          name: 'stand-in',
          strength: 'normal',
          run: () =>
            Effect.gen(function* () {
              const { participant } = yield* CurrentInvocation
              const seen = !(yield* Ref.get(hidden)).has(participant.id)

              return { seen, name: seen ? (names.get(participant.id) ?? null) : null }
            }),
        }),
      ]),
    })

  const look = (kernel: KernelShape, session: string, as: Invocation = alice, where: typeof panel = panel) =>
    Effect.gen(function* () {
      const heard = yield* Queue.unbounded<typeof sharedPanelsLook.output.Type, unknown>()
      const fiber = yield* kernel.stream(sharedPanelsLook, { ...where, session }).pipe(
        Stream.provideService(CurrentInvocation, as),
        Stream.runForEach(element => Queue.offer(heard, element)),
        Effect.catch(error => Queue.fail(heard, error)),
        Effect.forkScoped,
      )

      return { next: Queue.take(heard), leave: Fiber.interrupt(fiber) }
    })

  const show = (kernel: KernelShape, session: string, at: PanelPlace | null, as: Invocation = alice) =>
    kernel.invoke(sharedPanelsShow, { ...panel, session, at }).pipe(withInvocation(as))

  /** Who a `People` names, and where; a `Moved` as it is. */
  const read = (element: typeof sharedPanelsLook.output.Type) =>
    element._tag === 'People' ? element.people.map(each => [each.name, each.session, each.at]) : element

  const startWith = (hidden: ReadonlySet<string> = new Set()) =>
    Effect.gen(function* () {
      const ref = yield* Ref.make(hidden)

      return { kernel: yield* start([owner(), presence(ref)]), hidden: ref }
    })

  it.effect('two people see each other come and go, and a move reaches everyone with only that view’s place', () =>
    Effect.gen(function* () {
      const { kernel } = yield* startWith()
      const alices = yield* look(kernel, 'alice-laptop')
      assert.deepStrictEqual(read(yield* alices.next), [['Alice', 'alice-laptop', null]])
      const bobs = yield* look(kernel, 'bob-phone-1', bob)
      const both = [
        ['Alice', 'alice-laptop', null],
        ['Bob', 'bob-phone-1', null],
      ]
      assert.deepStrictEqual(read(yield* bobs.next), both)
      assert.deepStrictEqual(read(yield* alices.next), both)

      const at = { point: { x: 12, y: -4 }, selection: ['box-1'] }
      assert.deepStrictEqual(yield* show(kernel, 'alice-laptop', at), { shown: true })
      const moved = { _tag: 'Moved', session: 'alice-laptop', at } as const
      assert.deepStrictEqual(yield* bobs.next, moved)
      assert.deepStrictEqual(yield* alices.next, moved)

      yield* bobs.leave
      assert.deepStrictEqual(read(yield* alices.next), [['Alice', 'alice-laptop', at]])
    }).pipe(Effect.scoped, Effect.provide(database)),
  )

  it.effect('a move sooner than a tenth of a second after the last waits, and only the latest one goes', () =>
    Effect.gen(function* () {
      const { kernel } = yield* startWith()
      const alices = yield* look(kernel, 'alice-laptop')
      yield* alices.next
      const bobs = yield* look(kernel, 'bob-phone-1', bob)
      yield* bobs.next
      yield* alices.next

      const to = (x: number) => ({ point: { x, y: 0 } })
      yield* show(kernel, 'alice-laptop', to(1))
      assert.deepStrictEqual(yield* bobs.next, { _tag: 'Moved', session: 'alice-laptop', at: to(1) })
      yield* show(kernel, 'alice-laptop', to(2))
      yield* show(kernel, 'alice-laptop', to(3))
      yield* TestClock.adjust('100 millis')
      assert.deepStrictEqual(yield* bobs.next, { _tag: 'Moved', session: 'alice-laptop', at: to(3) })
      yield* show(kernel, 'bob-phone-1', to(9), bob)
      // Nothing of Alice's came in between: the next one heard is Bob's.
      assert.deepStrictEqual(yield* bobs.next, { _tag: 'Moved', session: 'bob-phone-1', at: to(9) })
    }).pipe(Effect.scoped, Effect.provide(database)),
  )

  it.effect('somebody who hides where they are hears the others and is shown to nobody, also after hiding later', () =>
    Effect.gen(function* () {
      const { kernel, hidden } = yield* startWith(new Set([bob.participant.id]))
      const alices = yield* look(kernel, 'alice-laptop')
      yield* alices.next
      const bobs = yield* look(kernel, 'bob-phone-1', bob)
      assert.deepStrictEqual(read(yield* bobs.next), [['Alice', 'alice-laptop', null]])
      assert.deepStrictEqual(yield* show(kernel, 'bob-phone-1', { item: 'title' }, bob), { shown: false })

      yield* show(kernel, 'alice-laptop', { item: 'title', offset: 0.5 })
      assert.deepStrictEqual(yield* bobs.next, { _tag: 'Moved', session: 'alice-laptop', at: { item: 'title', offset: 0.5 } })
      // Alice hears her own move too: her other views draw it.
      assert.strictEqual((yield* alices.next)._tag, 'Moved')
      yield* Ref.set(hidden, new Set([alice.participant.id, bob.participant.id]))
      assert.deepStrictEqual(yield* show(kernel, 'alice-laptop', { item: 'title' }), { shown: false })
      assert.deepStrictEqual(read(yield* bobs.next), [])
      // Bob's view was never shown, so Alice heard nothing of it: what she hears next is the list without herself.
      assert.deepStrictEqual(read(yield* alices.next), [])
    }).pipe(Effect.scoped, Effect.provide(database)),
  )

  it.effect('who hides goes from every panel they look at at once, without moving there, and comes back only by moving again', () =>
    Effect.gen(function* () {
      const { kernel, hidden } = yield* startWith()
      const other = { ...panel, id: 'two' }
      const alices = yield* look(kernel, 'alice-laptop')
      yield* alices.next
      const alicesPhone = yield* look(kernel, 'alice-phone-1', alice, other)
      yield* alicesPhone.next
      const bobs = yield* look(kernel, 'bob-laptop', bob)
      yield* bobs.next
      const bobsOther = yield* look(kernel, 'bob-laptop-2', bob, other)
      yield* bobsOther.next
      const at = { point: { x: 3, y: 4 } }
      yield* show(kernel, 'alice-laptop', at)
      assert.deepStrictEqual(yield* bobs.next, { _tag: 'Moved', session: 'alice-laptop', at })
      const hid = kernel.invoke(sharedPanelsSeenChanged, {}).pipe(withInvocation(alice))
      assert.deepStrictEqual(yield* hid, { views: 0 }, 'somebody who may be shown is left as they are')

      // Her status changes elsewhere: she makes no move on either panel.
      yield* Ref.set(hidden, new Set([alice.participant.id]))
      assert.deepStrictEqual(yield* hid, { views: 2 })
      assert.deepStrictEqual(read(yield* bobs.next), [['Bob', 'bob-laptop', null]])
      assert.deepStrictEqual(read(yield* bobsOther.next), [['Bob', 'bob-laptop-2', null]])

      // It only ever removes: shown again, she comes back with her next move, on that panel alone.
      yield* Ref.set(hidden, new Set())
      assert.deepStrictEqual(yield* hid, { views: 0 })
      assert.deepStrictEqual(yield* show(kernel, 'alice-laptop', at), { shown: true })
      assert.deepStrictEqual(read(yield* bobs.next), [
        ['Alice', 'alice-laptop', at],
        ['Bob', 'bob-laptop', null],
      ])
    }).pipe(Effect.scoped, Effect.provide(database)),
  )

  it('no page, guest or agent can call the operation that removes who hid: presence calls it on the server', () => {
    const operations = sharedPanelsPlugin().operations ?? []
    for (const group of [defaultExposure, uiExposure, adminExposure, guestExposure])
      assert.notInclude(exposureOf({ expose: [group], operations }), sharedPanelsSeenChanged.id, group)
    assert.include(
      entries.flatMap(entry => (entry._tag === 'Internal' ? [entry.operation] : [])),
      sharedPanelsSeenChanged.id,
      'no tool for agents either',
    )
  })

  it.effect('a program hears who looks and is not among them; it is shown nowhere, nor is a view that does not look', () =>
    Effect.gen(function* () {
      const { kernel } = yield* startWith()
      const alices = yield* look(kernel, 'alice-laptop')
      yield* alices.next
      const coder = agent('coder')
      const agents = yield* look(kernel, 'agent-run-1', coder)
      assert.deepStrictEqual(read(yield* agents.next), [['Alice', 'alice-laptop', null]])

      const program = yield* Effect.flip(show(kernel, 'agent-run-1', null, coder))
      assert.instanceOf(program, SharedPanelRefused)
      assert.strictEqual(program.reason, 'people-only')
      const away = yield* Effect.flip(show(kernel, 'alice-phone', null))
      assert.instanceOf(away, SharedPanelRefused)
      assert.strictEqual(away.reason, 'not-looking')
      const taken = yield* Effect.flip(Effect.flatMap(look(kernel, 'alice-laptop', bob), each => each.next))
      assert.instanceOf(taken, SharedPanelRefused)
      assert.strictEqual(taken.reason, 'bad-value')
    }).pipe(Effect.scoped, Effect.provide(database)),
  )

  it.effect('without presence, which knows who hides, nobody is shown', () =>
    Effect.gen(function* () {
      const kernel = yield* start()
      const alices = yield* look(kernel, 'alice-laptop')
      assert.deepStrictEqual(read(yield* alices.next), [])
      assert.deepStrictEqual(yield* show(kernel, 'alice-laptop', { item: 'title' }), { shown: false })
    }).pipe(Effect.scoped, Effect.provide(database)),
  )
})

describe('the change log', () => {
  /** The panel `one` of thread `t1`, the one every test here writes. */
  const logged = { scope: 'thread', owner: 't1', kind: 'board', panel: 'one' } as const
  /** The store over the connection the kernel writes through: the same database, read directly. */
  const storeOf = Effect.map(Effect.service(SqlClient.SqlClient), makeSharedPanelStore)
  const logOf = Effect.flatMap(storeOf, store => store.changes({ ...logged, after: 0 }))

  it('lists run revert only on the page and never as an agent tool', () => {
    const operations = sharedPanelsPlugin().operations ?? []
    const { id } = sharedPanelsRevertRun
    assert.include(exposureOf({ expose: [uiExposure], operations }), id)
    for (const group of [defaultExposure, adminExposure, guestExposure]) {
      assert.notInclude(exposureOf({ expose: [group], operations }), id, group)
    }
    assert.strictEqual(entries.find(entry => 'operation' in entry && entry.operation === id)?._tag, 'View')
  })

  const target = { ...panel, panel: 'one', runId: 'run-1' }
  const revert = (kernel: KernelShape) => kernel.invoke(sharedPanelsRevertRun, target).pipe(withInvocation(alice))
  const keys = ['agent/a', 'agent/b', 'agent/c']
  const run = (kernel: KernelShape) =>
    Effect.gen(function* () {
      yield* set(kernel, { client: 'phone', count: 1, changes: keys.map(key => ({ key, value: 0 })) })
      const as = { ...agent('coder'), correlationId: target.runId }
      yield* kernel
        .invoke(sharedPanelsChange, { ...panel, changes: keys.map((key, index) => ({ key, value: 1, revision: index + 1 })) })
        .pipe(withInvocation(as))
      yield* kernel.invoke(sharedPanelsChange, { ...panel, changes: [{ key: 'agent/a', revision: 4, value: 2 }] }).pipe(withInvocation(as))
    })

  const address = { ...panel, panel: 'one' }
  it.effect('previews compaction, keeps whole writes and refuses changes beyond the cutoff', () =>
    Effect.gen(function* () {
      const kernel = yield* start()
      yield* run(kernel)
      const before = yield* logOf
      const values = yield* valuesOf(kernel)
      const input = { ...address, seq: 6 }
      const preview = yield* kernel.invoke(sharedPanelsCompact, input).pipe(withInvocation(alice))
      assert.strictEqual(preview.changes, 3)
      assert.isAbove(preview.bytes, 0)
      assert.deepStrictEqual(preview.limited, ['undo', 'revertRun', 'restore'])
      assert.isFalse(preview.applied)
      const apply = kernel.invoke(sharedPanelsCompact, { ...input, confirm: true })
      const denied = yield* apply.pipe(withInvocation(agent('coder')), Effect.flip)
      assert.instanceOf(denied, SharedPanelRefused)
      assert.strictEqual(denied.reason, 'people-only')
      assert.deepStrictEqual(yield* logOf, before)
      assert.deepStrictEqual(yield* apply.pipe(withInvocation(alice)), { ...preview, applied: true })
      assert.deepStrictEqual(yield* logOf, before.slice(3))
      assert.deepStrictEqual(yield* valuesOf(kernel), values)
      const restoreError = yield* kernel.invoke(sharedPanelsRestore, { ...address, seq: 3 }).pipe(withInvocation(alice), Effect.flip)
      const undoError = yield* kernel.invoke(sharedPanelsUndo, { ...address, revision: 1 }).pipe(withInvocation(alice), Effect.flip)
      for (const error of [restoreError, undoError]) {
        assert.instanceOf(error, SharedPanelRefused)
        assert.include(error.hint, 'sequence 6')
      }
      yield* kernel.invoke(sharedPanelsCompact, { ...input, seq: 7, confirm: true }).pipe(withInvocation(alice))
      const refused = yield* Effect.flip(revert(kernel))
      assert.instanceOf(refused, SharedPanelRefused)
      assert.include(refused.hint, 'sequence 7')
      assert.deepStrictEqual(yield* valuesOf(kernel), values)
    }).pipe(Effect.scoped, Effect.provide(database)),
  )
  it.effect('restores a fresh read at a write boundary and keeps the original log', () =>
    Effect.gen(function* () {
      const kernel = yield* start()
      yield* set(kernel, {
        client: 'phone',
        count: 1,
        changes: [
          { key: 'a', value: 1 },
          { key: 'b', value: 2 },
        ],
      })
      const original = yield* valuesOf(kernel)
      yield* set(kernel, { client: 'phone', count: 2, changes: [{ key: 'a', value: 3 }, { key: 'b' }, { key: 'c', value: 4 }] })
      yield* set(kernel, { client: 'phone', count: 3, changes: [{ key: 'a', value: 5 }] })
      const before = yield* logOf
      const answer = yield* kernel.invoke(sharedPanelsRestore, { ...address, seq: 2 }).pipe(withInvocation(alice))
      assert.deepStrictEqual(yield* valuesOf(kernel), original)
      const log = yield* logOf
      assert.deepStrictEqual(log.slice(0, 6), before)
      assert.strictEqual(answer.seq, 9)
      assert.strictEqual(new Set(log.slice(6).map(row => row.count)).size, 1)
      assert.isTrue(log.slice(6).every(row => row.writer === before[0]?.writer))
    }).pipe(Effect.scoped, Effect.provide(database)),
  )
  it.effect('pages whole writes newest first without values even when a write arrives between pages', () =>
    Effect.gen(function* () {
      const kernel = yield* start()
      yield* run(kernel)
      const page = (before: number) =>
        kernel.invoke(sharedPanelsHistory, { thread: 't1', kind: 'board', panel: 'one', limit: 2, before }).pipe(withInvocation(agent('coder')))
      const first = yield* page(100)
      assert.deepStrictEqual(
        first.changes.map(row => row.seq),
        [7, 6],
      )
      assert.strictEqual(first.nextBefore, 6)
      for (const row of first.changes) {
        assert.sameMembers(Object.keys(row), ['seq', 'writer', 'runId', 'at', 'keys'])
        assert.strictEqual(row.runId, target.runId)
      }
      assert.sameMembers([...(first.changes[1]?.keys ?? [])], keys)
      yield* set(kernel, { client: 'phone', count: 2, changes: [{ key: 'extra', value: 9 }] })
      const last = yield* page(first.nextBefore ?? 0)
      assert.deepStrictEqual(
        last.changes.map(row => row.seq),
        [3],
      )
      assert.isNull(last.nextBefore)
    }).pipe(Effect.scoped, Effect.provide(database)),
  )
  it.effect('refuses restore by an agent', () =>
    Effect.gen(function* () {
      const kernel = yield* start()
      yield* run(kernel)
      const error = yield* kernel.invoke(sharedPanelsRestore, { ...address, seq: 3 }).pipe(withInvocation(agent('coder')), Effect.flip)
      assert.instanceOf(error, SharedPanelRefused)
      assert.strictEqual(error.reason, 'people-only')
      assert.lengthOf(yield* logOf, 7)
    }).pipe(Effect.scoped, Effect.provide(database)),
  )
  it.effect('reverts three keys in one new write by the person, including repeated edits', () =>
    Effect.gen(function* () {
      const kernel = yield* start()
      yield* run(kernel)
      const before = yield* logOf
      const answer = yield* revert(kernel)
      assert.sameMembers([...answer.reverted], keys)
      assert.deepStrictEqual(answer.skipped, [])
      assert.deepStrictEqual(yield* valuesOf(kernel), { 'agent/a': 0, 'agent/b': 0, 'agent/c': 0 })
      const log = yield* logOf
      assert.deepStrictEqual(log.slice(0, 7), before)
      const added = log.slice(7)
      assert.lengthOf(added, 3)
      assert.strictEqual(new Set(added.map(row => row.count)).size, 1)
      assert.isTrue(added.every(row => row.writer === before[0]?.writer))
    }).pipe(Effect.scoped, Effect.provide(database)),
  )
  it.effect('keeps and names a later personal edit after reopening the database', () =>
    withDatabaseFile('revert.db', filename =>
      Effect.gen(function* () {
        yield* Effect.scoped(
          Effect.gen(function* () {
            const first = yield* startAt(filename)
            yield* run(first)
            yield* set(first, { client: 'phone', count: 2, changes: [{ key: 'agent/b', value: 9 }] })
          }),
        )
        const next = yield* startAt(filename)
        assert.deepStrictEqual((yield* revert(next)).skipped, ['agent/b'])
        assert.deepStrictEqual(yield* valuesOf(next), { 'agent/a': 0, 'agent/b': 9, 'agent/c': 0 })
      }),
    ),
  )
  it.effect('refuses the whole run when a write mixes SharedText with a keyed value', () =>
    Effect.gen(function* () {
      const kernel = yield* start([owner({ writers: 'anyone', value: key => (key === 'body' ? SharedText : Schema.Number) })])
      const doc = new Y.Doc()
      doc.getText('text').insert(0, 'keep')
      const update = Base64.encode(Y.encodeStateAsUpdate(doc))
      doc.destroy()
      yield* set(kernel, {
        as: { ...agent('coder'), correlationId: target.runId },
        client: 'agent',
        count: 1,
        changes: [
          { key: 'count', value: 1 },
          { key: 'body', update },
        ],
      })
      const before = yield* get(kernel)
      const error = yield* Effect.flip(revert(kernel))
      assert.instanceOf(error, SharedPanelRefused)
      assert.include(error.hint, 'Yjs UndoManager')
      assert.deepStrictEqual(yield* get(kernel), before)
      assert.lengthOf(yield* logOf, 2)
    }).pipe(Effect.scoped, Effect.provide(database)),
  )

  it.effect('keeps one row per accepted change, numbered by the panel revision, with the value and revision it replaced', () =>
    Effect.gen(function* () {
      const kernel = yield* start()
      yield* set(kernel, { client: 'laptop', count: 1, changes: [{ key: 'a', value: 1 }] })
      yield* set(kernel, { client: 'laptop', count: 2, changes: [{ key: 'b', value: 2 }] })
      yield* set(kernel, { client: 'laptop', count: 3, changes: [{ key: 'a', value: 3 }] })

      const log = yield* logOf
      assert.deepStrictEqual(
        log.map(row => [row.revision, row.key, row.value]),
        [
          [1, 'a', 1],
          [2, 'b', 2],
          [3, 'a', 3],
        ],
      )
      assert.isUndefined(log[0]?.before)
      assert.strictEqual(log[0]?.beforeRevision, 0)
      assert.strictEqual(log[2]?.before, 1)
      assert.strictEqual(log[2]?.beforeRevision, 1)
      assert.strictEqual(log[2]?.count, 3)
    }).pipe(Effect.scoped, Effect.provide(database)),
  )

  it.effect('refuses a gap in history without using the next change', () =>
    Effect.gen(function* () {
      const kernel = yield* start()
      yield* set(kernel, { client: 'view', count: 1, changes: [{ key: 'a', value: 1 }] })
      yield* set(kernel, { client: 'view', count: 2, changes: [{ key: 'b', value: 2 }] })
      // Model a value saved before logging began.
      const sql = yield* SqlClient.SqlClient
      yield* sql`DELETE FROM shared_panel_change WHERE revision = 1`
      const before = yield* logOf
      assert.deepStrictEqual(
        before.map(row => row.revision),
        [2],
      )
      const error = yield* Effect.flip(kernel.invoke(sharedPanelsUndo, { ...panel, panel: 'one', revision: 1 }).pipe(withInvocation(alice)))
      assert.instanceOf(error, SharedPanelRefused)
      assert.strictEqual(error.reason, 'unknown-panel')
      assert.deepStrictEqual(yield* logOf, before)
      assert.deepStrictEqual(yield* valuesOf(kernel), { a: 1, b: 2 })
    }).pipe(Effect.scoped, Effect.provide(database)),
  )

  for (const key of ['a', 'me/vote']) {
    it.effect(`undo appends the stored inverse for a set and a deletion of ${key}`, () =>
      Effect.gen(function* () {
        const kernel = yield* start([owner({ personal: true })])
        const undo = (revision: number, as = alice) => kernel.invoke(sharedPanelsUndo, { ...panel, panel: 'one', revision }).pipe(withInvocation(as))
        yield* set(kernel, { client: 'view', count: 1, changes: [{ key, value: null }] })
        const original = yield* valuesOf(kernel)
        yield* set(kernel, { client: 'view', count: 2, changes: [{ key, value: 2 }] })
        const first = yield* logOf
        yield* Effect.flip(undo(2, human('other')))
        yield* Effect.flip(undo(1))
        yield* undo(2)
        assert.deepStrictEqual(yield* valuesOf(kernel), original)
        yield* set(kernel, { client: 'view', count: 3, changes: [{ key }] })
        yield* undo(4)
        assert.deepStrictEqual(yield* valuesOf(kernel), original)
        const rows = yield* logOf
        assert.deepStrictEqual(rows.slice(0, 2), first)
        assert.deepStrictEqual(
          rows.map(row => [row.revision, row.value]),
          [
            [1, null],
            [2, 2],
            [3, null],
            [4, undefined],
            [5, null],
          ],
        )
        assert.isTrue(rows.every(row => row.key === first[0]?.key))
      }).pipe(Effect.scoped, Effect.provide(database)),
    )
  }

  it.effect('applying each inverse in reverse order gives back the first state, which holds no key', () =>
    Effect.gen(function* () {
      const kernel = yield* start()
      yield* set(kernel, { client: 'laptop', count: 1, changes: [{ key: 'a', value: 1 }] })
      yield* set(kernel, { client: 'laptop', count: 2, changes: [{ key: 'b', value: 2 }] })
      yield* set(kernel, { client: 'laptop', count: 3, changes: [{ key: 'a', value: 3 }] })

      let count = 3
      for (const row of [...(yield* logOf)].reverse()) {
        count += 1
        const change = row.before === undefined ? { key: row.key } : { key: row.key, value: row.before }
        yield* set(kernel, { client: 'undo', count, changes: [change] })
      }
      assert.deepStrictEqual((yield* get(kernel)).panels, [])
    }).pipe(Effect.scoped, Effect.provide(database)),
  )

  it.effect('a key that gave way, a call refused by a condition and a call sent again each write no row', () =>
    Effect.gen(function* () {
      // Once `answered` holds a value, nothing but `answered` itself changes.
      const card = owner({
        admit: input =>
          Effect.succeed({
            conditions: input.changes.some(change => change.key !== 'answered')
              ? [{ _tag: 'Unset' as const, key: 'answered', or: [], refused: 'This card was answered.' }]
              : [],
          }),
      })
      const kernel = yield* start([card])
      yield* set(kernel, { client: 'laptop', count: 1, changes: [{ key: 'a', value: 1 }] })
      yield* set(kernel, { client: 'phone', count: 1, changes: [{ key: 'a', value: 2 }] })
      // Made on revision 1 while the laptop was away: `a` was changed since, so it gives way; `b` is new and is saved.
      const held = yield* set(kernel, {
        client: 'laptop',
        count: 2,
        changes: [
          { key: 'a', value: 3, held: 1 },
          { key: 'b', value: 3 },
        ],
      })
      assert.deepStrictEqual(
        held.changes.map(change => change.saved),
        [false, true],
      )
      yield* set(kernel, { client: 'laptop', count: 3, changes: [{ key: 'answered', value: ['Send'] }] })
      const before = (yield* logOf).length

      const refused = yield* refusal(kernel, { client: 'phone', count: 2, changes: [{ key: 'name', value: 'Grace' }] })
      assert.strictEqual(refused.reason, 'condition')
      assert.strictEqual((yield* logOf).length, before)

      yield* set(kernel, { client: 'laptop', count: 3, changes: [{ key: 'answered', value: ['Send'] }] })
      const log = yield* logOf
      assert.deepStrictEqual(
        log.map(row => [row.revision, row.key]),
        [
          [1, 'a'],
          [2, 'a'],
          [3, 'b'],
          [4, 'answered'],
        ],
      )
    }).pipe(Effect.scoped, Effect.provide(database)),
  )

  it.effect('a removed key past the limit on keys loses its value row and keeps every row of the log', () =>
    Effect.gen(function* () {
      const kernel = yield* start([owner({ limits: { keys: 1 } })])
      yield* set(kernel, { client: 'laptop', count: 1, changes: [{ key: 'a', value: 1 }] })
      yield* set(kernel, { client: 'laptop', count: 2, changes: [{ key: 'a' }, { key: 'b', value: 1 }] })
      yield* set(kernel, { client: 'laptop', count: 3, changes: [{ key: 'b' }] })

      const log = yield* logOf
      assert.deepStrictEqual(
        log.map(row => [row.revision, row.key]),
        [
          [1, 'a'],
          [2, 'a'],
          [3, 'b'],
          [4, 'b'],
        ],
      )
      assert.isUndefined(log[1]?.value)
      assert.strictEqual(log[1]?.before, 1)
      const kept = yield* Effect.flatMap(storeOf, store => store.entries({ ...logged, after: 0 }))
      assert.deepStrictEqual(
        kept.map(entry => entry.key),
        ['b'],
      )
    }).pipe(Effect.scoped, Effect.provide(database)),
  )
})
