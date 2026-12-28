import { Schema } from 'effect'

/**
 * The schemas of the find bar that the thread view's first load reads: the kinds it searches and a match. The rules of
 * the bar live in `find-in-thread.ts`, loaded with the bar (`find-steps.ts`).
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

/** What a new search starts with: the person's messages and the agent's, never tool output. */
export const findDefaultKinds: ReadonlyArray<FindKind> = ['user', 'agent']
