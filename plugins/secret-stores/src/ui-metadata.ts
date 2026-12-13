import { secretReferenceFormat } from '@notrecode/runtime-contracts/secret-reference'
import type { UiContribution } from '@notrecode/runtime-contracts/ui'

/** Settings › Secrets: the browser over `secrets.list`, with reveal, copy, store and remove beside each alias. */
export const secretsSettings = {
  _tag: 'SettingsSection',
  plugin: 'secret-stores',
  id: 'secrets.settings',
  title: 'Secrets',
  group: 'harness',
  category: 'models',
  keywords: 'api keys env variables credentials',
  icon: 'key',
  source: { _tag: 'Island', module: '@notrecode/secret-stores/ui/secrets' },
} satisfies UiContribution

/**
 * Every `secret:ALIAS` field of any plugin's settings (Schema format `secret-ref`) draws with this picker: Set or Missing,
 * pick an alias, or store a new one. With `secrets.list` not served the field falls back to the form's own control for
 * the format (a plain `secret:` box).
 */
export const secretReferenceControl = {
  _tag: 'SettingControl',
  plugin: 'secret-stores',
  id: 'secrets.reference',
  kind: secretReferenceFormat,
  title: 'Secret',
  requires: ['secrets.list'],
  source: { _tag: 'Island', module: '@notrecode/secret-stores/ui/secret-picker' },
} satisfies UiContribution
