import type { HistoryEntry } from '@notrecode/plugin-host/contracts'

/**
 * A plugin file's recorded versions as Settings and the plugin panel read them from `plugins.history`: which file a
 * plugin loads from, its versions newest first, what a revert also rewrites, and the words for each. One module both
 * views import, so the two never disagree on which version is which.
 */

/** `installation/greeter.plugin.ts`: a file key's last two parts. */
const fileName = (file: string) => file.split('/').slice(-2).join('/')

/** What a recorded version is doing: the one serving, one it superseded, one that never served, one reverted away from. */
const versionWords = {
  active: 'live',
  good: 'superseded',
  rejected: 'rejected',
  reverted: 'reverted',
} satisfies Readonly<Record<HistoryEntry['status'], string>>

/**
 * The hash a plugin file version carries in the plugin's own version: the host stamps `<declared>+<content hash>` on
 * every version it loads, twelve characters of it (`plugin-host.ts`). It is what names the file a plugin loads from,
 * since neither `plugins.list` nor `plugins.info` reports a hot plugin's file.
 */
const identityOf = (version: string | null): string => {
  const stamped = version === null ? undefined : version.split('+')[1]
  return stamped === undefined || stamped.length < 12 ? '' : stamped
}

/** The file a plugin loads from: in the entry that recorded its content hash, the key whose own or import hash starts with it. */
const fileOfPlugin = (entries: ReadonlyArray<HistoryEntry>, version: string | null): string => {
  const identity = identityOf(version)
  if (identity === '') return ''
  for (const entry of entries) {
    for (const [file, hash] of Object.entries(entry.files)) {
      if (hash.startsWith(identity) || (entry.imports?.[file] ?? '').startsWith(identity)) return file
    }
  }
  return ''
}

/**
 * What one entry served of a file: its import graph's hash where the host follows imports, so a helper file's edit is a
 * version of its own, else the file's content hash.
 */
const versionIn = (entry: HistoryEntry, file: string): string | undefined => entry.imports?.[file] ?? entry.files[file]

/**
 * The versions of one plugin: the history entries that recorded its file, one per version hash, newest first. An entry
 * that repeats a content the history already holds is the same version served again, so the newest attempt names it —
 * and it is the live one when that attempt serves.
 */
const versionsOf = (entries: ReadonlyArray<HistoryEntry>, file: string): ReadonlyArray<HistoryEntry> => {
  const byContent = new Map<string, HistoryEntry>()
  for (const entry of entries) {
    const content = versionIn(entry, file)
    if (content === undefined) continue
    const known = byContent.get(content)
    if (known === undefined || known.id < entry.id) byContent.set(content, entry)
  }
  return [...byContent.values()].sort((a, b) => b.id - a.id)
}

/**
 * The plugin files a revert writes besides this plugin's own: `pluginsRevert({ restoreFiles: true })` restores the
 * entry's whole recorded file set, so another plugin's later edit is overwritten (`restored`) and a plugin added since
 * loses its file on disk (`removed`) (`packages/plugin-host/src/plugin-host.ts`, `revertNow`). Empty when the entry and
 * what serves now differ on this plugin's file alone. The serving set is the entry the history marks `active`: that is
 * what the last load wrote to disk, and the page reads no other view of the directory. A plugin whose own file is
 * the same changes too when a helper file it shares is written back (`shared`).
 */
const revertScope = (entries: ReadonlyArray<HistoryEntry>, own: string, entry: HistoryEntry) => {
  const serving = entries.find(other => other.status === 'active')
  if (serving === undefined) return { restored: [], shared: [], removed: [] }
  return {
    restored: Object.entries(entry.files)
      .filter(([file, hash]) => file !== own && serving.files[file] !== hash)
      .map(([file]) => fileName(file)),
    shared: Object.keys(entry.files)
      .filter(file => file !== own && serving.files[file] === entry.files[file] && versionIn(serving, file) !== versionIn(entry, file))
      .map(file => fileName(file)),
    removed: Object.keys(serving.files)
      .filter(file => file !== own && entry.files[file] === undefined)
      .map(file => fileName(file)),
  }
}

/** `a`, `b` and `c`. */
const namesList = (files: ReadonlyArray<string>): string => (files.length < 2 ? (files[0] ?? '') : `${files.slice(0, -1).join(', ')} and ${files.at(-1) ?? ''}`)

/** The sentence the revert confirm adds when it also changes another plugin: ` That also restores a and removes b.` */
const revertScopeText = (entries: ReadonlyArray<HistoryEntry>, own: string, entry: HistoryEntry): string => {
  const { restored, shared, removed } = revertScope(entries, own, entry)
  const parts = [
    ...(restored.length === 0 ? [] : [`also restores ${namesList(restored)}`]),
    ...(shared.length === 0 ? [] : [`also changes ${namesList(shared)} through the helper files written back`]),
    ...(removed.length === 0 ? [] : [`removes ${namesList(removed)}`]),
  ]
  return parts.length === 0 ? '' : ` That ${parts.join(' and ')}.`
}

/** When a version was tried, in the minute it loaded: `2026-11-29 08:04`. */
const whenText = (at: number) => new Date(at).toISOString().slice(0, 16).replace('T', ' ')

export class PluginVersions {
  static readonly fileName = fileName
  static readonly versionWords = versionWords
  static readonly fileOfPlugin = fileOfPlugin
  static readonly versionIn = versionIn
  static readonly versionsOf = versionsOf
  static readonly revertScopeText = revertScopeText
  static readonly whenText = whenText
}
