// @vitest-environment happy-dom
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import type { EffectiveSetting } from '@notrecode/config/contracts'
import { Effect } from 'effect'
import { ConfigMessage, ConfigNoDeps } from '../src/ui/settings-form.ts'

/**
 * A reloaded Settings paints "Saving to" where it stays. The form says it is reading, but never above the target row:
 * that line took 45 px (21 px of words and the column's gap) on the first frame and gave them back the moment the
 * settings arrived, so the row moved up 45 px (`load-steady.system.test.ts`, on the Settings tab and the Usage panel).
 */

const read: EffectiveSetting = {
  key: 'web.setupOpens',
  plugin: 'web',
  value: 'never',
  source: 'installation',
  default: 'never',
  hasDefault: true,
  modified: false,
  layers: [],
  apply: 'live',
  scopes: ['installation'],
  secret: false,
  description: '',
  note: null,
}

/** The column's children that take room: a `hidden` one stands in the DOM and in no flow. */
const room = (node: Locator.Node): ReadonlyArray<string | undefined> =>
  (node.children ?? []).filter(child => child.tag !== undefined && child.attrs?.['hidden'] === undefined).map(child => child.attrs?.['id'])

describe('Settings › General: the line that says it is reading', () => {
  it.effect('sits under the target row, so the target takes its final place on the first frame', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ConfigNoDeps, { plugin: '', query: '', modifiedOnly: false })
      const column = s.get(Locator.attr('id', 'config'))
      assert.deepStrictEqual(room(column).slice(0, 2), ['config-target', 'config-wait'], 'the target first, the words it waits for under it')
      s.expect(Locator.attr('id', 'config-wait')).toHaveText('Reading settings…')
      // The count keeps its own line in the DOM, with no room while there is nothing to count: the search says how many
      // matched, and General names none (DSH's General).
      s.expect(Locator.attr('id', 'config-count')).toHaveAttribute('hidden')
      s.expect(Locator.attr('id', 'config-count')).toHaveText('')
    }),
  )

  it.effect('goes away when the settings arrive, taking nothing above it with it', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ConfigNoDeps, { plugin: '', query: '', modifiedOnly: false })
      s.subscription('config:0', ConfigMessage.Loaded({ plugins: [], settings: [read], themes: [] }))
      s.expect(Locator.attr('id', 'config-wait')).toBeAbsent()
      assert.deepStrictEqual(room(s.get(Locator.attr('id', 'config')))[0], 'config-target', 'the target stands where it stood while reading')
    }),
  )
})
