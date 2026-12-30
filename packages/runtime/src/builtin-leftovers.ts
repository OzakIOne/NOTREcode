import type { JsonObject } from '@notrecode/runtime-contracts/services'
import { closestIds } from '@notrecode/runtime-contracts/closest-ids'
import type { BuiltinPlugin } from './builtins.ts'
import { recordAt } from './json-record.ts'

/** A file that names built-in plugin ids under `plugins.builtin`: where the id is written, and the file it is written in. */
export interface BuiltinSource {
  readonly scope: 'installation' | 'project' | 'profile'
  readonly file: string | null
  readonly ids: ReadonlyArray<string>
  /** For a profile document: its name, and whether this process applies it. A base profile's command names it with `--profile`. */
  readonly profile?: string
  readonly active?: boolean
}

/** An id a file names under `plugins.builtin` that this build does not ship. */
export interface UnknownBuiltin {
  readonly id: string
  readonly scope: BuiltinSource['scope']
  readonly file: string | null
  /** The closest id this build ships, when one is close enough to be what was meant. */
  readonly suggestion: string | undefined
  /** The command that takes the entry out of the file it is written in (a base profile's names that profile). */
  readonly unset: string
}

/** The ids one stored document names under `plugins.builtin`. */
const builtinIdsIn = (raw: JsonObject): ReadonlyArray<string> => {
  const builtin = recordAt(recordAt(raw['plugins'])?.['builtin'])
  return builtin === undefined ? [] : Object.keys(builtin)
}

/**
 * The ids the documents name under `plugins.builtin`, one source per document. Installation, project and profile files
 * all carry the same key, so a leftover id is found wherever it was written.
 */
const builtinSources = (documents: {
  readonly installation: { readonly file: string | null; readonly raw: JsonObject }
  readonly project: { readonly file: string | null; readonly raw: JsonObject } | null
  readonly profiles: ReadonlyArray<{ readonly profile: string; readonly file: string | null; readonly ids: ReadonlyArray<string> }>
  /** The profile this process applies (`null`: none). */
  readonly active: string | null
}): ReadonlyArray<BuiltinSource> => [
  { scope: 'installation', file: documents.installation.file, ids: builtinIdsIn(documents.installation.raw) },
  ...(documents.project === null ? [] : [{ scope: 'project' as const, file: documents.project.file, ids: builtinIdsIn(documents.project.raw) }]),
  ...documents.profiles.map(each => ({
    scope: 'profile' as const,
    file: each.file,
    ids: each.ids,
    profile: each.profile,
    active: each.profile === documents.active,
  })),
]

/**
 * The entries of `sources` whose id this build does not ship. One function builds these facts for the boot warning and
 * for `notre doctor`, so both name the same id, file and command.
 */
const unknownBuiltins = (options: {
  readonly builtins: ReadonlyArray<BuiltinPlugin>
  readonly sources: ReadonlyArray<BuiltinSource>
}): ReadonlyArray<UnknownBuiltin> => {
  const shipped = options.builtins.map(entry => entry.id)
  const known = new Set(shipped)
  return options.sources.flatMap(source =>
    source.ids
      .filter(id => !known.has(id))
      .map(id => ({
        id,
        scope: source.scope,
        file: source.file,
        // Strict: only a near miss is a typo. `cache` is not "meant" as `acp`.
        suggestion: closestIds(id, shipped, 1, { maxEdits: 2 })[0],
        unset: unsetCommand(id, source),
      })),
  )
}

/**
 * The command that removes one leftover id from the file it is written in. `--scope profile` writes the profile the process
 * applies, so a profile that is not the active one is named with `--profile` (the global flag: one invocation, no file edit).
 */
const unsetCommand = (id: string, source: BuiltinSource): string => {
  const key = `notre config unset plugins.builtin.${id}`
  if (source.scope !== 'profile' || source.profile === undefined || source.active === true) return `${key} --scope ${source.scope}`
  return `notre --profile ${source.profile} config unset plugins.builtin.${id} --scope profile`
}

/** The warning line for one unknown built-in id: the plugin, the file it is written in, a did-you-mean and the unset command. */
const unknownBuiltinMessage = (entry: UnknownBuiltin): string => {
  const where = entry.file === null ? entry.scope : `${entry.scope} file ${entry.file}`
  const meant = entry.suggestion === undefined ? '' : ` Did you mean ${entry.suggestion}?`
  return `plugins.builtin names ${entry.id}, a plugin this build does not have (in the ${where}).${meant} Remove it with: ${entry.unset}`
}

/** The leftover-id facts the boot warning and `notre doctor` both print. */
export class LeftoverBuiltins {
  static readonly builtinSources = builtinSources
  static readonly unknownBuiltins = unknownBuiltins
  static readonly unknownBuiltinMessage = unknownBuiltinMessage
}
