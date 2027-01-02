import { Schema } from 'effect'
import { MessageFormat, MessageSyntaxError } from './format.ts'
import { Texts, type Text, type TextCatalogue, type TextParam, type TextParams } from './text.ts'

/**
 * Where a plugin declares its texts, once, next to its code (`plans/work/i18n.md`, "Declaring a text"): one key and its
 * English message per entry, and one typed call per key.
 *
 * A call returns a `Text`, never a finished string: the surface that shows it renders it in its reader's language, and a
 * log, a model or a surface with no catalogue reads the English the text carries. The parameters are read from the
 * message itself, so `'{count, plural, one {# thread} other {# threads}}'` takes a `count: number` and a wrong or missing
 * one does not compile: an author hears about it in the editor, not from a reader.
 *
 * The same declaration is data (`TextsContribution`) the `texts` plugin lists, so registering a plugin refuses a message
 * outside the ICU subset or a key two declarations claim, and nothing has to be extracted from the code later.
 */

/* -------------------------------------------------- the parameters -------------------------------------------------- */

/**
 * Past the first space, newline, tab or return: a message writes `{count, plural, …}` and the formatter drops the space
 * between the parts, so the reader of the type drops it too.
 */
type TrimStart<Source extends string> = Source extends ` ${infer Rest}`
  ? TrimStart<Rest>
  : Source extends `\n${infer Rest}`
    ? TrimStart<Rest>
    : Source extends `\t${infer Rest}`
      ? TrimStart<Rest>
      : Source extends `\r${infer Rest}`
        ? TrimStart<Rest>
        : Source

type TrimEnd<Source extends string> = Source extends `${infer Rest} `
  ? TrimEnd<Rest>
  : Source extends `${infer Rest}\n`
    ? TrimEnd<Rest>
    : Source extends `${infer Rest}\t`
      ? TrimEnd<Rest>
      : Source extends `${infer Rest}\r`
        ? TrimEnd<Rest>
        : Source

type Trim<Source extends string> = TrimStart<TrimEnd<Source>>

/**
 * The text after the first `}`, which is what a scan stops at: `}` closes the branch body or the argument the scan was
 * inside, and everything before it is text no placeholder lives in.
 */
type AfterBrace<Source extends string> = Source extends `${string}}${infer Rest}` ? Rest : ''

/** What a scan has read so far: the parameters it found, and the message it has not read yet. */
interface Scanned<Arguments, Rest extends string> {
  readonly arguments: Arguments
  readonly rest: Rest
}

/** What a branch list has read: the same, plus the branches' words, which a `select` turns into its parameter. */
interface Branched<Arguments, Keys extends string, Rest extends string> {
  readonly arguments: Arguments
  readonly keys: Keys
  readonly rest: Rest
}

/**
 * One placeholder's parameter, intersected with what another reading of the same name asks of it: `{count, plural, …}`
 * and `{count, number}` both take a number, while a `select` and a number cannot both be filled, so nothing is accepted.
 */
type Add<Arguments, Name extends string, Value> = Arguments & { readonly [Key in Name]: Value }

/** The intersections above as one object, which is what an editor shows on hover and what a parameter type compares as. */
type Flatten<Arguments> = { readonly [Key in keyof Arguments]: Arguments[Key] }

/**
 * A message's parameters, read from its placeholders: `{name}` takes words, a number or another text, `{n, number}` and
 * `{n, plural, …}` a number, and `{v, select, a {…} other {…}}` one of the branch words it declares. A tag pair
 * (`<link>settings</link>`) adds nothing: the surface draws it.
 */
type MessageArguments<Source extends string> = Flatten<Scan<Source, {}>['arguments']>

/**
 * A message's placeholders, read left to right. A `}` before the next `{` closes the branch or the argument the caller
 * opened, so the scan stops there and the caller reads the rest: that is how a branch body ends where its own text does.
 */
type Scan<Source extends string, Arguments> = Source extends `${infer Before}{${infer After}`
  ? Before extends `${string}}${string}`
    ? Scanned<Arguments, AfterBrace<Source>>
    : Argument<After, Arguments>
  : Scanned<Arguments, AfterBrace<Source>>

/**
 * The argument at the cursor. The first `,` decides what it is: a `}` before it ends a plain `{name}`, and a comma opens
 * the word that says how its value is written (`number`, `plural`, `select`).
 */
type Argument<After extends string, Arguments> = After extends `${infer Head},${infer Kind}`
  ? Head extends `${string}}${string}`
    ? Plain<After, Arguments>
    : Typed<Trim<Head>, Kind, Arguments>
  : Plain<After, Arguments>

/** `{name}`: words, a number, a typed date, duration or list, or another text, which renders in the same language. */
type Plain<After extends string, Arguments> = After extends `${infer Name}}${infer Rest}`
  ? Scan<Rest, Add<Arguments, Trim<Name>, TextParam>>
  : Scanned<Arguments, ''>

/**
 * The word after the name, up to the first character that ends it: a comma, the argument's `}` or a space. One character
 * at a time, because a message that names two numbers (`{count, number} of {total, number}`) has a second comma after this
 * argument's `}`, and reading to it would make `number} of {total` a word.
 */
type WordOf<Kind extends string, Word extends string = ''> = Kind extends `${infer First}${infer Rest}`
  ? First extends ',' | '}' | ' ' | '\n' | '\t' | '\r'
    ? Word
    : WordOf<Rest, `${Word}${First}`>
  : Word

/** What a `plural` or a `select` writes: its branches, which start after its own comma. */
type Bodies<Kind extends string> = Kind extends `${string},${infer Rest}` ? Rest : ''

/** The word that says how the value is written, after the name's comma and its space: `number`, `plural` or `select`. */
type KindOf<Kind extends string> = WordOf<TrimStart<Kind>>

type Typed<Name extends string, Kind extends string, Arguments> =
  KindOf<Kind> extends 'number'
    ? Scan<AfterBrace<Kind>, Add<Arguments, Name, number>>
    : KindOf<Kind> extends 'plural'
      ? Plural<Name, Kind, Arguments>
      : KindOf<Kind> extends 'select'
        ? Select<Name, Kind, Arguments>
        : // A word the formatter refuses (`date`, `selectordinal`): its refusal names the next step, and the value it would
          // have written is words, so this reading is the one that keeps the rest of the message typed.
          Scan<AfterBrace<Kind>, Add<Arguments, Name, TextParam>>

/** `{n, plural, =0 {…} one {…#…} other {…}}`: a number, whatever the branch bodies name too. */
type Plural<Name extends string, Kind extends string, Arguments> =
  BranchList<Bodies<Kind>, Add<Arguments, Name, number>, never> extends Branched<infer Found, string, infer Rest extends string>
    ? Scan<Rest, Found>
    : Scanned<Arguments, ''>

/** `{v, select, a {…} other {…}}`: the branch words it declares, so a misspelt one does not compile. */
type Select<Name extends string, Kind extends string, Arguments> =
  BranchList<Bodies<Kind>, Arguments, never> extends Branched<infer Found, infer Keys extends string, infer Rest extends string>
    ? Scan<Rest, Add<Found, Name, Exclude<Keys, `=${string}`>>>
    : Scanned<Arguments, ''>

/**
 * The branches until the argument's `}`: each is a word and a body, and a body is itself a message (it may name
 * placeholders, and nest a `plural` of its own).
 */
type BranchList<Source extends string, Arguments, Keys extends string> =
  TrimStart<Source> extends `}${infer Rest}`
    ? Branched<Arguments, Keys, Rest>
    : TrimStart<Source> extends `${infer Key}{${infer Body}`
      ? Key extends `${string}}${string}`
        ? Branched<Arguments, Keys, ''>
        : Scan<Body, Arguments> extends Scanned<infer Found, infer Rest extends string>
          ? BranchList<Rest, Found, Keys | Trim<Key>>
          : Branched<Arguments, Keys, ''>
      : Branched<Arguments, Keys, ''>

/* -------------------------------------------------- the catalogues -------------------------------------------------- */

/**
 * One translated message as a catalogue document keeps it: what the language says, and the `ContentHash.short` of the
 * English it was written from (`plans/work/i18n.md`, "Stale, missing, reviewed"). A change to that English leaves the
 * translation readable and marks it stale, which `texts.check` lists: better a slightly old French than English
 * mid-sentence.
 */
export const TranslatedText = Schema.Struct({
  message: Schema.String.check(Schema.isMinLength(1)),
  source: Schema.optionalKey(
    Schema.String.check(
      Schema.isPattern(/^[0-9a-f]{8}$/u, {
        message: 'a translation’s `source` is the eight hex digits of `ContentHash.short` of the English it was written from',
      }),
    ),
  ),
})
export type TranslatedText = typeof TranslatedText.Type

/**
 * The catalogues a plugin keeps beside its code, as its `texts/<language>.json` files hold them: a language, a key, and
 * what that language says for it. A message written straight beside its key (a bare string) was made from the English the
 * declaration holds now; one that names its `source` turns stale when that English moves.
 *
 * A language pack carries the same shape for other plugins' keys, so one plugin translates many (`plans/work/i18n.md`,
 * "Layers and overrides").
 */
export const TextCatalogues = Schema.Record(Schema.String, Schema.Record(Schema.String, Schema.Union([Schema.String, TranslatedText])))
export type TextCatalogues = typeof TextCatalogues.Type

/* -------------------------------------------------- the declaration -------------------------------------------------- */

/** One key's declaration: the English message, or the message with a note a translator needs. */
type TextSource = string | { readonly en: string; readonly note?: string }

/** What one plugin declares: its keys and their English, in one object literal. */
export type TextDeclaration = Readonly<Record<string, TextSource>>

/** The English of one entry, kept as the literal it was written as, which is what the parameters are read from. */
type EnglishOf<Source> = Source extends string ? Source : Source extends { readonly en: infer English extends string } ? English : never

/**
 * The call one key gets: parameters typed from its message when it names any, and nothing when it does not, so a
 * placeholder the caller forgets or fills wrongly is a compile error rather than a `{count}` on someone's screen.
 */
type TextCall<Source extends string> = [keyof MessageArguments<Source>] extends [never] ? () => Text : (params: MessageArguments<Source>) => Text

/** The property the contribution is kept under: a declaration may name any key, and a symbol cannot be one of them. */
const contributionKey: unique symbol = Symbol.for('notrecode.texts.contribution')

/** What `defineTexts` answers: one call per declared key, plus the data the same declaration is. */
export type DeclaredTexts<Declaration extends TextDeclaration> = {
  readonly [Key in keyof Declaration]: TextCall<EnglishOf<Declaration[Key]>>
} & { readonly [contributionKey]: TextsContribution }

/** A text key is `<plugin>.<name>`, the same shape a kind id has: the plugin prefixes every key it declares. */
const keyPattern = /^[a-z0-9][a-z0-9._-]*\.[a-zA-Z0-9][a-zA-Z0-9._-]*$/u

/** One declared key as data: what `texts.list` lists, and what a catalogue is built from. */
export const DeclaredText = Schema.Struct({
  key: Schema.String.check(Schema.isPattern(keyPattern, { message: 'a text key is "<plugin>.<name>": letters, digits, ".", "_" or "-"' })),
  /** The English the plugin declares, with its placeholders: the message a translator starts from and an override changes. */
  en: Schema.String.check(Schema.isMinLength(1)),
  /** What a translator needs to know when the message alone does not say it (who reads it, what a value is). */
  note: Schema.optionalKey(Schema.String),
  /** `ContentHash.short` of `en`: a catalogue's words are used only for a text whose English has this hash. */
  h: Schema.String.check(Schema.isPattern(/^[0-9a-f]{8}$/u, { message: 'a text hash is the eight hex digits of `ContentHash.short` of the English' })),
})
export type DeclaredText = typeof DeclaredText.Type

/** One plugin's texts as data: the `texts` contribution a plugin offers beside the calls `defineTexts` built. */
export const TextsContribution = Schema.Struct({
  plugin: Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9._-]*$/u, { message: 'a plugin id is lowercase letters, digits, ".", "_" or "-"' })),
  keys: Schema.Array(DeclaredText),
  /**
   * The translations this plugin carries for its own keys, as its `texts/<language>.json` files hold them: the layer over
   * its English, under every language pack and every installation override.
   */
  catalogues: Schema.optionalKey(TextCatalogues),
  /**
   * The messages this plugin carries for other plugins' keys, as a language pack does: the layer over every plugin's own
   * catalogues, under the installation's overrides.
   */
  pack: Schema.optionalKey(TextCatalogues),
})
export type TextsContribution = typeof TextsContribution.Type

/**
 * Two declarations of one key. Every key is `<plugin>.<name>`, so this is one plugin writing the same key in two files,
 * or the same declaration registered twice: a translation and an override name one key, and two Englishes would answer
 * whichever was registered last.
 */
export class DuplicateTextKey extends Schema.TaggedError<DuplicateTextKey>()('DuplicateTextKey', {
  key: Schema.String,
  /** The plugin whose text is already registered. */
  plugin: Schema.String,
  /** The plugin declaring it again. */
  again: Schema.String,
  message: Schema.String,
  hint: Schema.String,
}) {}

/* ---------------------------------------------------- the data ---------------------------------------------------- */

/** The English of one entry, whichever form it was declared in. */
const englishOf = (source: TextSource): string => (typeof source === 'string' ? source : source.en)

/** One declared key as data: its full key, its English, the hash of that English and the note when it has one. */
const declaredText = (key: string, source: TextSource): DeclaredText => {
  const en = englishOf(source)
  // `Texts.of` is where the hash of a text lives (`ContentHash.short` of its English), so a declaration cannot invent one.
  const h = Texts.of({ key, en }).h
  if (typeof source === 'string' || source.note === undefined) return { key, en, h }
  return { key, en, h, note: source.note }
}

/**
 * A message the formatter refuses, with the key the author has to look at in front of it: the formatter's own message
 * and hint are kept, because they say what to write instead ("split into two keys, or use a `select`").
 */
const parseOrRefuse = (entry: DeclaredText): void => {
  try {
    MessageFormat.parse(entry.en)
  } catch (error) {
    if (!(error instanceof MessageSyntaxError)) throw error
    throw new MessageSyntaxError({ reason: error.reason, at: error.at, message: `${entry.key}: ${error.message}`, hint: error.hint })
  }
}

/**
 * A plugin set's texts, by full key: what the `texts` plugin lists and what a catalogue is built from. One named
 * contract, so nothing hands back a dictionary of a broader type than what it holds.
 */
export interface TextsByKey {
  readonly [key: string]: DeclaredText
}

/**
 * One layer of messages over the declarations, by language and key: a plugin's own catalogue, a language pack, a
 * distribution pack or an installation's overrides (`plans/work/i18n.md`, "Layers and overrides"). A layer says what it
 * writes and nothing else, so the same shape carries one and several.
 */
export type TextLayer = {
  readonly [language: string]: Readonly<Record<string, string>>
}

/**
 * A declaration's data, as one namespace: the keys a plugin declares with their English, hashes and notes, the plugin
 * set's texts by key, and the reading that refuses what registration exists for.
 *
 *     const texts = defineTexts('keep-awake', { holders: '…' })
 *     const catalogue = Declarations.merge([Declarations.contributionOf(texts), Declarations.contributionOf(other)])
 */
export class Declarations {
  /**
   * One plugin's declaration as data, with no check (a key declared twice cannot exist inside one object literal):
   * `defineTexts` and `Declarations.merge` make them.
   */
  static readonly of = (plugin: string, declaration: TextDeclaration): TextsContribution => ({
    plugin,
    keys: Object.entries(declaration).map(([name, source]) => declaredText(`${plugin}.${name}`, source)),
  })

  /** The data a `defineTexts` result carries: what a plugin offers the `texts` contribution. */
  static readonly contributionOf = <Declaration extends TextDeclaration>(texts: DeclaredTexts<Declaration>): TextsContribution => texts[contributionKey]

  /**
   * Every declared text of a plugin set, by key: what the `texts` plugin lists and what a catalogue is built from.
   * Reading them refuses the two mistakes registration exists for, before a person reads a wrong word: a key two
   * declarations claim, and a message outside the subset the formatter reads.
   */
  static readonly merge = (contributions: ReadonlyArray<TextsContribution>): TextsByKey => {
    const merged: Record<string, DeclaredText> = {}
    const owners = new Map<string, string>()
    for (const contribution of contributions) {
      // The shape once, at the boundary where a plugin hands its declarations over: a manifest written in another
      // language carries keys this repository's schemas describe and nothing else.
      const { plugin, keys } = Schema.decodeUnknownSync(TextsContribution)(contribution)
      for (const entry of keys) {
        const owner = owners.get(entry.key)
        if (owner !== undefined) {
          throw new DuplicateTextKey({
            key: entry.key,
            plugin: owner,
            again: plugin,
            message: `\`${entry.key}\` is declared twice: once by ${owner}, once by ${plugin}.`,
            hint: `Rename one of the two keys (a key is "<plugin>.<name>", so a second file of the same plugin needs another name), or drop the declaration that repeats it.`,
          })
        }
        parseOrRefuse(entry)
        owners.set(entry.key, plugin)
        merged[entry.key] = entry
      }
    }
    return merged
  }

  /**
   * The catalogue a surface holds, from what the plugins declare and the layers over it: each key's English as its plugin
   * wrote it, and what the layers say for it, in each language. The last layer that names a key wins; a layer naming a key
   * nothing declares writes nothing, since it has no English for a text of that key to hash against.
   *
   *     const catalogue = Declarations.catalogue([Declarations.contributionOf(texts)], [{ fr: { 'keep-awake.holders': '…' } }])
   *     Texts.render(holders({ count: 2 }), { language: 'fr', catalogue })
   *
   * The English comes from `merge`, so a surface building one refuses a key two declarations claim and a message the
   * formatter does not read, as registration does.
   */
  static readonly catalogue = (contributions: ReadonlyArray<TextsContribution>, layers: ReadonlyArray<TextLayer> = []): TextCatalogue => {
    const catalogue: Record<string, { en: string; messages: Record<string, string> }> = {}
    for (const entry of Object.values(Declarations.merge(contributions))) catalogue[entry.key] = { en: entry.en, messages: {} }
    for (const layer of layers) {
      for (const [language, messages] of Object.entries(layer)) {
        for (const [key, message] of Object.entries(messages)) {
          const entry = catalogue[key]
          if (entry === undefined) continue
          entry.messages[language] = message
        }
      }
    }
    return catalogue
  }
}

/**
 * One plugin's texts: one call per declared key, typed from that key's message, and the same declaration as data.
 *
 *     export const texts = defineTexts('keep-awake', {
 *       holders: '{count, plural, one {# thread keeps} other {# threads keep}} this machine awake',
 *       noInhibitor: { en: 'No sleep inhibitor on {platform}.', note: 'the status line' },
 *     })
 *
 *     texts.holders({ count: status.holders.length })   // a Text, rendered where the reader is known
 *     Declarations.contributionOf(texts)                // the data the `texts` plugin lists
 *
 * A key declared twice and a message outside the subset are refused here, while the author is looking at this file: the
 * same checks `Declarations.merge` makes, on one plugin's own declaration.
 */
export const defineTexts = <const Plugin extends string, const Declaration extends TextDeclaration>(
  plugin: Plugin,
  declaration: Declaration,
): DeclaredTexts<Declaration> => {
  const calls: Record<string, (params?: TextParams) => Text> = {}
  for (const [name, source] of Object.entries(declaration)) {
    const entry = declaredText(`${plugin}.${name}`, source)
    // The hash is the declaration's, not a per-call one: a text says the same English every time it is written, and a
    // page that renders hundreds of them per frame hashes nothing.
    calls[name] = params => (params === undefined ? { key: entry.key, en: entry.en, h: entry.h } : { key: entry.key, en: entry.en, h: entry.h, params })
  }
  const contribution = Declarations.of(plugin, declaration)
  // Registration refuses now, while the author is looking at this file: a message the formatter does not read, and a key
  // declared twice.
  Declarations.merge([contribution])
  // Non-enumerable, so the object reads as its text calls everywhere a surface or a test walks it.
  Object.defineProperty(calls, contributionKey, { value: contribution })
  // SAFETY: one call per declared key (`TextCall` reads each from its English) plus the contribution the declaration built, which is what `DeclaredTexts` names.
  return calls as DeclaredTexts<Declaration>
}
