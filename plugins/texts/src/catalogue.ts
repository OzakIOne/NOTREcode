import { Declarations, type TextLayer, type TextsContribution } from '@notrecode/runtime-contracts/texts/define'
import { MessageFormat, MessageSyntaxError, type MessageNode, type ParsedMessage } from '@notrecode/runtime-contracts/texts/format'
import { type TextCatalogue } from '@notrecode/runtime-contracts/texts/text'
import type { ListedLanguage, ListedText, TextFinding, TextLayerName, TextListing, TextsOverrides } from './contracts.ts'

/**
 * The chain a text reads through (`plans/work/i18n.md`, "Layers and overrides"): the English its plugin declares, then
 * that plugin's own catalogues (`texts/<language>.json`), then a language pack (a plugin carrying messages for other
 * plugins' keys), then this installation's overrides. The last layer that names a key wins, per language, and English
 * stays the source every layer was written from: what a model, a log or a catalogue-less surface reads.
 */

/** One message in a document: a bare string, or what a language says with the English it was written from. */
type Documented = string | { readonly message: string; readonly source?: string; readonly forModels?: boolean }

/** One document a layer writes, by language and key, with the plugin that carries it: the order here is the chain's order. */
type Document = Readonly<Record<string, Readonly<Record<string, Documented>>>>

/** One text as every layer writes it, before it is filtered: its own fields and each language a layer names. */
type Walked = { key: string; plugin: string; en: string; h: string; note: string | null; languages: Record<string, ListedLanguage> }

interface NamedLayer {
  readonly layer: TextLayerName
  readonly plugin: string
  readonly catalogues: Document
}

/** What one entry says: a bare message was made from the English beside it, one that names its `source` from that English. */
const said = (entry: Documented) => (typeof entry === 'string' ? { message: entry, source: null } : { message: entry.message, source: entry.source ?? null })

/** The documents to walk, weakest first: own catalogues, then packs, then the installation's overrides. */
const layersOf = (options: { readonly contributions: ReadonlyArray<TextsContribution>; readonly overrides: TextsOverrides }): ReadonlyArray<NamedLayer> => [
  ...options.contributions.flatMap(contribution =>
    contribution.catalogues === undefined ? [] : [{ layer: 'plugin' as const, plugin: contribution.plugin, catalogues: contribution.catalogues }],
  ),
  ...options.contributions.flatMap(contribution =>
    contribution.pack === undefined ? [] : [{ layer: 'pack' as const, plugin: contribution.plugin, catalogues: contribution.pack }],
  ),
  { layer: 'override', plugin: 'texts', catalogues: options.overrides },
]

/** A document as the one layer `Declarations.catalogue` merges: what a language says for a key, sources left behind. */
const messagesOf = (catalogues: Document): TextLayer => {
  const layer: Record<string, Record<string, string>> = {}
  for (const [language, messages] of Object.entries(catalogues)) {
    const spoken: Record<string, string> = {}
    for (const [key, entry] of Object.entries(messages)) spoken[key] = said(entry).message
    layer[language] = spoken
  }

  return layer
}

/** Which plugin declares each key: the one that named it, never a guess from the key's prefix. */
const ownersOf = (contributions: ReadonlyArray<TextsContribution>): ReadonlyMap<string, string> =>
  new Map(contributions.flatMap(contribution => contribution.keys.map(entry => [entry.key, contribution.plugin] as const)))

/**
 * Every key more than one declaration claims, with the plugins that claim it in the order they load. `Declarations.merge`
 * refuses such a set outright, so `texts.check` reads this one first: a key two plugins claim is a finding a person can
 * act on, not an answer no read can give.
 *
 * A declaration carries the namespace its keys belong to, which is the same string for both claims of one key; `carriers`
 * names the plugin that wrote each declaration, in the order the declarations arrive, so a finding can say which two
 * plugins to look at.
 */
const duplicatesOf = (contributions: ReadonlyArray<TextsContribution>, carriers: ReadonlyArray<string> = []): ReadonlyMap<string, ReadonlyArray<string>> => {
  const claims = new Map<string, Array<number>>()
  contributions.forEach((contribution, index) => {
    for (const entry of contribution.keys) claims.set(entry.key, [...(claims.get(entry.key) ?? []), index])
  })

  return new Map(
    [...claims]
      .filter(([, indexes]) => indexes.length > 1)
      .map(([key, indexes]) => [key, indexes.map(index => carriers[index] ?? contributions[index]?.plugin ?? key.split('.')[0] ?? key)]),
  )
}

/** What a claim of one key says in the words of a finding: `x and y`, or `x` twice when both declarations name the same. */
const claimedBy = (plugins: ReadonlyArray<string>): string => {
  const [first = '', ...rest] = plugins

  return rest.every(other => other === first) ? `${first} twice, in two declarations of its texts` : plugins.join(' and ')
}

/** The contributions without the keys `skip` holds: what a walk over a set with a duplicate can still read. */
const withoutKeys = (contributions: ReadonlyArray<TextsContribution>, skip: ReadonlySet<string>): ReadonlyArray<TextsContribution> =>
  skip.size === 0 ? contributions : contributions.map(contribution => ({ ...contribution, keys: contribution.keys.filter(entry => !skip.has(entry.key)) }))

/** Only the language a caller asked about, beside the English every key keeps. */
const onlyLanguage = (text: ListedText, language: string): Record<string, ListedLanguage> => {
  const kept = text.languages[language]

  return kept === undefined ? {} : { [language]: kept }
}

/** The English a model reads instead of a plugin's own: only the overrides a person marked for models, in English. */
const modelsRead = (overrides: TextsOverrides): TextLayer => {
  const marked: Record<string, Record<string, string>> = {}
  const english: Record<string, string> = {}
  for (const [key, entry] of Object.entries(overrides['en'] ?? {})) if (entry.forModels === true) english[key] = entry.message
  marked['en'] = english

  return marked
}

/**
 * Every placeholder a message names, in its branches too: what a translation of it keeps, and what a message written
 * for a model may name. Nothing else can fill one.
 */
export const placeholdersOf = (message: ParsedMessage): ReadonlySet<string> => {
  const names = new Set<string>()
  const walk = (nodes: ReadonlyArray<MessageNode>): void => {
    for (const node of nodes) {
      if (node._tag === 'Text' || node._tag === 'Pound') continue
      if (node._tag === 'Tag') {
        walk(node.children)
        continue
      }
      names.add(node.name)
      if (node._tag === 'Plural') for (const branch of [...node.exact.values(), ...node.cases.values()]) walk(branch)
      if (node._tag === 'Select') for (const branch of node.cases.values()) walk(branch)
    }
  }
  walk(message.nodes)

  return names
}

/** A message the one formatter refuses, with the key and the language in front of its own words. */
const syntaxProblem = (options: { readonly key: string; readonly language: string; readonly message: string }): string | undefined => {
  try {
    MessageFormat.parse(options.message)

    return undefined
  } catch (error) {
    if (!(error instanceof MessageSyntaxError)) throw error

    return `${options.key} (${options.language}): ${error.message}\n${error.hint}`
  }
}

/**
 * The layered catalogue, as one namespace: what every key says after the chain, the answers `texts.list` and the three
 * writes give, the catalogue a surface renders from, and what is wrong with the catalogues. `Declarations.merge` runs in
 * each, so a message outside the formatter's subset is refused before a reader sees it; a key two declarations claim is
 * refused by the reads, and `findings` reports it as the finding it is rather than refusing in turn.
 */
export class Catalogue {
  /**
   * Every declared text after the chain, one entry per key with what each language a layer names says for it, the layer
   * that wrote it and whether it is stale.
   */
  static readonly layered = (options: {
    readonly contributions: ReadonlyArray<TextsContribution>
    readonly overrides: TextsOverrides
  }): ReadonlyArray<ListedText> => {
    const merged = Declarations.merge(options.contributions)
    const owners = ownersOf(options.contributions)
    const texts = new Map<string, Walked>(
      Object.values(merged).map(entry => [
        entry.key,
        {
          key: entry.key,
          plugin: owners.get(entry.key) ?? entry.key.split('.')[0] ?? entry.key,
          en: entry.en,
          h: entry.h,
          note: entry.note ?? null,
          languages: {},
        },
      ]),
    )
    for (const named of layersOf(options)) {
      for (const [language, messages] of Object.entries(named.catalogues)) {
        for (const [key, entry] of Object.entries(messages)) {
          const text = texts.get(key)
          // A layer naming a key nothing declares writes nothing here: it has no English for a text of that key to hash
          // against. `texts.check` reports it instead.
          if (text === undefined) continue
          const message = said(entry)
          text.languages[language] = {
            message: message.message,
            source: message.source,
            layer: named.layer,
            stale: message.source !== null && message.source !== text.h,
            // Only an English override a person set for models carries it: a model reads the source English otherwise.
            forModels: language === 'en' && named.layer === 'override' && typeof entry !== 'string' && entry.forModels === true,
          }
        }
      }
    }

    return [...texts.values()].toSorted((left, right) => left.key.localeCompare(right.key))
  }

  /** One text, as `texts.set` and `texts.unset` answer it: the whole key after the write, not only the language it moved. */
  static readonly listedOne = (options: {
    readonly contributions: ReadonlyArray<TextsContribution>
    readonly overrides: TextsOverrides
    readonly key: string
  }): ListedText | undefined => Catalogue.layered(options).find(text => text.key === options.key)

  /**
   * What `texts.list` answers: every key (or one plugin's), each with its English and each language a layer names, or only
   * the language a caller asked about beside that English.
   */
  static readonly listing = (options: {
    readonly contributions: ReadonlyArray<TextsContribution>
    readonly overrides: TextsOverrides
    readonly plugin?: string | undefined
    readonly language?: string | undefined
  }): TextListing => {
    const all = Catalogue.layered(options)
    const texts = all
      .filter(text => options.plugin === undefined || text.plugin === options.plugin)
      .map(text => (options.language === undefined ? text : { ...text, languages: onlyLanguage(text, options.language) }))
    const languages = new Set(all.flatMap(text => Object.keys(text.languages)))

    return { texts, languages: [...languages].toSorted() }
  }

  /**
   * The catalogue a surface renders from: a person's reading takes every layer, a model's takes the source English and
   * only the English overrides a person marked for models. `Declarations.catalogue` merges them, so a text whose English
   * moved (its `h` differs) still renders its own `en` rather than another version's words.
   */
  static readonly catalogueOf = (options: {
    readonly contributions: ReadonlyArray<TextsContribution>
    readonly overrides: TextsOverrides
    readonly plugin?: string | undefined
    readonly forModels?: boolean | undefined
  }): TextCatalogue => {
    const layers = options.forModels === true ? [modelsRead(options.overrides)] : layersOf(options).map(named => messagesOf(named.catalogues))
    const merged = Declarations.catalogue(options.contributions, layers)
    const kept = new Map<string, (typeof merged)[string]>()
    for (const [key, entry] of Object.entries(merged)) {
      if (options.plugin !== undefined && !key.startsWith(`${options.plugin}.`)) continue
      kept.set(key, entry)
    }

    return Object.fromEntries(kept)
  }

  /**
   * What `texts.check` answers: every key two plugins declare, every catalogue, pack and override naming a key nothing
   * declares, every message outside the subset the formatter reads, and every translation whose English moved since it
   * was written. Each finding carries the step that fixes it, so a translator never has to work out which of the four it
   * is. A key two plugins claim is answered here rather than refused: a read that fails sends the reader to `texts.check`,
   * and `texts.check` failing the same way would leave them nowhere to go.
   */
  static readonly findings = (options: {
    readonly contributions: ReadonlyArray<TextsContribution>
    readonly overrides: TextsOverrides
    readonly plugin?: string | undefined
    /** The plugins that wrote each declaration, in the order they arrived: what a duplicate names. */
    readonly carriers?: ReadonlyArray<string> | undefined
  }): ReadonlyArray<TextFinding> => {
    const duplicated = duplicatesOf(options.contributions, options.carriers)
    const readable = withoutKeys(options.contributions, new Set(duplicated.keys()))
    const merged = Declarations.merge(readable)
    const owners = ownersOf(options.contributions)
    const found: Array<TextFinding> = [...duplicated].map(([key, plugins]) => ({
      kind: 'duplicate-key',
      key,
      plugin: plugins[0] ?? null,
      language: null,
      problem: `\`${key}\` is declared twice, by ${claimedBy(plugins)}, so no layer can say what it reads.`,
      hint: `Keep one declaration of \`${key}\`: two files claim it, and a key is declared once next to the code that shows it. Drop the other, then run \`notre texts check\` again.`,
    }))
    for (const named of layersOf(options)) {
      for (const [language, messages] of Object.entries(named.catalogues)) {
        for (const [key, entry] of Object.entries(messages)) {
          // A key two plugins claim is already its own finding: no English is agreed for it, so nothing else is read.
          if (duplicated.has(key)) continue
          const declared = merged[key]
          const message = said(entry)
          if (declared === undefined) {
            found.push({
              kind: 'unknown-key',
              key,
              plugin: owners.get(key) ?? null,
              language,
              problem: `${named.plugin} says something in ${language} for ${key}, which no loaded plugin declares.`,
              hint:
                named.layer === 'override'
                  ? `Run \`notre texts unset --key ${key} --language ${language}\`, or enable the plugin that declares it again.`
                  : `Fix the key in ${named.plugin}’s catalogue (a key is \`<plugin>.<name>\`), or drop the entry: nothing reads it.`,
            })
            continue
          }
          const refused = syntaxProblem({ key, language, message: message.message })
          if (refused !== undefined) {
            found.push({
              kind: 'outside-subset',
              key,
              plugin: owners.get(key) ?? null,
              language,
              problem: refused,
              hint: 'Rewrite it in the subset the formatter reads (a placeholder, a number, a plural or a select), then run `notre texts check` again.',
            })
          }
          if (message.source !== null && message.source !== declared.h) {
            found.push({
              kind: 'stale',
              key,
              plugin: owners.get(key) ?? null,
              language,
              problem: `${named.plugin} translated ${key} into ${language} from another English; it now reads “${declared.en}”.`,
              hint: `Translate it again from the new English (and record the new hash \`${declared.h}\`), or drop the entry so the key reads its English.`,
            })
          }
        }
      }
    }

    return found
      .filter(finding => options.plugin === undefined || finding.key.startsWith(`${options.plugin}.`))
      .toSorted((left, right) => (left.key === right.key ? (left.language ?? '').localeCompare(right.language ?? '') : left.key.localeCompare(right.key)))
  }
}
