import { settingKindKey } from '@notrecode/runtime-contracts/settings'
import { Schema } from 'effect'
import { KeyBindingList } from './contracts.ts'

/** The plugin configuration (`plugins.builtin.shortcuts.config`). */
export const ShortcutsOptions = Schema.Struct({
  bindings: Schema.optionalKey(KeyBindingList).annotate({
    description:
      'The shortcuts: each one key stroke that runs a page command. One list, kept in the installation or its active profile and the same for everyone who uses it; in an installation with an organization, an owner or admin of it sets them.',
    [settingKindKey]: 'shortcuts',
    default: [],
  }),
})
export type ShortcutsOptions = typeof ShortcutsOptions.Type
