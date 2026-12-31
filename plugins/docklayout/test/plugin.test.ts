import { assert, describe, it } from '@effect/vitest'
import { makeKernel } from '@notrecode/kernel/kernel'
import { Effect, Exit, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import { TestClock } from 'effect/testing'
import {
  layoutGet,
  layoutReset,
  layoutSet,
  layoutPresetsGet,
  layoutPresetsList,
  layoutPresetsRemove,
  layoutPresetsSave,
} from '@notrecode/runtime-contracts/layout-operations'
import { emptyLayout, LayoutDocument, Layouts } from '@notrecode/runtime-contracts/layout'
import { layoutPlugin } from '../src/plugin.ts'
import { exposureBase, services } from './harness.ts'

const twoColumns = (): LayoutDocument => {
  const opened = Layouts.openPanel(Layouts.openPanel(emptyLayout, { kind: 'notes' }), { kind: 'notes', params: { topic: 'b' } })
  return { version: 2, layout: Layouts.movePanel(opened, { panel: 'p2', to: { _tag: 'Edge', group: 'g1', edge: 'right' } }), states: { p0: { text: 'hello' } } }
}

describe('layout plugin', () => {
  it.effect('saves a layout per device, migrates on read, resets on request', () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(1_000)
      const kernel = yield* makeKernel([exposureBase, layoutPlugin()])
      assert.deepStrictEqual(yield* kernel.invoke(layoutGet, { device: 'laptop' }), { document: null, updatedAt: null, revision: 0, saveId: null })
      const document = twoColumns()
      assert.deepStrictEqual(yield* kernel.invoke(layoutSet, { device: 'laptop', document }), { updatedAt: 1_000, revision: 1, applied: true })
      assert.deepStrictEqual(yield* kernel.invoke(layoutGet, { device: 'laptop' }), { document, updatedAt: 1_000, revision: 1, saveId: null })
      assert.deepStrictEqual(
        yield* kernel.invoke(layoutGet, { device: 'phone' }),
        { document: null, updatedAt: null, revision: 0, saveId: null },
        'layouts are per device',
      )

      const refused = yield* Effect.exit(
        kernel.invoke(layoutSet, { device: 'laptop', document: { ...document, layout: { ...document.layout, active: 'g9' } } }),
      )
      assert.isTrue(Exit.isFailure(refused), 'an invalid tree is refused at the boundary')
      assert.deepStrictEqual((yield* kernel.invoke(layoutGet, { device: 'laptop' })).document, document, 'the stored layout is kept')

      assert.deepStrictEqual(yield* kernel.invoke(layoutReset, { device: 'laptop', confirm: true }), { removed: true })
      assert.deepStrictEqual(yield* kernel.invoke(layoutReset, { device: 'laptop', confirm: true }), { removed: false })
    }).pipe(Effect.provide(services)),
  )

  it.effect('applies a save made on the stored revision only, and a load answers the id of the save that wrote it', () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(2_000)
      const kernel = yield* makeKernel([exposureBase, layoutPlugin()])
      const first = twoColumns()
      const second: LayoutDocument = { version: 2, layout: Layouts.openPanel(emptyLayout, { kind: 'usage' }), states: {} }
      const third: LayoutDocument = { version: 2, layout: Layouts.openPanel(emptyLayout, { kind: 'traces' }), states: {} }
      // Two tabs of one device both loaded revision 0, with nothing stored yet.
      assert.deepStrictEqual(yield* kernel.invoke(layoutSet, { device: 'laptop', document: first, saveId: 'tab-a-1', base: 0 }), {
        updatedAt: 2_000,
        revision: 1,
        applied: true,
      })
      assert.deepStrictEqual(yield* kernel.invoke(layoutGet, { device: 'laptop' }), { document: first, updatedAt: 2_000, revision: 1, saveId: 'tab-a-1' })

      yield* TestClock.setTime(3_000)
      assert.deepStrictEqual(
        yield* kernel.invoke(layoutSet, { device: 'laptop', document: second, saveId: 'tab-b-1', base: 0 }),
        { updatedAt: 2_000, revision: 1, applied: false },
        'a save made on revision 0 is not applied over revision 1: the stored layout stands',
      )
      assert.deepStrictEqual(yield* kernel.invoke(layoutGet, { device: 'laptop' }), { document: first, updatedAt: 2_000, revision: 1, saveId: 'tab-a-1' })

      assert.deepStrictEqual(yield* kernel.invoke(layoutSet, { device: 'laptop', document: second, saveId: 'tab-b-2', base: 1 }), {
        updatedAt: 3_000,
        revision: 2,
        applied: true,
      })
      // A save that names no base (the CLI, an agent) replaces whatever is stored, and moves the revision on all the same.
      assert.deepStrictEqual(yield* kernel.invoke(layoutSet, { device: 'laptop', document: third }), { updatedAt: 3_000, revision: 3, applied: true })
      assert.deepStrictEqual(yield* kernel.invoke(layoutGet, { device: 'laptop' }), { document: third, updatedAt: 3_000, revision: 3, saveId: null })
    }).pipe(Effect.provide(services)),
  )

  it.effect('carries layouts and presets saved under the former @notrecode/layout tables over', () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      const text = JSON.stringify(Schema.encodeSync(LayoutDocument)(twoColumns()))
      yield* sql`CREATE TABLE layout_documents (device TEXT PRIMARY KEY, document TEXT NOT NULL, updated_at INTEGER NOT NULL)`
      yield* sql`CREATE TABLE layout_presets (name TEXT PRIMARY KEY, document TEXT NOT NULL, updated_at INTEGER NOT NULL)`
      yield* sql`INSERT INTO layout_documents (device, document, updated_at) VALUES ('laptop', ${text}, 5)`
      yield* sql`INSERT INTO layout_presets (name, document, updated_at) VALUES ('Review', ${text}, 6)`
      const kernel = yield* makeKernel([exposureBase, layoutPlugin()])
      assert.deepStrictEqual(yield* kernel.invoke(layoutGet, { device: 'laptop' }), { document: twoColumns(), updatedAt: 5, revision: 0, saveId: null })
      assert.deepStrictEqual(yield* kernel.invoke(layoutPresetsList, {}), {
        presets: [{ name: 'Review', panels: 2, shape: { left: false, right: false, bottom: false, main: 2 }, updatedAt: 6 }],
      })
    }).pipe(Effect.provide(services)),
  )

  it.effect('boots without the mcp plugin: its exposure marks apply only when tools.exposed exists', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([layoutPlugin()])
      assert.deepStrictEqual(yield* kernel.invoke(layoutGet, { device: 'laptop' }), { document: null, updatedAt: null, revision: 0, saveId: null })
    }).pipe(Effect.provide(services)),
  )

  it.effect('names presets, lists them newest first, refuses a missing one with a hint', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([exposureBase, layoutPlugin()])
      yield* TestClock.setTime(10)
      yield* kernel.invoke(layoutPresetsSave, { name: 'Review', document: twoColumns() })
      yield* TestClock.setTime(20)
      yield* kernel.invoke(layoutPresetsSave, {
        name: 'Focus',
        document: { version: 2, layout: Layouts.openPanel(emptyLayout, { kind: 'thread' }), states: {} },
      })
      assert.deepStrictEqual(yield* kernel.invoke(layoutPresetsList, {}), {
        presets: [
          // Each with the small map the layouts menu draws: two columns, or one group, no dock.
          { name: 'Focus', panels: 1, shape: { left: false, right: false, bottom: false, main: 1 }, updatedAt: 20 },
          { name: 'Review', panels: 2, shape: { left: false, right: false, bottom: false, main: 2 }, updatedAt: 10 },
        ],
      })
      assert.deepStrictEqual((yield* kernel.invoke(layoutPresetsGet, { name: 'Review' })).document, twoColumns())
      assert.deepStrictEqual(yield* kernel.invoke(layoutPresetsRemove, { name: 'Review', confirm: true }), { removed: true })
      const missing = yield* Effect.flip(kernel.invoke(layoutPresetsGet, { name: 'Review' }))
      assert.strictEqual(missing._tag, 'LayoutPresetMissing')
      assert.include('hint' in missing ? missing.hint : '', 'notre docklayout presets list')
    }).pipe(Effect.provide(services)),
  )
})
