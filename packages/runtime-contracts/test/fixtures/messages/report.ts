import { Schema } from 'effect'
import { MessageFormat, type MessagePart } from '../../../src/texts/format.ts'

/**
 * The catalogue fixture every runtime renders, and the schema its answer crosses back with (`plans/work/i18n.md`, T0). A
 * few English sources whose parameters reach every piece of the subset — a plural with `=N` and `#`, a `number`, a
 * `select` around a nested plural, a tag pair — in the languages whose plural rules differ most: `en` has two categories,
 * `fr` puts 0 in `one` and a million in `many`, `ru` splits by the last digits, `ar` has all six and `ja` one.
 *
 * Node, Bun, workerd and a page each run this one file and must answer the same report: one catalogue source rendered
 * one way, whichever runtime draws it.
 */

/** The languages the formatter must agree on, the five the plan names. */
export const languages = ['en', 'fr', 'ru', 'ar', 'ja'] as const
type Language = (typeof languages)[number]

/** The `Intl` constructors `TextKit` reads (T4), named as `Intl` spells them. */
export const intlApis = ['PluralRules', 'RelativeTimeFormat', 'DurationFormat', 'ListFormat'] as const
export type IntlApi = (typeof intlApis)[number]

/** A part as JSON carries it back: the text a surface draws, or the pair it renders itself. */
const Part: Schema.Codec<MessagePart> = Schema.Union([
  Schema.Struct({ _tag: Schema.Literal('Text'), value: Schema.String }),
  Schema.Struct({ _tag: Schema.Literal('Tag'), tag: Schema.String, children: Schema.Array(Schema.suspend((): Schema.Codec<MessagePart> => Part)) }),
])

/** One rendered case: its source, the parameters it was given, and both ways a surface reads the answer. */
export const Rendered = Schema.Struct({
  source: Schema.String,
  params: Schema.Record(Schema.String, Schema.Union([Schema.String, Schema.Number])),
  text: Schema.String,
  parts: Schema.Array(Part),
})
export type Rendered = typeof Rendered.Type

/** What a runtime answers: which `Intl` constructors it has, and the fixture rendered in each language. */
export const Report = Schema.Struct({
  intl: Schema.Struct({ PluralRules: Schema.Boolean, RelativeTimeFormat: Schema.Boolean, DurationFormat: Schema.Boolean, ListFormat: Schema.Boolean }),
  languages: Schema.Record(Schema.String, Schema.Array(Rendered)),
})
export type Report = typeof Report.Type

/** One English source and the parameter sets it is rendered with. */
interface Fixture {
  readonly source: string
  readonly params: ReadonlyArray<Readonly<Record<string, string | number>>>
}

/**
 * The messages, each parameter set a case: `=0` wins over the category a language would pick, `#` takes the language's
 * number format, `ar` and `fr` write their own digits and separators, and a tag pair keeps its text where a surface
 * cannot draw it.
 *
 * An English `one`/`other` pair reads oddly where the reader's language has one category (`ja` renders `1 files`): that is
 * CLDR's rule for those languages, and the same oddity on all four runtimes is what this fixture is for.
 */
const messages: ReadonlyArray<Fixture> = [
  {
    source: '{count, plural, =0 {no files} one {# file} other {# files}}',
    params: [{ count: 0 }, { count: 1 }, { count: 2 }, { count: 5 }, { count: 21 }],
  },
  {
    source: '{n, number} in total',
    params: [{ n: 0 }, { n: 1 }, { n: 1234.5 }, { n: 1000000 }],
  },
  {
    source: '{kind, select, folder {Folder: {count, plural, one {# item} other {# items}}} other {Nothing here}}',
    params: [
      { kind: 'folder', count: 1 },
      { kind: 'folder', count: 3 },
      { kind: 'run', count: 3 },
    ],
  },
  {
    source: 'Open <link>Settings</link> to change {name}.',
    params: [{ name: 'Ada' }, { name: 'Zoé' }],
  },
  {
    source: '{count, plural, one {<b>#</b> message} other {<b>#</b> messages}}',
    params: [{ count: 1 }, { count: 4 }],
  },
]

/** Each source parsed once: a report renders every case, and parsing is the step this fixture is not about. */
const parsed = messages.map(message => ({ source: message.source, message: MessageFormat.parse(message.source), params: message.params }))

/** Which of the four constructors this runtime has: a missing one is a fact the test reports, never a crash. */
const present = () => ({
  PluralRules: typeof Intl.PluralRules === 'function',
  RelativeTimeFormat: typeof Intl.RelativeTimeFormat === 'function',
  DurationFormat: typeof Intl.DurationFormat === 'function',
  ListFormat: typeof Intl.ListFormat === 'function',
})

const rendered = (language: Language): ReadonlyArray<Rendered> =>
  parsed.flatMap(each =>
    each.params.map(params => {
      const parts = MessageFormat.format({ message: each.message, language, params })

      return { source: each.source, params, text: MessageFormat.text(parts), parts }
    }),
  )

/** The fixture, and what this runtime says about itself: the one value the four runtimes must agree on. */
export const report = (): Report => ({
  intl: present(),
  languages: { en: rendered('en'), fr: rendered('fr'), ru: rendered('ru'), ar: rendered('ar'), ja: rendered('ja') },
})
