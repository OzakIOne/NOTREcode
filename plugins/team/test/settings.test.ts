import { assert, describe, it } from '@effect/vitest'
import { SettingsCatalog, withConfigBuiltin } from '@maocode/config'
import { builtinPlugins } from '@maocode/runtime'

/**
 * `mao config` and the web Settings page both render whatever `config.schema` serves, and that registry is built from
 * the runtime's built-in list. So a setting a user can switch exists exactly when the team entry is in that list: the
 * test pins the key, its default and the three scopes it is switchable at.
 */
const registry = SettingsCatalog.make({ builtins: withConfigBuiltin(builtinPlugins) })

describe('team settings visibility', () => {
  it('lists team.commitTrailers in mao config and Settings, switchable per installation, project and thread', () => {
    const team = registry.plugins.find(plugin => plugin.id === 'team')
    if (team === undefined) return assert.fail('the team built-in carries settings')
    assert.include(
      team.settings.map(setting => setting.key),
      'team.commitTrailers',
    )
    const setting = registry.byKey.get('team.commitTrailers')?.info
    assert.deepInclude(setting, {
      plugin: 'team',
      path: ['plugins', 'builtin', 'team', 'config', 'commitTrailers'],
      scopes: ['installation', 'project', 'thread'],
      apply: 'live',
      secret: false,
      hasDefault: true,
      default: true,
    })
    assert.strictEqual(setting?.jsonSchema['type'], 'boolean')
    // The off switch has to be discoverable from the setting itself, not only from a README.
    assert.include(setting?.description, 'NOTRECODE_NO_TRAILERS=1')
  })
})
