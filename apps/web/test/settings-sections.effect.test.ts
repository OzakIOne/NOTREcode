import { assert, describe, it } from '@effect/vitest'
import { Effect, Stream } from 'effect'
import { SettingsSectionsMessage as SettingsSectionsPartMessage } from '@notrecode/web-plugin/settings-sections-part'
import { pageSettingsUrl, pageSettingsUrlDefaults } from '@notrecode/web-plugin/page-settings-url'
import { SettingsSectionsPart } from '@notrecode/config/web/settings-sections-part'

/**
 * The shell's own Settings state (`settings-sections-part.ts`): the search narrows the list, and a section picked from
 * that narrowed list stays inside those results, so the query is still in the box afterwards.
 */
describe('web: Settings search and a picked section', () => {
  it('an address that names a setting opens its section on a phone, and one that names a section or a search opens the list', () => {
    const opensSection = (address: { readonly settings: string; readonly configQ: string }) => {
      const restore = pageSettingsUrl.provide({
        read: () => ({ ...pageSettingsUrlDefaults, ...address }),
        write: () => undefined,
        patch: () => undefined,
        changes: Stream.empty,
      })
      const { pushed } = SettingsSectionsPart.init()
      restore()
      return pushed
    }
    assert.isTrue(opensSection({ settings: 'config:tools', configQ: 'tools.readRoots' }))
    assert.isFalse(opensSection({ settings: 'config:tools', configQ: '' }))
    assert.isFalse(opensSection({ settings: 'config:tools', configQ: 'read' }))
    assert.isFalse(opensSection({ settings: 'general', configQ: 'tools.readRoots' }))
  })

  it.effect('a section picked while searching keeps the query and lands inside the results', () =>
    Effect.sync(() => {
      const typed = SettingsSectionsPart.update(SettingsSectionsPart.init(), SettingsSectionsPartMessage.Filtered({ value: 'webmcp' }))
      const modified = SettingsSectionsPart.update(typed.model, SettingsSectionsPartMessage.ToggledModified())
      const picked = SettingsSectionsPart.update(modified.model, SettingsSectionsPartMessage.Opened({ value: 'plugin:webmcp', push: false }))
      assert.strictEqual(picked.model.query, 'webmcp', 'the query stays in the box')
      assert.isTrue(picked.model.modified, 'and so does Modified')
      assert.strictEqual(picked.selected, 'plugin:webmcp', 'the section is the one Settings shows once the search clears')
      assert.deepStrictEqual(
        picked.commands.filter(command => command._tag === 'Effect').map(command => [command.name, command.args]),
        [['RevealSettingsSection', { section: 'plugin:webmcp' }]],
        'the results scroll to the picked section instead of the search being thrown away',
      )
    }),
  )

  it.effect('a section the results draw nothing of shows itself over them, and the next filter brings the results back', () =>
    Effect.sync(() => {
      const typed = SettingsSectionsPart.update(SettingsSectionsPart.init(), SettingsSectionsPartMessage.Filtered({ value: 'pin' }))
      const picked = SettingsSectionsPart.update(typed.model, SettingsSectionsPartMessage.Opened({ value: 'plugin:phone-lock', push: false, own: true }))
      assert.strictEqual(picked.model.query, 'pin', 'the query stays in the box')
      assert.strictEqual(picked.model.picked, 'plugin:phone-lock', 'the section shows in place of the results')
      assert.strictEqual(picked.selected, 'plugin:phone-lock')
      assert.deepStrictEqual(
        picked.commands.filter(command => command._tag === 'Effect').map(command => command.name),
        [],
        'no scroll into results that hold none of its settings',
      )
      const refined = SettingsSectionsPart.update(picked.model, SettingsSectionsPartMessage.Filtered({ value: 'pin' }))
      assert.strictEqual(refined.model.picked, '', 'typing again, or Back to the results, shows the results')
      const cleared = SettingsSectionsPart.update(
        SettingsSectionsPart.init(),
        SettingsSectionsPartMessage.Opened({ value: 'plugin:phone-lock', push: false, own: true }),
      )
      assert.strictEqual(cleared.model.picked, '', 'without a search there are no results to stand in for')
    }),
  )
})
