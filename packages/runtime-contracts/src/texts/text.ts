import { ContentHash } from '@notrecode/kernel/hash'
import { Match, Schema } from 'effect'
import { TextKit } from '../text.ts'
import { MessageFormat, type MessageParams, type ParsedMessage } from './format.ts'

/**
 * A text once it leaves the code that wrote it: the key the catalogue knows, the values its message fills in, the English
 * it says and the hash of that English (`plans/work/i18n.md`, "`Text` across processes"). A server fills `en`, so a log, a
 * model or a surface with no catalogue reads English without one; a surface that knows the key and the same `h` renders
 * the reader's language through the one formatter in `./format.ts`.
 *
 * `TextKit` is imported here, never the other way round: this module knows who reads, `TextKit` only writes one value.
 */

/** One text: what a catalogue key, a message and the values it fills in travel as. */
export interface Text {
  /** The catalogue key, namespaced by its plugin: `keep-awake.holders`. Never the English, which a wording change moves. */
  readonly key: string
  /** What the message fills in, by placeholder name. Absent when the message names none. */
  readonly params?: TextParams
  /** The English message the producer used, with its placeholders: what a log, a model or a catalogue-less surface reads. */
  readonly en: string
  /**
   * `ContentHash.short` of `en`. A surface whose catalogue declares the same English for this key and the same hash may
   * render its own language; any other hash is another version of the plugin, whose words belong to other parameters.
   */
  readonly h: string
}

/**
 * A date a message names, written by `TextKit`: `at` is the moment it names, and `now` the moment it was written, because
 * the year `TextKit` prints depends on that one and the `en` beside the text was written at the producer's moment. A
 * reader's own clock could print another day than the English it stands in for.
 */
const TextDate = Schema.TaggedStruct('date', { at: Schema.Number, now: Schema.Number })
type TextDate = typeof TextDate.Type

/** How long something ran, written by `TextKit`: `0.4ms`, `4.2s`, `3m 05s`. */
const TextDuration = Schema.TaggedStruct('duration', { millis: Schema.Number })
type TextDuration = typeof TextDuration.Type

/** Several things a sentence names, joined the way the reader's language joins them: `a, b and c`, `a, b et c`. */
const TextList = Schema.TaggedStruct('list', { items: Schema.Array(Schema.Union([Schema.String, Schema.Number])) })
type TextList = typeof TextList.Type

/**
 * A value a message fills in: words, the number a `plural` or `number` writes, a typed date, duration or list, or another
 * `Text`, which renders in the same reader's language.
 */
export type TextParam = string | number | TextDate | TextDuration | TextList | Text

/** The values a message fills in, by placeholder name. */
export type TextParams = Readonly<Record<string, TextParam>>

const TextParam: Schema.Codec<TextParam> = Schema.Union([
  Schema.String,
  Schema.Number,
  TextDate,
  TextDuration,
  TextList,
  Schema.suspend((): Schema.Codec<Text> => Text),
])

export const Text: Schema.Codec<Text> = Schema.Struct({
  key: Schema.String,
  params: Schema.optionalKey(Schema.Record(Schema.String, TextParam)),
  en: Schema.String,
  h: Schema.String,
})

/** What one key says in a catalogue a surface holds: the English its plugin declares, and what each language says. */
const CatalogueEntry = Schema.Struct({
  /** The English source the plugin declares: its `ContentHash.short` is the `h` a `Text` of this key carries. */
  en: Schema.String,
  /** What each language says for the key, a BCP 47 tag to a message: an absent one reads the English. */
  messages: Schema.Record(Schema.String, Schema.String),
})
type CatalogueEntry = typeof CatalogueEntry.Type

/** The catalogues a surface holds, by key: a page's or a CLI's merged layers for the plugins it has loaded. */
export type TextCatalogue = Readonly<Record<string, CatalogueEntry>>

export const TextCatalogue: Schema.Codec<TextCatalogue> = Schema.Record(Schema.String, CatalogueEntry)

/** Who reads one text: the language this reader reads, and the catalogue its surface holds. */
export interface TextReader {
  /** A BCP 47 tag: `fr`, `fr-CH`, `en`. A region the catalogue does not have reads its language, then English. */
  readonly language: string
  /**
   * What the surface holds. Absent is a reader with no catalogue, which reads the `en` every `Text` carries: a log, a
   * model, a CLI before its first `texts.catalogue` fetch.
   */
  readonly catalogue?: TextCatalogue
}

/**
 * One formatter per message source and one list formatter per language, built on first use: a page renders hundreds of
 * texts per frame out of one or two languages, and parsing a message per render would cost more than the message says.
 */
const parsed = new Map<string, ParsedMessage | null>()
const lists = new Map<string, Intl.ListFormat>()

/** A message the subset refuses reaches a surface only from a catalogue that skipped the check: it reads as its `en`. */
const parseOrNull = (source: string): ParsedMessage | null => {
  try {
    return MessageFormat.parse(source)
  } catch {
    return null
  }
}

const parsedOf = (source: string): ParsedMessage | null => {
  const cached = parsed.get(source)
  if (cached !== undefined) return cached
  const made = parseOrNull(source)
  parsed.set(source, made)
  return made
}

/** The language a formatter takes: `fr-ch` reads as `fr-CH`, and a tag the runtime cannot name reads as English. */
const languageFor = (language: string): string => {
  try {
    return Intl.getCanonicalLocales(language)[0] ?? 'en'
  } catch {
    return 'en'
  }
}

/** `fr-CH` also reads what `fr` says, which is what a catalogue that has not translated the region yet holds. */
const baseOf = (language: string): string => language.split('-')[0] ?? language

const sayingIn = (messages: Readonly<Record<string, string>>, language: string): string | undefined => messages[language] ?? messages[baseOf(language)]

/**
 * The words a reader gets: the catalogue's, in its language, when its key and the hash of its English match this text's;
 * otherwise the `en` the text carries, never another version's words with these parameters.
 */
const sourceFor = (text: Text, reader: TextReader): string => {
  const entry = reader.catalogue?.[text.key]
  if (entry === undefined || ContentHash.short(entry.en) !== text.h) return text.en
  return sayingIn(entry.messages, languageFor(reader.language)) ?? text.en
}

const listFor = (language: string): Intl.ListFormat => {
  const cached = lists.get(language)
  if (cached !== undefined) return cached
  const made = new Intl.ListFormat(language, { style: 'long', type: 'conjunction' })
  lists.set(language, made)
  return made
}

/** The typed parameters: `TextKit` writes the date and the duration, the list joins in the reader's language already. */
const typedText = (value: TextDate | TextDuration | TextList, language: string): string =>
  Match.valueTags(value, {
    date: date => TextKit.date({ at: date.at, now: date.now }),
    duration: duration => TextKit.duration({ millis: duration.millis }),
    list: list => listFor(language).format(list.items.map(item => String(item))),
  })

const isText = (value: TextDate | TextDuration | TextList | Text): value is Text => !('_tag' in value)

const paramText = (value: TextParam, reader: TextReader, language: string): string => {
  if (typeof value === 'string') return value
  if (typeof value === 'number') return String(value)
  return isText(value) ? Texts.render(value, reader) : typedText(value, language)
}

const paramsFor = (params: TextParams, reader: TextReader, language: string): MessageParams => {
  const filled: Record<string, string | number> = {}
  for (const [name, value] of Object.entries(params)) filled[name] = paramText(value, reader, language)
  return filled
}

/**
 * The four fields an error that words itself with `Text`s carries. `message` and `hint` stay English strings, because a
 * log line, a stack and an `instanceof Error` reader need one: a `Text` written into `message` prints `[object Object]`.
 * The two `Text`s beside them are what a surface renders in the reader's language, and `Texts.error` fills the pair.
 */
export const TextError = Schema.Struct({
  /** The English of `text`, filled by `Texts.error`: what a log, a stack and a model read. */
  message: Schema.String,
  /** The English of `hintText`, filled the same way: the next step, never a dead end. */
  hint: Schema.String,
  /** What the error says, for a surface that renders it in the reader's language. */
  text: Schema.optionalKey(Text),
  /** The next step, for the same surface. */
  hintText: Schema.optionalKey(Text),
})
export type TextError = typeof TextError.Type

/** `TextError` with writable fields, so `Texts.error` sets a text only when it has one. */
type WritableTextError = { -readonly [Key in keyof TextError]: TextError[Key] }

/** Who an error's `message` and `hint` are filled for: the source English, whatever language a surface shows. */
const english: TextReader = { language: 'en' }

/**
 * What a text is once it leaves the code that wrote it. One class, because the three answers belong together: the text a
 * call makes, the string a reader reads, and the two strings an error needs.
 */
export class Texts {
  /**
   * The text for one call of a declared key: `en` is the message the author wrote and `h` its short hash. `defineTexts`
   * (T1) builds these from the declaration, so no call site writes a hash by hand.
   */
  static readonly of = (input: { readonly key: string; readonly en: string; readonly params?: TextParams }): Text =>
    input.params === undefined
      ? { key: input.key, en: input.en, h: ContentHash.short(input.en) }
      : { key: input.key, en: input.en, h: ContentHash.short(input.en), params: input.params }

  /**
   * The text as one string, in the reader's language: the explicit escape for a place that needs a string, since a
   * surface that draws a tag pair renders the `Text` at its own boundary instead.
   */
  static readonly render = (text: Text, reader: TextReader): string => {
    const language = languageFor(reader.language)
    const message = parsedOf(sourceFor(text, reader)) ?? parsedOf(text.en)
    if (message === null) return text.en
    return MessageFormat.text(MessageFormat.format({ message, language, params: paramsFor(text.params ?? {}, reader, language) }))
  }

  /**
   * `text` and `hintText` as the `message` and `hint` an error needs, filled from their English: a log, a stack and a
   * model read the source English, never a translated or overridden one, so one failure reads the same everywhere. A
   * plugin spreads `TextError.fields` into its own tagged error and fills them here, so one rule fills them on every
   * surface:
   *
   *     class HoldFailed extends Schema.TaggedError<HoldFailed>()('HoldFailed', { ...TextError.fields, operationId: Schema.String }) {}
   *     throw new HoldFailed({ ...Texts.error({ text: held, hintText: release }), operationId: 'keep-awake.hold' })
   */
  static readonly error = (input: {
    readonly text?: Text
    readonly hintText?: Text
    /** A message that is not a `Text`, for the words no catalogue holds: it is kept as written. */
    readonly message?: string
    /** The same for the next step. */
    readonly hint?: string
  }): TextError => {
    const filled: WritableTextError = {
      message: input.message ?? (input.text === undefined ? '' : Texts.render(input.text, english)),
      hint: input.hint ?? (input.hintText === undefined ? '' : Texts.render(input.hintText, english)),
    }
    if (input.text !== undefined) filled.text = input.text
    if (input.hintText !== undefined) filled.hintText = input.hintText
    return filled
  }
}
