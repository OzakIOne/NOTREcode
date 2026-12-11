import type { Message as ThreadMessage } from '@maocode/threads/contracts'
import { Schema } from 'effect'

/**
 * Find in thread: the rules of the bar over a thread's timeline, kept pure so a test reads them without a page. The
 * thread view reads a whole thread when the bar opens (the pages above the loaded window one at a time), then answers
 * from the messages it holds; this module says which messages and occurrences match, where a new search lands, and how
 * a step wraps. Ported from dshfiles' `ThreadFindModel` (MIT, `@dshfiles/chat` `thread-find-model.ts`): the reader opens
 * a long thread at its tail, so `1 of 12` is the newest match and Enter walks older, Shift+Enter newer.
 */

/** What the bar searches: the people's messages, the agent's answers, or the tool calls and their output. */
export const FindKind = Schema.Literals(['user', 'agent', 'tools'])
export type FindKind = typeof FindKind.Type

/** One match: the message it sits in, and where inside that message. */
export const FindMatch = Schema.Struct({
  messageId: Schema.String,
  seq: Schema.Int,
  /** Which occurrence of the query, 0-based, inside the message's text or the tool call it names. */
  occurrence: Schema.Int,
  /** The tool call whose content holds the match; `''` for a message's own text. */
  callId: Schema.String,
})
export type FindMatch = typeof FindMatch.Type

/** What a query answers over a thread's messages. */
export interface FindAnswer {
  readonly matches: ReadonlyArray<FindMatch>
  /** The thread holds more matches than the bar lists; `count` stops at `maxFindMatches`. */
  readonly truncated: boolean
}

/** Matches one query lists at most: a bound on a one-letter query in a huge thread, never on a normal search. */
const maxFindMatches = 500

/** Every occurrence of `needle` in `haystack`, 0-based, non-overlapping, case-insensitive. */
const occurrencesOf = (haystack: string, needle: string): ReadonlyArray<number> => {
  const found: Array<number> = []
  const lower = haystack.toLowerCase()
  let from = lower.indexOf(needle)
  while (from !== -1) {
    found.push(from)
    from = lower.indexOf(needle, from + needle.length)
  }
  return found
}

/** The text of a message's `Text` parts, joined as the timeline draws them. */
const textOf = (message: ThreadMessage): string => message.parts.flatMap(part => (part._tag === 'Text' ? [part.text] : [])).join('\n')

/** The content a tool call or its result holds, as text: its name, its input and its output (JSON, as stored). */
const contentOf = (part: Extract<ThreadMessage['parts'][number], { readonly _tag: 'ToolCall' | 'ToolResult' }>): string =>
  part._tag === 'ToolCall' ? `${part.tool} ${JSON.stringify(part.input)}` : JSON.stringify(part.output)

/**
 * Every match of `query` in `messages`, oldest first, in the scopes `kinds` names: a person's message text under
 * `user`, the agent's under `agent`, and tool calls with their output under `tools`. A tool match names the call it sits
 * in so the view can open its row. An empty query matches nothing.
 */
const findInThread = (input: {
  readonly messages: ReadonlyArray<ThreadMessage>
  readonly query: string
  readonly kinds: ReadonlyArray<FindKind>
}): FindAnswer => {
  const needle = input.query.trim().toLowerCase()
  if (needle === '') return { matches: [], truncated: false }
  const scopes = new Set(input.kinds)
  const matches: Array<FindMatch> = []
  for (const message of input.messages) {
    const scope = message.author.kind === 'human' ? 'user' : 'agent'
    if (scopes.has(scope))
      for (const [occurrence] of occurrencesOf(textOf(message), needle).entries()) {
        if (matches.length >= maxFindMatches) return { matches, truncated: true }
        matches.push({ messageId: message.id, seq: message.seq, occurrence, callId: '' })
      }
    if (!scopes.has('tools')) continue
    for (const part of message.parts) {
      if (part._tag !== 'ToolCall' && part._tag !== 'ToolResult') continue
      for (const [occurrence] of occurrencesOf(contentOf(part), needle).entries()) {
        if (matches.length >= maxFindMatches) return { matches, truncated: true }
        matches.push({ messageId: message.id, seq: message.seq, occurrence, callId: part.callId })
      }
    }
  }
  return { matches, truncated: false }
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
 * "3 of 12": the position counted from the newest match, as dshfiles words it, since the reader opened the thread at its
 * tail and Enter walks up. A `truncated` answer says it holds more (`3 of 500+`).
 */
const findLabel = (input: { readonly index: number; readonly count: number; readonly truncated: boolean }): string => {
  if (input.count === 0 || input.index < 0) return '0 of 0'
  return `${String(input.count - input.index)} of ${String(input.count)}${input.truncated ? '+' : ''}`
}

/** The rules of the bar over a thread's timeline, kept pure so a test reads them without a page. */
export class FindInThread {
  /** What a new search starts with: the person's messages and the agent's, never tool output. */
  static readonly defaultKinds: ReadonlyArray<FindKind> = ['user', 'agent']
  static readonly matches = findInThread
  static readonly initialIndex = initialFindIndex
  static readonly step = stepFindIndex
  static readonly label = findLabel
}
