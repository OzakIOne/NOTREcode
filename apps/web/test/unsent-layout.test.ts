import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { kernelStore, type Invoke } from '@notrecode/docklayout'
import { layoutPlugin } from '@notrecode/docklayout/plugin'
import { makeKernel } from '@notrecode/kernel/kernel'
import type { KernelShape } from '@notrecode/kernel/kernel-service'
import { emptyLayout, type LayoutDocument, Layouts } from '@notrecode/runtime-contracts/layout'
import { layoutGet, layoutSet } from '@notrecode/runtime-contracts/layout-operations'
import { temporaryDatabase } from '@notrecode/web-testing/database'
import { Effect, Layer, Schema } from 'effect'
import { type TabStorage, UnsentLayout } from '../src/web/shell/unsent-layout.ts'

/**
 * pgsvhdn3: a layout change made less than 400 ms before a reload or a tab close was lost, because the page saves 400 ms
 * after the last change. These tabs run over the real `docklayout.*` operations on a scratch database; no clock runs at
 * all: "within 400 ms" is a change the layout part reported as waiting (`report`) and nothing ever saved.
 */

const services = Layer.provideMerge(temporaryDatabase('unsent-layout.db'), NodeServices.layer)

/** One tab's sessionStorage: a reload keeps it, another tab has its own. */
class TabMemory implements TabStorage {
  readonly items = new Map<string, string>()
  getItem(key: string) {
    return this.items.get(key) ?? null
  }
  setItem(key: string, value: string) {
    this.items.set(key, value)
  }
  removeItem(key: string) {
    this.items.delete(key)
  }
}

const one = (kind: string): LayoutDocument => ({ version: 2, layout: Layouts.openPanel(emptyLayout, { kind }), states: {} })

const device = 'desk'
const key = UnsentLayout.keyOf({ participant: 'owner', device })
const SetInput = Schema.fromJsonString(layoutSet.input)

/**
 * A page of one tab: its kernel store over `kernel`, its copy in `storage`. Keepalive requests are held in `sent`: the test
 * delivers them (`deliver`) or not, as a request that reached the server or one the closing tab lost.
 */
const page = (kernel: KernelShape, storage: TabStorage) => {
  const invoke: Invoke = (operation, input) => kernel.invoke(operation, input).pipe(Effect.orDie)
  const sent: Array<string> = []
  const tab = UnsentLayout.over({ store: kernelStore({ device, invoke }), key, device, storage, keepalive: call => void sent.push(call.body) })
  const deliver = Effect.forEach(sent, body => Effect.flatMap(Schema.decodeUnknownEffect(SetInput)(body), input => kernel.invoke(layoutSet, input)), {
    discard: true,
  }).pipe(Effect.orDie)
  return { tab, sent, deliver }
}

/** The change the layout part reports as waiting for its save (`LayoutPartOptions.unsent`). */
const waiting = (revision: number, document: LayoutDocument) => ({ revision, document: () => document })

const stored = (kernel: KernelShape) => kernel.invoke(layoutGet, { device }).pipe(Effect.orDie)

describe('web: a layout change made just before the tab goes', () => {
  it.effect('a change made within the save delay survives a reload whose keepalive request was lost', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([layoutPlugin()])
      const storage = new TabMemory()
      const before = page(kernel, storage)
      assert.isNull(yield* before.tab.store.load)
      before.tab.report(waiting(1, one('usage')))
      before.tab.closing()
      assert.strictEqual(before.sent.length, 1, 'the waiting change left as a keepalive request')
      assert.isNull((yield* stored(kernel)).document, 'the request never arrived')

      const after = page(kernel, storage)
      assert.deepStrictEqual(yield* after.tab.store.load, one('usage'), 'the reloaded page draws the change')
      assert.deepStrictEqual((yield* stored(kernel)).document, one('usage'), 'and the load sent the copy this tab kept')
      assert.strictEqual(storage.items.size, 0, 'the copy is settled')
    }).pipe(Effect.provide(services)),
  )

  it.effect('a keepalive request that arrived is found by its save id and not written again', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([layoutPlugin()])
      const storage = new TabMemory()
      const before = page(kernel, storage)
      yield* before.tab.store.load
      before.tab.report(waiting(1, one('usage')))
      before.tab.closing()
      yield* before.deliver
      assert.strictEqual((yield* stored(kernel)).revision, 1)

      const after = page(kernel, storage)
      assert.deepStrictEqual(yield* after.tab.store.load, one('usage'))
      assert.strictEqual((yield* stored(kernel)).revision, 1, 'the load found its own save and wrote nothing')
      assert.strictEqual(storage.items.size, 0)
    }).pipe(Effect.provide(services)),
  )

  it.effect('the change goes over the socket as the tab hides, and the timer’s own save of it is not sent twice', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([layoutPlugin()])
      const storage = new TabMemory()
      const { tab, sent } = page(kernel, storage)
      yield* tab.store.load
      tab.report(waiting(1, one('usage')))
      yield* tab.hidden
      const flushed = yield* stored(kernel)
      assert.deepStrictEqual([flushed.document, flushed.revision], [one('usage'), 1], 'the hidden tab sent its change at once')
      assert.strictEqual(storage.items.size, 0, 'the server answered, so the copy is gone')

      assert.isUndefined(yield* tab.store.save(one('usage')), 'the save the delay brings answers with the flush')
      assert.strictEqual((yield* stored(kernel)).revision, 1, 'nothing was written twice')
      tab.closing()
      assert.strictEqual(sent.length, 0, 'the page going sends nothing more: the change was answered')
    }).pipe(Effect.provide(services)),
  )

  it.effect('two tabs of one device diverge: the layout the server took stands over the other tab’s save', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([layoutPlugin()])
      const a = page(kernel, new TabMemory())
      const b = page(kernel, new TabMemory())
      yield* a.tab.store.load
      yield* b.tab.store.load

      assert.isUndefined(yield* a.tab.store.save(one('usage')))
      assert.deepStrictEqual(
        yield* b.tab.store.save(one('traces')),
        { _tag: 'ServerLayoutStands', document: one('usage') },
        'the tab that read the older layout is told what stands',
      )
      assert.deepStrictEqual((yield* stored(kernel)).document, one('usage'), 'and its save was not applied')

      assert.isUndefined(yield* b.tab.store.save(one('notes')), 'a change it makes after that goes on the stored layout')
      const now = yield* stored(kernel)
      assert.deepStrictEqual([now.document, now.revision], [one('notes'), 2])
    }).pipe(Effect.provide(services)),
  )

  it.effect('a copy kept by a closing tab yields to the layout another tab saved since', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([layoutPlugin()])
      const storage = new TabMemory()
      const closing = page(kernel, storage)
      const other = page(kernel, new TabMemory())
      yield* closing.tab.store.load
      yield* other.tab.store.load
      closing.tab.report(waiting(1, one('usage')))
      closing.tab.closing()
      yield* other.tab.store.save(one('traces'))

      const after = page(kernel, storage)
      assert.deepStrictEqual(yield* after.tab.store.load, one('traces'), 'the server’s layout is what the reload draws')
      const now = yield* stored(kernel)
      assert.deepStrictEqual([now.document, now.revision], [one('traces'), 1], 'the old copy wrote nothing')
      assert.strictEqual(storage.items.size, 0, 'and it is dropped')
    }).pipe(Effect.provide(services)),
  )

  it.effect('a kept copy that is not a layout any more is dropped, and the stored layout loads', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([layoutPlugin()])
      yield* kernel.invoke(layoutSet, { device, document: one('usage') }).pipe(Effect.orDie)
      const storage = new TabMemory()
      storage.setItem(key, JSON.stringify({ saveId: 'x', base: 1, document: { version: 2, layout: { root: 'nonsense' } } }))
      const { tab } = page(kernel, storage)
      assert.deepStrictEqual(yield* tab.store.load, one('usage'))
      assert.strictEqual((yield* stored(kernel)).revision, 1, 'nothing was sent')
      assert.strictEqual(storage.items.size, 0, 'and the copy is gone')
    }).pipe(Effect.provide(services)),
  )
})
