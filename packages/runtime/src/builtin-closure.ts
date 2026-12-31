import type { BuiltinPlugin } from './builtins.ts'
import { type BuiltinSwitches, isBuiltinEnabled } from './builtin-enabled.ts'
import { requiredPlugins } from './manifest.ts'

/**
 * `ids` closed over `requires.plugins`, transitively: a built-in that is on turns on the built-ins it requires. A
 * requirement the person switched off by hand (`enabled: false`) is not turned on behind their back: the entry that
 * requires it stays in the set and reports the gap (`failed`, with the `plugins enable` command). Requirements this
 * build does not ship are skipped here; the requiring plugin reports them as missing.
 */
export const closeOverRequirements = (
  entries: ReadonlyArray<Pick<BuiltinPlugin, 'id' | 'manifest'>>,
  ids: Iterable<string>,
  switches: BuiltinSwitches,
): Set<string> => {
  const byId = new Map(entries.map(entry => [entry.id, entry]))
  const closed = new Set(ids)
  const pending = [...closed]
  while (pending.length > 0) {
    const entry = byId.get(pending.pop() ?? '')
    if (entry === undefined) continue
    for (const required of requiredPlugins(entry.manifest ?? {})) {
      if (!byId.has(required.id) || closed.has(required.id)) continue
      if (switches.builtin[required.id]?.enabled === false) continue
      closed.add(required.id)
      pending.push(required.id)
    }
  }
  return closed
}

/**
 * The built-ins a person has on under `config`: each entry's own switch (`isBuiltinEnabled`), closed over what they
 * require. The one answer to "is this built-in on" for everything that lists or gates them (`configured`); the boot
 * reads the same closure and then drops an entry whose requirement is missing (`enabledBuiltinIds`).
 */
export const requestedBuiltinIds = (
  entries: ReadonlyArray<BuiltinPlugin>,
  config: { readonly plugins: BuiltinSwitches; readonly sharing?: boolean },
): ReadonlySet<string> =>
  closeOverRequirements(
    entries,
    entries.filter(entry => isBuiltinEnabled(entry, config)).map(entry => entry.id),
    config.plugins,
  )
