import { installationHomeOf, readFileSettings } from '@maocode/runtime-contracts/cli-settings'
import { Config, Effect, type FileSystem, Option, Path, type PlatformError, Schema } from 'effect'
import { declaredLevels } from './command-aliases.gen.ts'
import { type CommandEntry, commandGroupAlias, commandGroups, commandTable } from './command-table.ts'
import type { Generated } from './exposed/commands.ts'
import type { GeneratedCommand } from './exposed/plan.ts'
import { byCodeUnit } from './code-unit-order.ts'

/**
 * Short aliases: the one-letter spellings of command words, jj-style (`mao t l` for `mao threads list`).
 *
 * Every alias is declared data, never guessed at parse time: a hand-written command declares its own in the command
 * table (`CommandEntry.alias`), a group declares its own beside its summary (`commandGroupAliases`), and a plugin
 * declares its own on its manifest row (`PluginCliCommand.alias`), while a generated command's verb takes its first
 * letter from the operation's group (`exposed/plan.ts` derives it, only where that letter is unique among the group's
 * verbs). This module reads the one table those declarations add up to, and refuses a contradictory one loudly
 * (`CommandAliasConflict`): adding a sibling can never silently change or repoint an existing alias.
 *
 * The levels themselves are build data: `node --run regen` walks the declared paths once
 * (`tooling/regen/alias-levels.ts`) and writes them into `command-aliases.gen.ts`, which this module reads at import. A
 * boot therefore applies the letters to a table it already has instead of rebuilding it, and a plugin that declares a
 * command or a letter without regenerating is a red `regen --check`, not a table that quietly differs from the build.
 */

/** One alias: the word it abbreviates (`threads`, `threads list`), and the single letter that spells it. */
export interface CommandAlias {
  readonly path: string
  readonly alias: string
}

/** A letter that abbreviates two words at one level, or that spells a sibling's own name: the table contradicts itself. */
class CommandAliasConflict extends Schema.TaggedError<CommandAliasConflict>()('CommandAliasConflict', {
  path: Schema.String,
  alias: Schema.String,
  /** The other path (or word) that claims the same letter. */
  other: Schema.String,
  /** What is wrong, in the words of the fix. */
  reason: Schema.String,
  message: Schema.String,
  /** The one change that makes the table sound: a letter redeclared where the command itself is spelled. */
  hint: Schema.String,
}) {}

/** An alias is one lower-case letter: a jj-style shorthand, not a second name. */
const isLetter = (alias: string) => /^[a-z]$/u.test(alias)

/** One level of the tree: the words a person can type there, and the letter a few of them also answer to. */
interface Level {
  readonly words: Set<string>
  /** Word → its alias, both spellings for the same command. */
  readonly aliases: Map<string, string>
}

/** The table every reader shares: help, completion, `mao guide commands` and argv expansion. */
export interface AliasTable {
  /** Every alias the build accepted, sorted by path: what help, completion and the docs list. */
  readonly declared: ReadonlyArray<CommandAlias>
  /** The letter a canonical path answers to (`threads` → `t`), when it has one. */
  readonly of: (path: string) => string | undefined
  /** The canonical words directly under `prefix`, each with the letter it also answers to. */
  readonly children: (prefix: string) => ReadonlyArray<{ readonly word: string; readonly alias: string | undefined }>
  /**
   * `mao threads list` → `t l`: every word an alias spells out, for one command's `--help`. Absent when a level of it
   * has no alias.
   */
  readonly shorthand: (path: string) => string | undefined
  /**
   * The typed words with every alias spelled out as the command it stands for (`t l` → `threads list`). A word that is
   * no command word at its position ends the walk: the rest is that command's own arguments.
   */
  readonly expand: (words: ReadonlyArray<string>) => ReadonlyArray<string>
}

/** The last word of a path: `threads list` → `list`. */
const lastWord = (path: string) => path.slice(path.lastIndexOf(' ') + 1)

/** The path without its last word: `threads list` → `threads`, `threads` → ''. */
const parentOf = (path: string) => (path.includes(' ') ? path.slice(0, path.lastIndexOf(' ')) : '')

const conflict = (options: {
  readonly path: string
  readonly alias: string
  readonly other: string
  readonly reason: string
  readonly message: string
  readonly hint: string
}) => new CommandAliasConflict({ ...options })

/** One level of the tree as the generator writes it: the prefix, then every word there with the letter it also answers to. */
export interface AliasLevel {
  readonly prefix: string
  readonly words: ReadonlyArray<readonly [string, string | undefined]>
}

/**
 * How many times this process derived the levels from the command paths instead of reading the generated table. The
 * generator derives them once, at build time (`tooling/regen/alias-levels.ts`); a boot that derives pays again for work
 * the build already did, so the CLI's tests read this counter as the module is imported.
 */
const aliasDerivations = { count: 0 }

/**
 * The level map one set of paths and letters adds up to: what is either serialized into `command-aliases.gen.ts` or handed
 * out as a table. `seed` holds the generated table's words — a boot reads those instead of walking the paths behind them —
 * and every letter is accepted here, so a contradiction throws wherever the table is built.
 */
const levelsTable = (options: {
  readonly paths: ReadonlyArray<ReadonlyArray<string>>
  readonly seed?: ReadonlyArray<AliasLevel> | undefined
  readonly declared: ReadonlyArray<CommandAlias>
  readonly derived: ReadonlyArray<CommandAlias>
}) => {
  const levels = new Map<string, Level>()
  const level = (prefix: string) => {
    const found = levels.get(prefix)
    if (found !== undefined) return found
    const made = { words: new Set<string>(), aliases: new Map<string, string>() }
    levels.set(prefix, made)
    return made
  }
  for (const given of options.seed ?? []) {
    const here = level(given.prefix)
    for (const [word] of given.words) here.words.add(word)
  }
  for (const path of options.paths) for (let index = 0; index < path.length; index += 1) level(path.slice(0, index).join(' ')).words.add(path[index] ?? '')

  const claimed = new Map<string, string>()
  const accept = (candidate: CommandAlias) => {
    if (!isLetter(candidate.alias))
      throw conflict({
        path: candidate.path,
        alias: candidate.alias,
        other: candidate.alias,
        reason: 'an alias is one lower-case letter',
        message: `the alias "${candidate.alias}" of mao ${candidate.path} is not one lower-case letter`,
        hint: `declare \`alias\` on mao ${candidate.path} as a single lower-case letter (a jj-style shorthand, not a second name)`,
      })
    const prefix = parentOf(candidate.path)
    const word = lastWord(candidate.path)
    const here = level(prefix)
    const spelled = `${prefix} ${candidate.alias}`.trim()
    const already = here.aliases.get(word)
    if (already !== undefined && already !== candidate.alias)
      throw conflict({
        path: candidate.path,
        alias: candidate.alias,
        other: already,
        reason: `already answers to "${already}"`,
        message: `mao ${candidate.path} is declared as both "${already}" and "${candidate.alias}"`,
        hint: `keep one letter on mao ${candidate.path}: a command answers to exactly one, so drop the other declaration`,
      })
    for (const [other, alias] of here.aliases)
      if (alias === candidate.alias && other !== word)
        throw conflict({
          path: candidate.path,
          alias: candidate.alias,
          other: `${prefix} ${other}`.trim(),
          reason: 'claims the same letter as another command at that level',
          message: `mao ${candidate.alias} would mean both mao ${candidate.path} and mao ${`${prefix} ${other}`.trim()}`,
          hint: `give one of the two commands another letter, in the declaration where it is spelled (\`alias\` on that command, or its manifest row)`,
        })
    if (here.words.has(candidate.alias) && candidate.alias !== word)
      throw conflict({
        path: candidate.path,
        alias: candidate.alias,
        other: `${prefix} ${candidate.alias}`.trim(),
        reason: 'is the name of a command at that level',
        message: `mao ${candidate.alias} is mao ${spelled}, a command of its own, and cannot also abbreviate mao ${candidate.path}`,
        hint: `give mao ${candidate.path} a letter none of its siblings spell at that level`,
      })
    here.aliases.set(word, candidate.alias)
    claimed.set(candidate.path, candidate.alias)
  }
  for (const candidate of options.declared) accept(candidate)
  for (const candidate of options.derived) accept(candidate)
  return { levels, claimed }
}

/**
 * Every level the declared paths spell, with each declared letter on the word it abbreviates: the one derivation, done by
 * the generator and never by a boot. Sorted, so the file it writes is a function of the declarations alone and a change
 * to them is a diff a person reads.
 */
const levelsOf = (options: {
  readonly paths: ReadonlyArray<ReadonlyArray<string>>
  readonly declared: ReadonlyArray<CommandAlias>
}): ReadonlyArray<AliasLevel> => {
  aliasDerivations.count += 1
  const { levels } = levelsTable({ paths: options.paths, declared: options.declared, derived: [] })
  return [...levels.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([prefix, here]) => ({ prefix, words: [...here.words].sort().map(word => [word, here.aliases.get(word)] as const) }))
}

/**
 * The table one set of declarations builds. Throws `CommandAliasConflict` for a letter that is not one letter, for two
 * words at one level claiming the same letter, and for a letter that spells a sibling's own name — so a collision fails
 * the CLI's own tests instead of quietly changing what `mao t` means.
 */
export const aliasTableOf = (options: {
  /** The extra words this invocation adds to the generated ones: the generated commands it can reach. */
  readonly paths?: ReadonlyArray<ReadonlyArray<string>>
  /** The levels the build wrote (`declaredLevels`): a boot reads the words instead of walking the paths behind them. */
  readonly levels?: ReadonlyArray<AliasLevel>
  readonly declared: ReadonlyArray<CommandAlias>
  /** Letters a generated command's verb took from its operation's group (`GeneratedCommand.alias`). */
  readonly derived: ReadonlyArray<CommandAlias>
}): AliasTable => {
  const { levels, claimed } = levelsTable({ paths: options.paths ?? [], seed: options.levels, declared: options.declared, derived: options.derived })

  const childrenAt = (prefix: string) => {
    const here = levels.get(prefix)
    if (here === undefined) return []
    return [...here.words].sort().map(word => ({ word, alias: here.aliases.get(word) }))
  }
  /** The word `typed` names at `prefix`: itself when it is a command word there, else the word it abbreviates. */
  const canonicalAt = (prefix: string, typed: string) => {
    const here = levels.get(prefix)
    if (here === undefined) return undefined
    if (here.words.has(typed)) return typed
    for (const [word, alias] of here.aliases) if (alias === typed) return word
    return undefined
  }
  return {
    declared: [...options.declared].sort((left, right) => byCodeUnit(left.path, right.path)),
    of: path => claimed.get(path),
    children: childrenAt,
    // A path with no alias at one of its levels has no shorthand: `mao t remote list` is not a spelling anyone reads.
    shorthand: path => {
      const words = path.split(' ')
      const alias = words.map((_, index) => claimed.get(words.slice(0, index + 1).join(' ')))
      return alias.every(each => each !== undefined) ? alias.join(' ') : undefined
    },
    expand: words => {
      const expanded = [...words]
      for (let index = 0; index < expanded.length; index += 1) {
        const canonical = canonicalAt(expanded.slice(0, index).join(' '), expanded[index] ?? '')
        if (canonical === undefined) break
        expanded[index] = canonical
      }
      return expanded
    },
  }
}

/** The aliases declared beside hand-written commands and groups (a plugin's rows arrive with `commandTable`). */
const declaredAliases = (options: {
  readonly entries?: ReadonlyArray<CommandEntry>
  /** The group letters to use instead of the command table's own, for a test that pins a small table. */
  readonly groupAliases?: ReadonlyArray<readonly [string, string]>
}): ReadonlyArray<CommandAlias> => [
  ...(options.entries ?? commandTable).filter(entry => entry.alias !== undefined).map(entry => ({ path: entry.path, alias: entry.alias ?? '' })),
  // A group declares its letter beside its summary; a group without one contributes nothing.
  ...Object.keys(commandGroups).flatMap(path => {
    const alias = options.groupAliases?.find(([group]) => group === path)?.[1] ?? commandGroupAlias(path)
    return alias === undefined ? [] : [{ path, alias }]
  }),
]

/**
 * Every command word of the declared table, without any generated command: the paths the generator walks once to write
 * the levels a boot reads, and enough to spell `t l` as `threads list`.
 */
const declaredPaths: ReadonlyArray<ReadonlyArray<string>> = [
  ...commandTable.filter(entry => entry.path !== '').map(entry => entry.path.split(' ')),
  ...Object.keys(commandGroups).map(path => path.split(' ')),
]

/**
 * The table one invocation reads, and the one its tests check: the declared aliases plus the letters the placed generated
 * verbs derived (`exposedPlan.aliases`). Every word the invocation can reach is a level of it, so expansion, completion
 * and help all read the same spellings.
 */
/** The level a configured key names: `s` has none (the root), `threads.n` names the `threads` level. */
const keyLevel = (key: string) => (key.includes('.') ? key.slice(0, key.lastIndexOf('.')) : '')

/** The letter a configured key spells: `threads.n` → `n`. */
const keyLetter = (key: string) => key.slice(key.lastIndexOf('.') + 1)

/** Where an alias answers: the level its command's own words sit under (`threads list` → `threads`, `status` → ''). */
const levelOf = (alias: CommandAlias) => parentOf(alias.path)

/** The conflict one table would throw on, in the words of the fix; `undefined` when it is sound. */
const conflictIn = (options: { readonly paths: ReadonlyArray<ReadonlyArray<string>>; readonly declared: ReadonlyArray<CommandAlias> }): string | undefined => {
  try {
    aliasTableOf({ levels: declaredLevels, paths: options.paths, declared: options.declared, derived: [] })
    return undefined
  } catch (error) {
    const named = Schema.decodeUnknownOption(Schema.Struct({ _tag: Schema.Literal('CommandAliasConflict'), message: Schema.String }))(error)
    return Option.isSome(named) ? named.value.message : undefined
  }
}

/**
 * The declarations with this installation's `cli.aliases` laid over them: a key repoints a letter (`{"s": "inbox"}`),
 * adds one, or reaches a verb inside a group (`{"threads.l": "threads list"}` is `mao t l`); a value may also be an
 * operation id (`{"i": "inbox.list"}`), which is how a letter two plugins claimed is settled. A repoint replaces the
 * alias instead of adding a second one, so a letter always means exactly one command.
 *
 * A key that cannot be applied is refused and reported instead of thrown: a declaration that contradicts itself is a bug
 * in this build, a configuration that does is a typo in someone's file, and a typo must never keep a command from running.
 * A letter cannot be removed, only repointed: the letter a command was declared with is part of that command's own
 * definition, so the parser would keep accepting it anyway.
 */
const overlay = (options: {
  readonly declared: ReadonlyArray<CommandAlias>
  readonly derived: ReadonlyArray<CommandAlias>
  readonly paths: ReadonlyArray<ReadonlyArray<string>>
  /** The generated commands this invocation can reach, so a configured operation id resolves to the word it spells. */
  readonly targets?: Readonly<Record<string, AliasTarget>> | undefined
  readonly config?: AliasConfig | undefined
}): EffectiveAliases => {
  const entries = Object.entries(options.config?.configured ?? {})
  // A default installation runs exactly what this build declares: nothing laid over it, nothing to report.
  if (entries.length === 0) return { declared: options.declared, derived: options.derived, refused: [] }
  const refused: Array<RefusedAlias> = []
  let current: ReadonlyArray<CommandAlias> = [...options.declared, ...options.derived]
  for (const [key, value] of [...entries].sort(([left], [right]) => byCodeUnit(left, right))) {
    const letter = keyLetter(key)
    const level = keyLevel(key)
    if (!isLetter(letter)) {
      refused.push({ key, reason: 'a key is one lower-case letter (`s`), or a group and one (`threads.n`)' })
      continue
    }
    if (level !== '' && !Object.hasOwn(commandGroups, level)) {
      refused.push({ key, reason: `"${level}" is not a command group; write the key as \`${letter}\`, or under a group \`mao --help\` lists` })
      continue
    }
    if (value === null) {
      refused.push({ key, reason: `an alias is repointed, not removed: write \`${key}\` with the command you want this letter to run` })
      continue
    }
    // An operation id (`inbox.list`) names the command it runs; a bare word is the command path itself (`threads new`).
    const target = value.includes('.') ? options.targets?.[value] : undefined
    const path = value.includes('.') ? target?.path.join(' ') : value.trim().replace(/\s+/gu, ' ')
    if (path === undefined) {
      refused.push({
        key,
        reason: `"${value}" is no command this installation exposes; write the command path (\`mao ops exposed\` lists them) or an operation id`,
      })
      continue
    }
    // A key answers where its command's own words sit: `status` is at the root, so `s`; `threads list` is under the thread
    // group, so `threads.l`. Written anywhere else it would spell a path the parser can never reach from there.
    const expected = parentOf(path)
    if (expected !== level) {
      refused.push({ key, reason: `\`${path}\` answers under \`${expected}\`, so write this key as \`${expected === '' ? letter : `${expected}.${letter}`}\`` })
      continue
    }
    // The letter moves off whatever answered to it at this level, and the path gives up any letter it had there: a repoint
    // replaces an alias instead of adding a second one.
    const kept = current.filter(each => !(each.alias === letter && levelOf(each) === level) && !(each.path === path && levelOf(each) === level))
    const next = [...kept, { path, alias: letter }]
    const conflict = conflictIn({ paths: options.paths, declared: next })
    if (conflict !== undefined) refused.push({ key, reason: conflict })
    else current = next
  }
  return { declared: current, derived: [], refused }
}

/** The aliases a table is built from, and every configured key this installation's settings could not apply. */
interface EffectiveAliases {
  readonly declared: ReadonlyArray<CommandAlias>
  readonly derived: ReadonlyArray<CommandAlias>
  readonly refused: ReadonlyArray<RefusedAlias>
}

/** A table plus what this installation's configuration refused, so a caller can say it once. */
interface ConfiguredAliasTable extends AliasTable {
  readonly refused: ReadonlyArray<RefusedAlias>
}

/** The word path a configured operation id answers at: the group word for its default, else its own path. */
interface AliasTarget {
  readonly path: ReadonlyArray<string>
}

const build = (options: {
  readonly derived: ReadonlyArray<CommandAlias>
  /** The generated paths that can be reached here, when the caller has them; the declared words are always included. */
  readonly paths?: ReadonlyArray<ReadonlyArray<string>>
  /** The declared aliases to use instead of the module's own, for a test that pins a small table. */
  readonly declared?: ReadonlyArray<CommandAlias>
  /** The generated commands this invocation can reach: operation id → the word a configured letter would spell. */
  readonly targets?: Readonly<Record<string, AliasTarget>> | undefined
  /** This installation's `cli.aliases`; absent runs the declarations alone. */
  readonly config?: AliasConfig | undefined
}): ConfiguredAliasTable => {
  const added = options.paths ?? []
  const effective = overlay({
    declared: options.declared ?? declaredAliases({}),
    derived: options.derived,
    paths: added,
    targets: options.targets,
    config: options.config,
  })
  // The declared words come from the generated table; only this invocation's generated commands are walked here.
  return { ...aliasTableOf({ levels: declaredLevels, paths: added, declared: effective.declared, derived: effective.derived }), refused: effective.refused }
}

/** Every letter a generated command answers to: its own derived word, then the letters its exposure claims. */
const claimsOf = (commands: ReadonlyArray<GeneratedCommand>): ReadonlyArray<CommandAlias> =>
  commands.flatMap(command => [
    ...(command.alias === undefined ? [] : [{ path: command.path.join(' '), alias: command.alias }]),
    ...command.declared.map(claim => ({ path: claim.at.join(' '), alias: claim.letter })),
  ])

/** The table of one `mao` invocation: the declared words, the verbs the generated plan placed, every alias of both. */
const table = (options: { readonly generated: Generated; readonly config?: AliasConfig | undefined }): ConfiguredAliasTable =>
  build({
    derived: claimsOf(options.generated.commands),
    targets: Object.fromEntries(options.generated.commands.map(command => [command.exposed.operation, { path: command.aliasTarget }])),
    paths: options.generated.commands.flatMap(command => [command.path, ...command.aliases]),
    config: options.config,
  })

/**
 * What the CLI knows before any manifest is read: the hand-written commands, the plugin rows generated into it, and
 * every group. `mao t l` expands here first, so the words the pre-boot guard, the manifest's group choice, the help and
 * the parser see are already canonical; a generated verb's own letter (`threads list`'s `l`) arrives with the cached
 * manifest, and the words themselves are the generated table's (`declaredLevels`), so neither an alias nor a level
 * costs a boot.
 */
const declaredOnly = build({ derived: [] })

/** The aliases this build declares, validated once at import: a contradiction fails the CLI's tests, not a person's run. */
const declared = declaredOnly.declared

/**
 * This installation's short aliases, from `<home>/config.json`: what `cli.aliases` repoints, adds or removes, and
 * whether the declared letters run at all. Read without a boot, like the shared-server setting, because `mao s` and
 * `mao --help` must not pay for one.
 */
export interface AliasConfig {
  /** Letter (`s`) or group-scoped key (`threads.n`) → the command path or operation id it spells. */
  readonly configured: Readonly<Record<string, string | null>> | undefined
  /** `cli.aliases` is not a table: the CLI says so and runs the declared letters instead of failing. */
  readonly problem: string | undefined
  /**
   * `cli.barePrompt`: `explicit` (default) refuses words that name no command and names the forms that start a turn,
   * `chat` opens the REPL with the prompt as its first message. Read in the same file read as the letters: the refusal
   * happens before any parser or runtime exists, so it cannot afford one of its own.
   */
  readonly barePrompt: 'explicit' | 'chat'
}

/** A configured key the table refused: it would have changed what an existing command word means. */
interface RefusedAlias {
  /** The key as written: `s`, or `threads.n`. */
  readonly key: string
  /** Why it was refused, in the words of the fix. */
  readonly reason: string
}

/** `NOTRECODE_HOME` and `HOME` as this invocation's Config provider reads them, so a test's provider wins. */
const homeEnv = Effect.gen(function* () {
  const read = (name: string) => Config.option(Config.String(name)).pipe(Effect.orElseSucceed(() => Option.none<string>()))
  return { NOTRECODE_HOME: Option.getOrUndefined(yield* read('NOTRECODE_HOME')), HOME: Option.getOrUndefined(yield* read('HOME')) }
})

/**
 * This installation's alias settings, from `<home>/config.json` and nothing else: one small file read, so `mao s` and
 * `mao --help` never boot a runtime for it. A missing file means the declared letters; a file that does not decode means
 * the declared letters plus a `problem` the CLI says once, with the command that fixes it. `cli.barePrompt` rides along
 * in the same read, because the refusal it decides happens before any parser or runtime exists.
 */
const readConfig = (
  options: { readonly home?: string | undefined } = {},
): Effect.Effect<AliasConfig, PlatformError.PlatformError, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const read = yield* readFileSettings({ home: installationHomeOf({ env: yield* homeEnv, path, home: options.home }) })
    if (read.malformed !== undefined)
      return {
        configured: undefined,
        problem: `${read.malformed} has a cli setting of the wrong shape (cli.aliases is a table of letters to command paths or operation ids, such as {"s": "status"}); the declared aliases run instead. Fix it with \`mao config edit\`.`,
        barePrompt: 'explicit',
      }
    return {
      configured: read.settings.cli?.aliases,
      problem: undefined,
      barePrompt: read.settings.cli?.barePrompt === 'chat' ? 'chat' : 'explicit',
    }
  })

export const commandAliases = {
  declared,
  declaredOnly,
  build,
  table,
  overlay,
  readConfig,
  /** The derivation the generator runs once (`tooling/regen/alias-levels.ts`), and what it derives from. */
  levelsOf,
  declaredAliases,
  declaredPaths,
  /** How many times this process derived the levels itself: zero after a boot, which reads the generated table. */
  derivations: aliasDerivations,
}
