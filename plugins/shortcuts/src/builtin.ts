import { Schema } from 'effect'
import { KeyBindingList, type KeyBinding } from './contracts.ts'
import { ShortcutsOptions } from './plugin-options.ts'
import { strokeRefusal } from './strokes.ts'

interface WriteProblem {
  readonly field: string
  readonly message: string
  readonly hint: string
}

const decodeBindings = Schema.decodeUnknownOption(Schema.Struct({ bindings: Schema.optionalKey(KeyBindingList) }))

/** What the Schema cannot say about the stored list: unique ids, unique strokes, and strokes the page refuses. */
const writeProblems = (config: Schema.Json): ReadonlyArray<WriteProblem> => {
  const decoded = decodeBindings(config)
  if (decoded._tag === 'None') return []
  const bindings: ReadonlyArray<KeyBinding> = decoded.value.bindings ?? []
  const problems: Array<WriteProblem> = []
  const ids = new Set<string>()
  const strokes = new Set<string>()
  for (const binding of bindings) {
    if (ids.has(binding.id))
      problems.push({
        field: 'bindings',
        message: `two shortcuts share the id ${binding.id}`,
        hint: 'Give each shortcut its own id, or replace the existing one with shortcuts.set.',
      })
    ids.add(binding.id)
    for (const key of binding.keys) {
      if (strokes.has(key))
        problems.push({
          field: 'bindings',
          message: `two shortcuts use the key ${key}`,
          hint: 'Choose another key for one of them; shortcuts.check names who holds it.',
        })
      strokes.add(key)
      const refusal = strokeRefusal(key)
      if (refusal !== undefined) problems.push({ field: 'bindings', message: refusal.message, hint: refusal.hint })
    }
  }
  return problems
}

/**
 * The `shortcuts` built-in entry, as data: one list of shortcuts, kept in the installation or its active profile, the
 * same for everyone who uses it and never a project document. In an installation with an organization an owner or admin
 * of it sets the list. Off by default until S1b lets the page read the list.
 */
export const shortcutsBuiltin = {
  id: 'shortcuts',
  description:
    'Keyboard shortcuts: one list of keys that run page commands (shortcuts.list, check, set, remove), kept in the installation or its active profile and the same for everyone who uses it. An owner or admin of the organization sets it.',
  enabledByDefault: false,
  config: ShortcutsOptions,
  personSettings: ['enabled', 'bindings'],
  personAsks: {
    bindings: 'Ask the user to set it in Settings › Keyboard shortcuts, or with `notre shortcuts set`.',
  },
  liveSettings: ['bindings'],
  homeSettings: ['bindings'],
  writeProblems,
  manifest: { tags: ['ui'] as const, area: 'general' as const, name: 'Keyboard shortcuts', capabilities: { operations: ['shortcuts.*'] } },
  load: async () => {
    const { shortcutsPlugin } = await import('./plugin.ts')
    return [shortcutsPlugin()]
  },
}
