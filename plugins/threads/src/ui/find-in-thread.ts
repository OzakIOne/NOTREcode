import type { MessageFindHit } from '../contracts.ts'
import type { Message as ThreadMessage } from '../contracts.ts'
import { FindText } from '../find-text.ts'
import { type FindKind, type FindMatch, findDefaultKinds } from './find-kinds.ts'

/**
 * Find in thread: the rules of the bar over a thread's timeline, kept pure so a test reads them without a page. The
 * server answers where the matches are (`messages.find`), the page matches the loaded messages at once so the bar
 * shows something before the answer, and this module says how both lists merge, where a new search lands, and how a
 * step wraps. Ported from dshfiles' `ThreadFindModel` (MIT, `@dshfiles/chat` `thread-find-model.ts`): the reader opens
 * a long thread at its tail, so `1 of 12` is the newest match and Enter walks older, Shift+Enter newer.
 */

/** What a query answers over a thread's messages. */
interface FindAnswer {
  readonly matches: ReadonlyArray<FindMatch>
  /** The thread holds more matches than the bar lists; `count` stops at `maxFindMatches`. */
  readonly truncated: boolean
}

/** Matches one query lists at most: a bound on a one-letter query in a huge thread, never on a normal search. */
const maxFindMatches = 500

/** The messages a longer query can still match, after one search of a list: those that held the shorter one. */
interface Narrowed {
  readonly needle: string
  readonly scope: string
  readonly messages: ReadonlyArray<ThreadMessage>
}

/** Keyed by the message list, so a message that arrives (a new list) is searched from the start. */
const narrowed = new WeakMap<ReadonlyArray<ThreadMessage>, Narrowed>()

/** Every match of `needle` in one message, in the scopes asked for. */
const matchesIn = (message: ThreadMessage, needle: string, scopes: ReadonlySet<FindKind>): ReadonlyArray<FindMatch> => {
  const at = (callId: string) => (_: number, occurrence: number) => ({ messageId: message.id, seq: message.seq, occurrence, callId })
  const own = scopes.has(message.author.kind === 'human' ? 'user' : 'agent') ? FindText.occurrences(FindText.ofMessage(message), needle).map(at('')) : []
  if (!scopes.has('tools')) return own
  return [
    ...own,
    ...message.parts.flatMap(part =>
      part._tag === 'ToolCall' || part._tag === 'ToolResult' ? FindText.occurrences(FindText.ofTool(part), needle).map(at(part.callId)) : [],
    ),
  ]
}

/**
 * Every match of `query` in `messages`, oldest first, in the scopes `kinds` names: a person's message text under
 * `user`, the agent's under `agent`, and tool calls with their output under `tools`. A tool match names the call it sits
 * in so the view can open its row. An empty query matches nothing. A query typed further reads only the messages that held
 * what was typed before: each key used to serialize every tool call of the thread again.
 */
const findInThread = (input: {
  readonly messages: ReadonlyArray<ThreadMessage>
  readonly query: string
  readonly kinds: ReadonlyArray<FindKind>
}): FindAnswer => {
  const needle = input.query.trim().toLowerCase()
  if (needle === '') return { matches: [], truncated: false }
  const scopes = new Set(input.kinds)
  const scope = [...scopes].sort().join(' ')
  const last = narrowed.get(input.messages)
  const searched = last !== undefined && last.scope === scope && needle.includes(last.needle) ? last.messages : input.messages
  const matches: Array<FindMatch> = []
  const held: Array<ThreadMessage> = []
  for (const [index, message] of searched.entries()) {
    const found = matchesIn(message, needle, scopes)
    if (found.length === 0) continue
    if (matches.length + found.length > maxFindMatches) {
      matches.push(...found.slice(0, maxFindMatches - matches.length))
      // The search stops here, so a longer query still has this message and every one after it to read.
      narrowed.set(input.messages, { needle, scope, messages: [...held, ...searched.slice(index)] })
      return { matches, truncated: true }
    }
    matches.push(...found)
    held.push(message)
  }
  narrowed.set(input.messages, { needle, scope, messages: held })
  return { matches, truncated: false }
}

/** One match's identity across a recomputed answer: an answer that lands must not move the bar off its match. */
const findKeyOf = (match: FindMatch): string => `${match.messageId}|${match.callId}|${String(match.occurrence)}`

/** A server answer holds one row per message text or tool call with its `count`: expand it into its occurrences. */
const expandHits = (found: ReadonlyArray<MessageFindHit>): ReadonlyArray<FindMatch> =>
  found.toReversed().flatMap(hit => Array.from({ length: hit.count }, (_, occurrence) => ({ messageId: hit.id, seq: hit.seq, occurrence, callId: hit.callId })))

/** One server answer's matches merged with what is held for the same part: replace the region the answer covered. */
const combineMatches = (input: {
  readonly existing: ReadonlyArray<FindMatch>
  readonly fresh: ReadonlyArray<FindMatch>
  readonly mode: 'initial' | 'before' | 'after'
  /** The seq the answer was asked from (`before` or `after`); unused for `initial`. */
  readonly from?: number
}): ReadonlyArray<FindMatch> => {
  const kept =
    input.mode === 'initial'
      ? []
      : input.mode === 'before'
        ? input.existing.filter(match => match.seq >= (input.from ?? 0))
        : input.existing.filter(match => match.seq <= (input.from ?? 0))
  const combined = input.mode === 'before' ? [...input.fresh, ...kept] : [...kept, ...input.fresh]
  const seen = new Set<string>()
  const unique: Array<FindMatch> = []
  for (const match of combined) {
    const key = findKeyOf(match)
    if (seen.has(key)) continue
    seen.add(key)
    unique.push(match)
  }
  return unique.toSorted((left, right) => left.seq - right.seq)
}

/**
 * The bar's displayed matches from the server's answers and the page's own: the server's list is the truth for what it
 * covered, the page's text matches show at once and count a message just arrived. A page holds cut tool bodies
 * (`view: 'page'`), so local tool matches are shown only until the server answers for tools, never beside its list.
 */
const mergeFind = (input: {
  readonly local: ReadonlyArray<FindMatch>
  readonly messages: ReadonlyArray<FindMatch>
  readonly tools: ReadonlyArray<FindMatch>
  readonly includeLocalTools: boolean
  readonly cap?: number
}): FindAnswer => {
  const cap = input.cap ?? maxFindMatches
  const all = [...input.messages, ...input.tools, ...input.local.filter(match => match.callId === '' || input.includeLocalTools)]
  const seen = new Set<string>()
  const unique: Array<FindMatch> = []
  for (const match of all) {
    const key = findKeyOf(match)
    if (seen.has(key)) continue
    seen.add(key)
    unique.push(match)
  }
  const ordered = unique.toSorted((left, right) => left.seq - right.seq)
  const matches = ordered.length > cap ? ordered.slice(ordered.length - cap) : ordered
  return { matches, truncated: ordered.length >= cap || matches.length >= cap }
}

/** The thread's messages hold no message newer than `seq` (the reader's place), for where a new search lands. */
const before = (matches: ReadonlyArray<FindMatch>, seq: number) => matches.findLastIndex(match => match.seq <= seq)

/**
 * The match a new search lands on: the newest one at or above the reader's place, else the oldest. dshfiles'
 * `initialIndex`, for a reader who opens a long thread at its tail; `-1` for no match.
 */
const initialFindIndex = (input: { readonly matches: ReadonlyArray<FindMatch>; readonly readerSeq: number }): number => {
  if (input.matches.length === 0) return -1
  const at = before(input.matches, input.readerSeq)
  return at === -1 ? 0 : at
}

/** The next (`older`) or previous (`newer`) match, wrapping at both ends; `-1` for no match. */
const stepFindIndex = (input: { readonly index: number; readonly count: number; readonly direction: 'older' | 'newer' }): number => {
  if (input.count <= 0) return -1
  if (input.index < 0) return input.count - 1
  return (input.index + (input.direction === 'older' ? -1 : 1) + input.count) % input.count
}

/**
 * Where the bar sits after its match list changed: the same match by its key, else the listed match nearest the reader
 * (`readerSeq` for a new search, the anchor’s `seq` when that match is gone): the newest at or before it, else the oldest.
 */
const keepFindIndex = (input: { readonly matches: ReadonlyArray<FindMatch>; readonly anchor: FindMatch | undefined; readonly readerSeq: number }): number => {
  if (input.anchor !== undefined) {
    const key = findKeyOf(input.anchor)
    const kept = input.matches.findIndex(match => findKeyOf(match) === key)
    if (kept !== -1) return kept
    return initialFindIndex({ matches: input.matches, readerSeq: input.anchor.seq })
  }
  return initialFindIndex({ matches: input.matches, readerSeq: input.readerSeq })
}

/**
 * "3 of 12": the position counted from the newest match, as dshfiles words it, since the reader opened the thread at its
 * tail and Enter walks up. A `truncated` answer says it holds more (`3 of 500+`).
 */
const findLabel = (input: { readonly index: number; readonly count: number; readonly truncated: boolean }): string => {
  if (input.count === 0 || input.index < 0) return '0 of 0'
  return `${String(input.count - input.index)} of ${String(input.count)}${input.truncated ? '+' : ''}`
}

/**
 * The bar's count while the server still searches or holds more. A running search keeps the count so far and adds the
 * `+` ("1 of 40+"); `No results` is said only once everything asked for was searched, and a failure has its own line.
 */
const findResultLabel = (input: {
  readonly query: string
  readonly index: number
  readonly count: number
  readonly truncated: boolean
  /** More matches may exist: a slice or an answer is still to come. */
  readonly more: boolean
  /** A request runs, or the messages still go on by themselves. */
  readonly searching: boolean
  /** The last request failed: nothing says the thread holds no match. */
  readonly failed: boolean
}): string => {
  if (input.query.trim() === '') return ''
  const plus = input.truncated || input.more || input.searching
  if (input.count > 0 && input.index >= 0) return `${String(input.count - input.index)} of ${String(input.count)}${plus ? '+' : ''}`
  if (input.failed) return ''
  if (input.searching) return 'Searching…'
  if (input.more) return 'No results yet'
  return 'No results'
}

/** The rules of the bar over a thread's timeline, kept pure so a test reads them without a page. */
export class FindInThread {
  /** What a new search starts with: the person's messages and the agent's, never tool output. */
  static readonly defaultKinds = findDefaultKinds
  static readonly max = maxFindMatches
  static readonly matches = findInThread
  static readonly keyOf = findKeyOf
  static readonly expand = expandHits
  static readonly combine = combineMatches
  static readonly merge = mergeFind
  static readonly initialIndex = initialFindIndex
  static readonly keepIndex = keepFindIndex
  static readonly step = stepFindIndex
  static readonly label = findLabel
  static readonly resultLabel = findResultLabel
}
