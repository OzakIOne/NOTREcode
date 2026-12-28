import { Option, Schema } from 'effect'

/**
 * The message extension a person's message carries for each passage of the thread it quotes, with what they said about
 * it (DSH's annotations: select text, Annotate, comment). Every channel reads the same parts: the web timeline draws them
 * as quote blocks in the sent message, the agent loop gives them to the model as quote + comment, a transcript prints
 * them. The annotations plugin writes them when a message is sent with draft annotations; any plugin may write one.
 */
export const quotePartKind = 'quote'

export const Quote = Schema.Struct({
  /** The quoted passage, as the person selected it. */
  text: Schema.String,
  /** What they said about it; `''` for a bare quote. */
  comment: Schema.String,
  /** The uploaded files immediately following this quote, in order, for restoring a queued draft. */
  fileUris: Schema.optionalKey(Schema.Array(Schema.String)),
  /** The message the passage was selected in; `''` when unknown, and a reader then finds the passage by its text. */
  messageId: Schema.String,
  /** A passage of a workspace file instead of the thread: its path, relative to the thread's folder. */
  path: Schema.optionalKey(Schema.String),
  /** The file's first and last quoted lines, 1-based; present with `path`. */
  startLine: Schema.optionalKey(Schema.Int),
  endLine: Schema.optionalKey(Schema.Int),
  /** `old`: the lines are the base's, removed by the thread's change (a diff's deleted lines); absent for the file as it is. */
  side: Schema.optionalKey(Schema.Literal('old')),
})
export type Quote = typeof Quote.Type

const decodeQuote = Schema.decodeUnknownOption(Quote)

export interface PartLike {
  readonly _tag: string
  readonly kind?: string
  readonly data?: unknown
}

/** Every quote a message's parts carry, in order. */
const of = (parts: ReadonlyArray<PartLike>): ReadonlyArray<Quote> =>
  parts.flatMap(part => (part._tag === 'Extension' && part.kind === quotePartKind ? Option.toArray(decodeQuote(part.data)) : []))

/** Where a quote of a file points, as editors and GitHub write it: `src/a.ts:4` or `src/a.ts:4-7`; null for a thread quote. */
const location = (quote: Quote): string | null => {
  if (quote.path === undefined || quote.path === '') return null
  const start = quote.startLine ?? 0
  const end = quote.endLine ?? start
  if (start === 0) return quote.path
  const lines = end > start ? `${quote.path}:${String(start)}-${String(end)}` : `${quote.path}:${String(start)}`
  return quote.side === 'old' ? `${lines} (removed)` : lines
}

/** A fence longer than any backtick run in the code, so quoted code holding a fence stays one block. */
const fenceFor = (text: string) => '`'.repeat(Math.max(3, ...[...text.matchAll(/`+/gu)].map(run => run[0].length + 1)))

/**
 * The quotes as the model reads them: each one numbered, a thread passage as a Markdown quote, a file's lines as fenced
 * code under their `path:line` (what the agent opens to act on it), then the comment.
 */
const prompt = (quotes: ReadonlyArray<Quote>): string =>
  quotes
    .map((quote, index) => {
      const at = location(quote)
      const fence = fenceFor(quote.text)
      const passage =
        at === null
          ? quote.text
              .split('\n')
              .map(line => `> ${line}`)
              .join('\n')
          : `${fence}\n${quote.text}\n${fence}`
      const head = at === null ? `Annotation ${String(index + 1)} on an earlier message of this thread:` : `Annotation ${String(index + 1)} on ${at}:`
      return quote.comment === '' ? `${head}\n${passage}` : `${head}\n${passage}\nComment: ${quote.comment}`
    })
    .join('\n\n')

/** Reading the quotes a message carries, and wording them for a model. */
export class Quotes {
  static readonly of = of
  static readonly prompt = prompt
  static readonly location = location
}
