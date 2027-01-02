import { defineOperation } from '@notrecode/kernel/operation'
import { TextCatalogue } from '@notrecode/runtime-contracts/texts/text'
import { Schema } from 'effect'

/**
 * The `texts` plugin's operations (`plans/work/i18n.md`, "Operations (the `texts` plugin)"): what every layer of the
 * chain says for one key, what is wrong with a catalogue and what to do about it, and the three writes a person uses to
 * change one text in one language. The chain itself is the plugin's: a plugin's English, its own catalogues, a language
 * pack, the installation's overrides.
 */

/** A language tag as a catalogue names one: `en`, `fr`, `fr-CH`. */
const Language = Schema.String.check(
  Schema.isPattern(/^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/u, { message: 'a language is a BCP 47 tag such as `fr` or `fr-CH`' }),
)

/** Which layer of the chain says what one key reads in one language. The last one that names a key wins. */
export const TextLayerName = Schema.Literals(['plugin', 'pack', 'override'])
export type TextLayerName = typeof TextLayerName.Type

/** What one language says for one key, and what a reader needs to know about it. */
export const ListedLanguage = Schema.Struct({
  /** The message this language reads for the key, after every layer that names it. */
  message: Schema.String,
  /** The hash of the English it was written from; null for an installation override, which is made from nothing. */
  source: Schema.NullOr(Schema.String),
  /** The layer that wrote it: the plugin's own catalogue, a language pack, or the installation's overrides. */
  layer: TextLayerName,
  /** True when the English moved since: the message still shows, and `texts.check` lists it. */
  stale: Schema.Boolean,
  /** True for an English override a person set through `texts.setForModels`: a model reads it too. */
  forModels: Schema.Boolean,
})
export type ListedLanguage = typeof ListedLanguage.Type

/** One text as every layer writes it: what its plugin declares, and what each language says for it. */
export const ListedText = Schema.Struct({
  key: Schema.String,
  plugin: Schema.String,
  /** The English the plugin declares, with its placeholders: the source a model, a log or a surface with no catalogue reads. */
  en: Schema.String,
  /** The hash of `en`: a `Text` of this key with another hash renders its own `en` instead of a translation. */
  h: Schema.String,
  /** What a translator needs to know when the message alone does not say it. */
  note: Schema.NullOr(Schema.String),
  /** What each language a layer names says for the key, by tag. A language absent reads the English. */
  languages: Schema.Record(Schema.String, ListedLanguage),
})
export type ListedText = typeof ListedText.Type

/** Every text the loaded plugins declare, with the languages any layer writes. */
export const TextListing = Schema.Struct({
  texts: Schema.Array(ListedText),
  /** Every language a catalogue, a pack or an override names, sorted: what a surface could show. */
  languages: Schema.Array(Schema.String),
})
export type TextListing = typeof TextListing.Type

/** What one problem in a catalogue is, with the step that fixes it. */
export const TextFinding = Schema.Struct({
  /** A catalogue names a key nothing declares; two plugins claim one key; a message falls outside the ICU subset; a translation is stale. */
  kind: Schema.Literals(['unknown-key', 'duplicate-key', 'outside-subset', 'stale']),
  key: Schema.String,
  /** The plugin the key belongs to, when one declares it: null for an unknown key. */
  plugin: Schema.NullOr(Schema.String),
  /** The language the message is in: null for an unknown key and for a key two plugins claim. */
  language: Schema.NullOr(Schema.String),
  /** What is wrong, in English. */
  problem: Schema.String,
  /** What to write or run instead. */
  hint: Schema.String,
})
export type TextFinding = typeof TextFinding.Type

/**
 * A text call this plugin refuses: a key nothing declares, a message the one formatter does not read, a write that has
 * nowhere to go. It carries the step that fixes it, as every refusal here does.
 */
export class TextsRefused extends Schema.TaggedError<TextsRefused>()('TextsRefused', {
  message: Schema.String,
  hint: Schema.String,
}) {}

/**
 * What a person changed about this installation's texts, by language and key: the value of the `texts.overrides` setting,
 * so "what differs from the defaults" lists it and `config.export` carries it. A setting outlives the plugin's generation,
 * so a hot reload keeps every override.
 */
export const TextsOverrides = Schema.Record(
  Schema.String,
  Schema.Record(
    Schema.String,
    Schema.Struct({
      message: Schema.NonEmptyString,
      /** Only an English override a person set through `texts.setForModels` carries it: a model reads what a person meant it to. */
      forModels: Schema.optionalKey(Schema.Boolean),
    }),
  ),
)
export type TextsOverrides = typeof TextsOverrides.Type

/**
 * What `texts.unset` answers: the key and the language it dropped, and the text as every layer reads it now. `text` is
 * null for a key no loaded plugin declares any more — the override was the only thing that named it, so nothing takes
 * its place.
 */
export const TextDropped = Schema.Struct({
  key: Schema.String,
  language: Schema.String,
  text: Schema.NullOr(ListedText),
})
export type TextDropped = typeof TextDropped.Type

export const textsList = defineOperation({
  id: 'texts.list',
  kind: 'query',
  exposure: ['default'],
  description:
    'Every text the loaded plugins declare: its key, the English its plugin wrote, the hash of that English, and what each language a layer names says for it, with the layer that wrote it and whether the translation is stale (the English moved since). Filter by `plugin` or by `language`. Read-only.',
  input: Schema.Struct({
    plugin: Schema.optionalKey(Schema.String).annotate({ description: 'Only the texts whose key starts with this plugin id.' }),
    language: Schema.optionalKey(Language).annotate({
      description: 'Only this language, beside the English: the answer keeps every key and lists that one language.',
    }),
  }),
  output: TextListing,
  error: TextsRefused,
})

export const textsCatalogue = defineOperation({
  id: 'texts.catalogue',
  kind: 'query',
  exposure: ['default'],
  description:
    'The catalogue a surface renders from: each key with its English and what one language says for it, after every layer (the plugin’s own catalogues, a language pack, the installation’s overrides). A key’s `en` stays the plugin’s source English, so a text whose hash differs renders its own `en`. `forModels: true` answers what a model reads instead: the source English, changed only by an English override a person set through `texts.setForModels`. Read-only.',
  input: Schema.Struct({
    plugin: Schema.optionalKey(Schema.String).annotate({ description: 'Only the keys of this plugin.' }),
    forModels: Schema.optionalKey(Schema.Boolean).annotate({
      description: 'What a model reads: the source English, with the English overrides a person marked for models. Default false, a person’s reading.',
    }),
  }),
  output: TextCatalogue,
  error: TextsRefused,
})

export const textsCheck = defineOperation({
  id: 'texts.check',
  kind: 'query',
  exposure: ['default'],
  description:
    'What is wrong with the catalogues: a catalogue, a language pack or an override naming a key no plugin declares; a message outside the ICU subset the one formatter reads; a translation whose English moved since it was written. Each finding names what is wrong and the step that fixes it. Read-only.',
  input: Schema.Struct({
    plugin: Schema.optionalKey(Schema.String).annotate({ description: 'Only the findings of the plugins whose key starts with this id.' }),
  }),
  output: Schema.Struct({ findings: Schema.Array(TextFinding) }),
  error: TextsRefused,
})

export const textsSet = defineOperation({
  id: 'texts.set',
  kind: 'mutation',
  exposure: ['ui'],
  idempotent: true,
  personOnly: {
    step: 'change a text: run `notre texts set --key <key> --language <language> --message <text>`, and the change is theirs',
    undo: 'run `notre texts unset --key <key> --language <language>`',
  },
  description:
    'Change one text, in one language, as this installation’s override: every surface here reads it, in that language, and the English source a model reads is left alone (`texts.setForModels` is the only way to move that). The key must be one a loaded plugin declares, and the message must stay inside the ICU subset the formatter reads, with the placeholders its English has. An English override a person marked for models is refused here, so no plain write reaches an agent. Runs only when the person asked: an agent that wants it asks the person to run it, and the owner’s own agent in full access runs it and tells them how to undo it.',
  input: Schema.Struct({
    key: Schema.String.annotate({ description: 'The text’s key, as `texts.list` names it: `<plugin>.<name>`.' }),
    language: Schema.optionalKey(Language).annotate({ description: 'The language this override is written in. Default `en`, the language a model reads.' }),
    message: Schema.NonEmptyString.annotate({
      description: 'What that language says instead, in the ICU subset: `{name}`, `{count, number}`, plurals and selects.',
    }),
    forModels: Schema.optionalKey(Schema.Literal(false)).annotate({
      description: 'Not here: only `texts.setForModels` changes what a model reads, so that a language pack can never reach one.',
    }),
  }),
  output: ListedText,
  error: TextsRefused,
})

export const textsUnset = defineOperation({
  id: 'texts.unset',
  kind: 'mutation',
  exposure: ['ui'],
  idempotent: true,
  personOnly: {
    step: 'drop an override: run `notre texts unset --key <key> --language <language>`, and the change is theirs',
    undo: 'run `notre texts set --key <key> --language <language> --message <text>` again',
  },
  description:
    'Drop this installation’s override of one text in one language, so the next layer speaks again (a language pack, the plugin’s own catalogue, then its English). A key no loaded plugin declares is dropped too, and its answer’s `text` is null: an override of a plugin that went away is exactly what `texts.check` tells the reader to drop. A key or language nothing overrides changes nothing. Runs only when the person asked: an agent that wants it asks the person to run it, and the owner’s own agent in full access runs it and tells them how to undo it.',
  input: Schema.Struct({
    key: Schema.String.annotate({ description: 'The text’s key, as `texts.list` names it.' }),
    language: Schema.optionalKey(Language).annotate({ description: 'The language whose override goes. Default `en`.' }),
  }),
  output: TextDropped,
  error: TextsRefused,
})

export const textsSetForModels = defineOperation({
  id: 'texts.setForModels',
  kind: 'mutation',
  exposure: ['ui'],
  idempotent: true,
  personOnly: {
    step: 'change what a model reads: run `notre texts set-for-models --key <key> --message <text>`, and the change is theirs',
    undo: 'run `notre texts unset --key <key>`, or set the English back through `texts.setForModels`',
  },
  description:
    'Change the English of one text as a model reads it: the wording every agent, tool description and log sees, which no language pack and no ordinary override can reach. Text a model reads is English by default for a reason — a changed tool text moves an agent’s behaviour and its prompt cache — so the owner is told what changed and how to take it back. Runs only when the person asked.',
  input: Schema.Struct({
    key: Schema.String.annotate({ description: 'The text’s key, as `texts.list` names it.' }),
    message: Schema.NonEmptyString.annotate({
      description: 'The English a model reads instead, in the ICU subset and with the placeholders the source English has.',
    }),
  }),
  output: ListedText,
  error: TextsRefused,
})
