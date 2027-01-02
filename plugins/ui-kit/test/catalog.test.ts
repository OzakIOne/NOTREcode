import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { makeKernel } from '@notrecode/kernel/kernel'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { Effect, Schema } from 'effect'
import { KitCatalogs } from '../src/catalog.ts'
import { kitCatalog } from '../src/contracts.ts'
import { uiKitPlugin } from '../src/index.ts'

/** The layout package's seam as a fixture: `ui.contributions` with no contribution of its own. */
const uiContributions = defineOperation({
  id: 'ui.contributions',
  kind: 'query',
  input: Schema.Struct({ slot: Schema.optionalKey(Schema.String) }),
  output: Schema.Array(Schema.Unknown),
})

const uiSeam = definePlugin({
  id: 'ui-seam-fixture',
  version: '1.0.0',
  operations: [uiContributions],
  setup: Effect.succeed([contribute(uiContributions).impl({ name: 'empty', strength: 'default', run: () => Effect.succeed([]) })]),
})

const PanelKind = Schema.Struct({
  _tag: Schema.Literal('PanelKind'),
  plugin: Schema.String,
  id: Schema.String,
  multiple: Schema.optionalKey(Schema.Boolean),
  source: Schema.Struct({ _tag: Schema.String, module: Schema.optionalKey(Schema.String) }),
})

describe('kit.catalog', () => {
  it.effect('lists every declared component with its examples and every preset token, painted per theme', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([uiKitPlugin()])
      const catalog = yield* kernel.invoke(kitCatalog, {})
      assert.deepStrictEqual(catalog.failures, [])
      const button = catalog.components.find(component => component.id === 'button')
      assert.strictEqual(button?.declaredBy, '@notrecode/web-plugin/kit-entries')
      assert.includeMembers(button?.examples.map(example => example.id) ?? [], ['primary', 'disabled', 'loading', 'sizes'])
      const radii = catalog.tokens.find(group => group.id === 'radii')
      assert.deepStrictEqual(
        radii?.tokens.find(token => token.name === 'md'),
        { name: 'md', variable: '--notre-radius-md', value: '4px', paints: [] },
      )
      const fg = catalog.tokens.find(group => group.id === 'semantic')?.tokens.find(token => token.name === 'fg')
      assert.deepStrictEqual(
        fg?.paints.map(paint => paint.theme),
        catalog.themes,
      )
      assert.match(fg?.paints[0]?.light ?? '', /^#[0-9a-f]{6}$/iu)
      assert.notStrictEqual(fg?.paints[0]?.light, fg?.paints[0]?.dark)
      assert.strictEqual(catalog.tokens[0]?.id, 'semantic')
    }),
  )

  it.effect('a query keeps the components and tokens holding every word', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([uiKitPlugin()])
      const found = yield* kernel.invoke(kitCatalog, { query: 'radius md' })
      assert.deepStrictEqual(found.components, [])
      assert.deepStrictEqual(
        found.tokens.map(group => [group.id, group.tokens.map(token => token.name)]),
        [['radii', ['md']]],
      )
      const dialogs = yield* kernel.invoke(kitCatalog, { query: 'DIALOG' })
      assert.deepStrictEqual(
        dialogs.components.map(component => component.id),
        ['alert-dialog', 'cloud-sheet', 'dialog', 'dialog-chrome', 'thread-picker'],
      )
    }),
  )

  it.effect('a kit source that fails to load is reported and the others still list', () =>
    Effect.gen(function* () {
      const loaded = yield* KitCatalogs.load({
        '@example/broken/kit-entries': () => Promise.reject(new Error('Cannot find module')),
        '@notrecode/web-plugin/kit-entries': () => import('@notrecode/web-plugin/kit-entries'),
      })
      const catalog = KitCatalogs.of(loaded)
      assert.deepStrictEqual(catalog.failures, [{ source: '@example/broken/kit-entries', message: 'Cannot find module' }])
      assert.isTrue(catalog.components.some(component => component.id === 'button'))
    }),
  )

  it.effect('the plugin contributes one multi-instance panel kind drawn by its own island', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([uiKitPlugin(), uiSeam])
      const entries = yield* kernel.invoke(uiContributions, {})
      const panels = entries.flatMap(entry => {
        const decoded = Schema.decodeUnknownOption(PanelKind)(entry)
        return decoded._tag === 'Some' && decoded.value.plugin === 'ui-kit' ? [decoded.value] : []
      })
      assert.deepStrictEqual(
        panels.map(panel => [panel.id, panel.multiple, panel.source.module]),
        [['ui-kit', true, '@notrecode/ui-kit/ui/kit']],
      )
    }),
  )
})
