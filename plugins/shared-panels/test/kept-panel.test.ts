import { assert, describe, it } from '@effect/vitest'
import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import { withInvocation } from '@notrecode/kernel/invocation'
import type { KernelShape } from '@notrecode/kernel/kernel-service'
import { temporaryDatabase } from '@notrecode/storage-test/database'
import { human } from '@notrecode/kernel-test/invocation'
import { sharedPanelsWatch } from '@notrecode/runtime-contracts/shared-panel-feed'
import { KernelClient } from '@notrecode/web-plugin/client'
import { openSharedPanel } from '@notrecode/web-plugin/shared-panel'
import { KeptChanges, keptPanels, scopeOf, signedOut } from '@notrecode/web-plugin/shared-panel-kept'
import { Effect, Equal, Exit, Option, Path, type Schema, Scope, Stream } from 'effect'
import type { SqlClient } from 'effect/sql'
import { sharedPanelsPlugin } from '../src/index.ts'
import counterPlugin from './counter/src/plugin.ts'
import { type Device, makeDevice } from './device.ts'

/** A change made without a connection survives a reload of the tab, and closing it (^pgkeept5, ^pgrcvr4t): a reload of it, or the same person's next tab, is a new client. */

/** Each test its own panel: a session of an earlier test lives on, as in a page. */
const panelOf = (id: string) => ({ thread: 't1', kind: 'counter', id })
/** The name a panel's kept entries are written under, as the page makes it. */
const nameOf = (id: string) => JSON.stringify(['t1', null, 'counter', id])
const run = <A, E>(test: Effect.Effect<A, E, Scope.Scope | SqlClient.SqlClient | Path.Path>) =>
  test.pipe(Effect.scoped, Effect.provide([temporaryDatabase('kept-panel.db'), Path.layer]))

/** Node's own Web Locks, one lock manager for every client of this process: as the tabs of one browser share it. */
const webLocks = globalThis.navigator.locks

const grants = new Set<(name: string) => void>()

/** The pages' lock manager: Node's, telling the test each lock it grants. */
const pageLocks = {
  query: () => webLocks.query(),
  request: (name: string, ...rest: [LockGrantedCallback<unknown>] | [LockOptions, LockGrantedCallback<unknown>]) => {
    const [options, granted] = rest.length === 1 ? [{}, rest[0]] : rest
    return webLocks.request(name, options, lock => {
      for (const each of grants) each(name)
      return granted(lock)
    })
  },
}

/**
 * One browser's localStorage, without Web Locks until `locks(true)`: without them a closed page holds nothing, while here
 * its session lives on.
 */
const browser = Effect.acquireRelease(
  Effect.sync(() => {
    const items = new Map<string, string>()
    const storage = {
      get length() {
        return items.size
      },
      key: (index: number) => [...items.keys()][index] ?? null,
      getItem: (key: string) => items.get(key) ?? null,
      setItem: (key: string, value: string) => void items.set(key, value),
      removeItem: (key: string) => void items.delete(key),
      clear: () => items.clear(),
    }
    const navigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
    const locks = (on: boolean) => Object.defineProperty(globalThis, 'navigator', { value: on ? { locks: pageLocks } : {}, configurable: true })
    Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true })
    locks(false)
    return { items, navigator, locks }
  }),
  ({ navigator }) =>
    Effect.sync(() => {
      Reflect.deleteProperty(globalThis, 'localStorage')
      if (navigator !== undefined) Object.defineProperty(globalThis, 'navigator', navigator)
    }),
)

/** Holds a Web Lock as another page does, until the returned effect lets it go. */
const holding = (lock: string) =>
  Effect.promise(
    () =>
      new Promise<Effect.Effect<void>>(held => {
        void webLocks.request(lock, () => new Promise<void>(release => held(Effect.sync(release))))
      }),
  )

/** The panel's entry this browser kept, and the lock its writer is held by: one entry per writer, named after it. */
const keptEntry = (device: Device, id: string) => {
  const scope = scopeOf(device.client.participant)
  const name = nameOf(id)
  const entry = keptPanels.read(scope).find(each => each.id === `${name} ${each.body.writer}`)
  if (entry === undefined) throw new Error(`nothing is kept for ${id}`)
  const writers = `notrecode.shared-panels/${scope}/${name}/`
  return { id: entry.id, writer: entry.body.writer, lock: `${writers}${entry.body.writer}`, writers }
}

/** Waits until a page holds a writer of this panel other than `writer`: it stopped waiting for that one. */
const holdsAnother = (writers: string, lock: string) =>
  Effect.callback<void>(resume => {
    const another = (name: string) => name.startsWith(writers) && name !== lock
    const heard = (name: string) => {
      if (another(name)) resume(Effect.void)
    }
    grants.add(heard)
    void webLocks.query().then(({ held = [] }) => {
      if (held.some(each => each.name !== undefined && another(each.name))) resume(Effect.void)
    })
    return Effect.sync(() => grants.delete(heard))
  })

const open = Effect.fnUntraced(function* (device: Device, id: string) {
  const scope = yield* Effect.acquireRelease(Scope.make(), made => Scope.close(made, Exit.void))
  const panel = yield* openSharedPanel(panelOf(id)).pipe(Effect.provideService(KernelClient, device.client), Scope.provide(scope))
  const now = <A>(stream: Stream.Stream<A>) => Effect.map(Stream.runHead(stream), Option.getOrThrow)

  return {
    ...panel,
    /** The view closes, as a page that is gone. */
    close: Scope.close(scope, Exit.void),
    shows: (values: Record<string, Schema.Json>) => now(panel.values.pipe(Stream.filter(seen => seen.loaded && Equal.equals(seen.values, values)))),
    /** Waits until the view says exactly this. */
    reads: (text: string) => now(panel.notice.pipe(Stream.filter(notice => notice?.text === text))),
    says: (kind: string) =>
      now(
        panel.notice.pipe(
          Stream.filter(notice => notice?.kind === kind),
          Stream.map(notice => notice?.text ?? ''),
        ),
      ),
  }
})

const keptWords = 'Not connected. Your changes are kept in this browser and saved when the connection is back.'
/** The entries this browser keeps, without the mark a sign-out leaves beside them. */
const keptIn = (items: ReadonlyMap<string, string>) => [...items.keys()].filter(key => key.startsWith('notrecode.outbox.'))
const openWords = 'Not connected. Keep this open: your changes are saved when the connection is back.'

/** The revision of the change that set a key: another call that saves it again counts one more. */
const revisionOf = (kernel: KernelShape, id: string, key: string) =>
  kernel.stream(sharedPanelsWatch, panelOf(id)).pipe(
    Stream.runHead,
    Effect.map(element => Option.getOrThrow(element).entries.find(entry => entry.key === key)?.revision),
    withInvocation(human('watcher')),
  )

/** Waits until the server holds a value. */
const until = (kernel: KernelShape, id: string, value: Schema.Json) =>
  kernel.stream(sharedPanelsWatch, panelOf(id)).pipe(
    Stream.filter(element => element.entries.some(entry => entry.value === value)),
    Stream.runHead,
    withInvocation(human('watcher')),
  )

describe('a change made without a connection', () => {
  it.effect('is kept in the browser, and the page after a reload saves it', () =>
    run(
      Effect.gen(function* () {
        yield* browser
        const kernel = yield* makeKernelWithBus([sharedPanelsPlugin(), counterPlugin])
        const before = yield* makeDevice(kernel)
        const a = yield* open(before, 'reload')
        yield* a.shows({})
        yield* before.cut
        yield* a.set('count', 3)
        yield* a.reads(keptWords)
        assert.strictEqual(KeptChanges.count(), 1)

        const after = yield* makeDevice(kernel)
        const b = yield* open(after, 'reload')
        yield* b.shows({ count: 3 })
        yield* until(kernel, 'reload', 3)
      }),
    ),
  )

  it.effect('does not give way after the reload to the call of the same tab whose answer was lost', () =>
    run(
      Effect.gen(function* () {
        yield* browser
        const kernel = yield* makeKernelWithBus([sharedPanelsPlugin(), counterPlugin])
        const before = yield* makeDevice(kernel)
        const a = yield* open(before, 'lost')
        yield* a.shows({})
        // Stored, but the answer never came: the tab does not know the new revision, so the next change is made on the old one.
        yield* before.hold
        yield* before.meets('answer-lost')
        yield* a.set('count', 1)
        yield* until(kernel, 'lost', 1)
        yield* a.set('count', 2)
        yield* a.reads(keptWords)

        const after = yield* makeDevice(kernel)
        const b = yield* open(after, 'lost')
        yield* until(kernel, 'lost', 2)
        yield* b.shows({ count: 2 })
        // The same writer goes on: the call that was out is sent again with its count, then the next one.
        assert.deepStrictEqual(
          after.sent.map(input => input.write),
          [before.sent[0]?.write, { client: before.sent[0]?.write.client, count: 2 }],
        )
      }),
    ),
  )

  it.effect('a duplicated tab starts as a new writer, and its original sends its changes once', () =>
    run(
      Effect.gen(function* () {
        const { locks } = yield* browser
        locks(true)
        const kernel = yield* makeKernelWithBus([sharedPanelsPlugin(), counterPlugin])
        const original = yield* makeDevice(kernel)
        const a = yield* open(original, 'duplicate')
        yield* a.shows({})
        yield* original.cut
        yield* a.set('count', 3)
        yield* a.reads(keptWords)
        const { writer } = keptEntry(original, 'duplicate')

        // The duplicate reads the same storage, while the original holds its writer.
        const copy = yield* makeDevice(kernel)
        const b = yield* open(copy, 'duplicate')
        yield* b.shows({})
        yield* b.set('other', 1)
        yield* until(kernel, 'duplicate', 1)
        assert.notStrictEqual(copy.sent[0]?.write.client, writer, 'the duplicate sends as a writer of its own')

        yield* original.join
        yield* until(kernel, 'duplicate', 3)
        const saved = yield* revisionOf(kernel, 'duplicate', 'count')
        // The original sent its change, so its entry went with it: nothing of it is left to take over once that page is gone.
        yield* a.close
        yield* b.shows({ count: 3, other: 1 })
        assert.deepStrictEqual(
          original.sent.map(input => input.write.client),
          [writer],
          'the original sent its change once',
        )
        assert.strictEqual(copy.sent.length, 1, 'the duplicate sent its own change only')
        assert.strictEqual(yield* revisionOf(kernel, 'duplicate', 'count'), saved, 'the change was saved once')
      }),
    ),
  )

  it.effect('keeps one entry per writer, so two live tabs of one panel never overwrite each other', () =>
    run(
      Effect.gen(function* () {
        const { locks } = yield* browser
        locks(true)
        const kernel = yield* makeKernelWithBus([sharedPanelsPlugin(), counterPlugin])
        const one = yield* makeDevice(kernel)
        const a = yield* open(one, 'per-writer')
        yield* a.shows({})
        yield* one.cut
        yield* a.set('count', 3)
        yield* a.reads(keptWords)

        // A second tab of the same person: it finds the first one's writer held, and keeps its own change beside it.
        const two = yield* makeDevice(kernel)
        const b = yield* open(two, 'per-writer')
        yield* b.shows({})
        yield* two.cut
        yield* b.set('other', 1)
        yield* b.reads(keptWords)

        const scope = scopeOf(one.client.participant)
        const name = nameOf('per-writer')
        const kept = keptPanels.read(scope).filter(each => each.id.startsWith(`${name} `))
        assert.deepStrictEqual(
          kept.map(each => each.id),
          kept.map(each => `${name} ${each.body.writer}`),
          'each entry is named after its writer',
        )
        assert.strictEqual(new Set(kept.map(each => each.body.writer)).size, 2, 'one entry per writer, none overwritten')
        assert.strictEqual(KeptChanges.count(), 2, 'signing out counts both tabs’ changes')
      }),
    ),
  )

  it.effect('is saved after a reload whose earlier page lets go of its writer late', () =>
    run(
      Effect.gen(function* () {
        const { items, locks } = yield* browser
        const kernel = yield* makeKernelWithBus([sharedPanelsPlugin(), counterPlugin])
        const before = yield* makeDevice(kernel)
        const a = yield* open(before, 'late')
        yield* a.shows({})
        yield* before.cut
        yield* a.set('count', 3)
        yield* a.reads(keptWords)
        // The page before the reload still holds its writer when the next one loads.
        const { writer, lock, writers } = keptEntry(before, 'late')
        locks(true)
        const letGo = yield* holding(lock)

        const after = yield* makeDevice(kernel)
        const b = yield* open(after, 'late')
        yield* b.shows({})
        yield* holdsAnother(writers, lock)
        assert.strictEqual(KeptChanges.count(), 1, 'the change waits aside, and signing out still counts it')
        assert.deepStrictEqual(after.sent, [], 'nothing is sent while the earlier page holds its writer')
        yield* letGo
        yield* until(kernel, 'late', 3)
        yield* b.shows({ count: 3 })
        assert.notStrictEqual(after.sent[0]?.write.client, writer, 'sent by the new page as its own writer')
        assert.strictEqual(items.size, 0, 'nothing is left kept')
      }),
    ),
  )

  it.effect('is deleted when the person signs out, and nothing more is kept for them', () =>
    run(
      Effect.gen(function* () {
        const { items } = yield* browser
        const kernel = yield* makeKernelWithBus([sharedPanelsPlugin(), counterPlugin])
        const device = yield* makeDevice(kernel)
        const a = yield* open(device, 'signed-out')
        yield* a.shows({})
        yield* device.cut
        yield* a.set('count', 3)
        yield* a.reads(keptWords)
        assert.strictEqual(items.size, 1)

        yield* KeptChanges.forget(device.client.participant)
        assert.strictEqual(KeptChanges.count(), 0)
        yield* a.set('count', 4)
        yield* a.reads(openWords)
        assert.deepStrictEqual(keptIn(items), [])
      }),
    ),
  )

  it.effect('keeps nothing once another page of this browser signs the person out', () =>
    run(
      Effect.gen(function* () {
        const { items } = yield* browser
        // The sign-out of the test before it was another browser's: this one starts with the person signed in.
        signedOut.clear()
        const kernel = yield* makeKernelWithBus([sharedPanelsPlugin(), counterPlugin])
        const device = yield* makeDevice(kernel)
        const view = yield* open(device, 'cleared-elsewhere')
        yield* view.shows({})
        yield* device.cut
        yield* view.set('count', 3)
        yield* view.reads(keptWords)
        assert.deepStrictEqual(keptIn(items).length, 1, 'the change is kept')

        // Another page of this browser signs the person out: the entries go, and no page keeps more for them.
        yield* KeptChanges.forget(device.client.participant)
        assert.deepStrictEqual(keptIn(items), [], 'the entry goes with the sign-out')
        // A page that was not open when it went out reads the browser, not its own memory.
        signedOut.delete(scopeOf(device.client.participant))
        yield* view.set('other', 1)
        yield* view.reads(openWords)
        assert.deepStrictEqual(keptIn(items), [], 'nothing is kept after the sign-out')
        assert.strictEqual(KeptChanges.count(), 0)

        // The person signs in again: this browser keeps their changes again.
        yield* KeptChanges.signedIn(device.client.participant)
        yield* view.set('third', 1)
        yield* view.reads(keptWords)
        assert.deepStrictEqual(keptIn(items).length, 1, 'the change is kept again')
      }),
    ),
  )
})

describe('a page that cannot keep changes', () => {
  // happy-dom gives `navigator.locks` as null, a page over plain http has none, and a browser may refuse storage.
  for (const [page, setUp] of [
    ['whose navigator.locks is null', () => Object.defineProperty(globalThis, 'navigator', { value: { locks: null }, configurable: true })],
    [
      'whose storage throws',
      () =>
        Object.defineProperty(globalThis, 'localStorage', {
          get: () => {
            throw new Error('refused')
          },
          configurable: true,
        }),
    ],
  ] as const) {
    it.effect(`still saves a change, on a page ${page}`, () =>
      run(
        Effect.gen(function* () {
          yield* browser
          setUp()
          const kernel = yield* makeKernelWithBus([sharedPanelsPlugin(), counterPlugin])
          const device = yield* makeDevice(kernel)
          const a = yield* open(device, 'unkept')
          yield* a.shows({})
          yield* a.set('count', 5)
          yield* until(kernel, 'unkept', 5)
        }),
      ),
    )
  }
})
