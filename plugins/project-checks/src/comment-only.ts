import { Array, Effect, Option } from 'effect'
import type { ParseResult } from 'oxc-parser'

/**
 * Whether a modified TypeScript source only moved comments or whitespace: both sides parse, their syntax trees are equal
 * once positions are dropped, and the comments a tool acts on are unchanged. Such an edit cannot change what a test
 * observes, so `test-select` treats the file as inert (2026-12-13: a docs fold that rewrote one link in the comments of
 * 111 modules selected 1 356 unit files and twice ran past the land queue's 1 500 s gate).
 *
 * Why a parser and not a pattern: a `//` or a `/*` inside a string or a template literal is code, and only a tokenizer
 * knows which is which. oxc-parser is already the repository's parser (tooling/composition, tooling/audit), and it is
 * loaded only when a selection meets such an edit.
 */

const sourceFile = /\.(?:ts|tsx|mts|cts)$/u

/** A generated file is compared with its generator's output by a freshness check: an edit there is never inert. */
const generatedFile = /(?:^|\/)generated\/|\.gen\.ts$/u

/**
 * Comments a tool reads: a bundler's purity or chunk annotation, Vite's ignore, a Vitest environment docblock, a JSX
 * pragma, a legal comment a minifier keeps, a triple-slash reference, a source map link.
 */
const actedOn =
  /[@#]__PURE__|__NO_SIDE_EFFECTS__|@vite-ignore|@vitest-environment|@jsx|@license|@preserve|webpack[A-Z]|sourceMappingURL|^\s*!|^\/\s*<reference/u

/** A file this check can answer for: TypeScript source that no freshness check compares byte for byte. */
export const commentOnlyCandidate = (path: string): boolean => sourceFile.test(path) && !generatedFile.test(path)

const positions: ReadonlySet<string> = new Set(['start', 'end', 'range', 'loc', 'comments'])

/**
 * One side as the comparison needs it: whether it parsed, the comments a tool reads, and the tree as text without where
 * anything sits — two sides that only moved whitespace or comments print the same. A tree JSON cannot print (a BigInt
 * literal) throws, and the caller answers "not inert".
 */
const sideOf = (parsed: ParseResult) => ({
  broken: Array.isReadonlyArrayNonEmpty(parsed.errors),
  tools: JSON.stringify(parsed.comments.map(comment => comment.value).filter(value => actedOn.test(value))),
  shape: JSON.stringify(parsed.program, (key, value) => (positions.has(key) ? undefined : value)),
})

const lang = (path: string) => (path.endsWith('.tsx') ? 'tsx' : 'ts')

/** False when the parser cannot load here (a browser) or a side has a syntax error: the edit is then not inert. */
export const commentOnly = Effect.fn('test-select comment-only')(function* (input: { readonly path: string; readonly before: string; readonly after: string }) {
  if (!commentOnlyCandidate(input.path) || input.before === input.after) return false
  const parser = yield* Effect.option(Effect.tryPromise(() => import('oxc-parser')))
  if (Option.isNone(parser)) return false
  const parse = (text: string) =>
    Effect.try(() => sideOf(parser.value.parseSync(input.path, text, { lang: lang(input.path), sourceType: 'module', preserveParens: true })))
  const sides = yield* Effect.option(Effect.all([parse(input.before), parse(input.after)]))

  if (Option.isNone(sides)) return false
  const [before, after] = sides.value
  return !before.broken && !after.broken && before.tools === after.tools && before.shape === after.shape
})
