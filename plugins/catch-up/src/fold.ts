import type { Message } from '@maocode/threads/contracts'
import { Schema } from 'effect'
import type { CatchUpStatus, Recap } from './contracts.ts'

/** One agent turn as `turns.summary` reports it: only the fields the recap reads. */
export const TurnRow = Schema.Struct({
  runId: Schema.String,
  state: Schema.String,
  startedAt: Schema.Number,
  counts: Schema.Struct({ edited: Schema.Array(Schema.String) }),
})
export type TurnRow = typeof TurnRow.Type

const StepStamp = Schema.Struct({ runId: Schema.String })
const decodeStamp = Schema.decodeUnknownOption(StepStamp)

const answerCut = 200

const statusOf = (state: string): CatchUpStatus => {
  switch (state) {
    case 'completed':
      return 'done'
    case 'failed':
    case 'cancelled':
      return 'failed'
    case 'waitingApproval':
    case 'waiting':
    case 'paused':
      return 'needs-you'
    case 'queued':
    case 'running':
      return 'running'
    default:
      return 'unknown'
  }
}

const runOf = (message: Message) =>
  message.parts.flatMap(part => {
    if (part._tag !== 'Extension' || part.kind !== 'agent.step') return []
    const stamp = decodeStamp(part.data)
    return stamp._tag === 'Some' ? [stamp.value.runId] : []
  })

const firstLine = (text: string) =>
  (
    text
      .split('\n')
      .map(line => line.trim())
      .find(line => line !== '') ?? ''
  ).slice(0, answerCut)

/** An agent turn's answer: a message its steps stamped. A trigger's report (the subagents' results) is not one. */
const answerOf = (message: Message) =>
  runOf(message).length === 0 ? '' : firstLine(message.parts.flatMap(part => (part._tag === 'Text' ? [part.text] : [])).join('\n'))

/**
 * The recap of a thread after one reader's place: the messages after `after` that someone other than `me` posted, the
 * agent turns that posted them (by their step stamps), their tool calls, and, from `turns`, how the newest one ended and
 * the files they edited. A pure fold, so the same messages always read the same.
 */
export const foldRecap = (input: {
  readonly threadId: string
  readonly after: number
  readonly me: string
  readonly messages: ReadonlyArray<Message>
  readonly turns: ReadonlyArray<TurnRow>
  /** Whether `messages` holds every message after the place; false when only the first pages and the newest were read. */
  readonly complete?: boolean
}): Recap => {
  const others = input.messages.filter(message => message.seq > input.after && message.author.id !== input.me)
  const runs = new Set(others.flatMap(runOf))
  const turns = input.turns.filter(turn => runs.has(turn.runId)).toSorted((left, right) => right.startedAt - left.startedAt)
  const answer =
    others
      .toReversed()
      .map(answerOf)
      .find(line => line !== '') ?? ''
  return {
    threadId: input.threadId,
    after: input.after,
    messages: others.length,
    turns: runs.size,
    toolCalls: others.reduce((sum, message) => sum + message.parts.filter(part => part._tag === 'ToolCall').length, 0),
    changedFiles: [...new Set(turns.flatMap(turn => turn.counts.edited))].toSorted(),
    status: turns[0] === undefined ? 'unknown' : statusOf(turns[0].state),
    runId: turns[0]?.runId ?? null,
    subagentsRunning: 0,
    lastAnswer: answer,
    since: others[0]?.at ?? null,
    complete: input.complete ?? true,
  }
}
