import { settingKindKey } from '@notrecode/runtime-contracts/settings'
import { Schema } from 'effect'
import { KeyBindingList } from './contracts.ts'

/** The plugin configuration (`plugins.builtin.shortcuts.config`). */
export const ShortcutsOptions = Schema.Struct({
  bindings: Schema.optionalKey(KeyBindingList).annotate({
    description: "This person's shortcuts: each one key stroke that runs a page command.",
    [settingKindKey]: 'shortcuts',
    default: [],
  }),
})
export type ShortcutsOptions = typeof ShortcutsOptions.Type
