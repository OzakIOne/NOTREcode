import { defineOperation } from '@maocode/kernel'
import { Schema } from 'effect'

const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))

/** How the newest turn after the reader's place ended: `needs-you` waits on a person (an approval, a question). */
export const CatchUpStatus = Schema.Literals(['done', 'failed', 'needs-you', 'running', 'unknown'])
export type CatchUpStatus = typeof CatchUpStatus.Type

/** What happened in a thread after one reader's place, counted from its messages: no model writes any of it. */
export const Recap = Schema.Struct({
  threadId: Schema.String,
  /** The seq the recap starts after: the reader's place. */
  after: Count,
  /** Messages after the place that someone else posted. */
  messages: Count,
  /** Agent turns that posted after the place. */
  turns: Count,
  toolCalls: Count,
  /** Files those turns edited (`turns.summary`); empty when the agent loop is off. */
  changedFiles: Schema.Array(Schema.String),
  status: CatchUpStatus,
  /** The newest turn after the place (its `agent.turn` run id); null when no turn posted. */
  runId: Schema.NullOr(Schema.String),
  /** Subagents that newest turn started and that still run (`delegation.turnChildren`); 0 without the delegation plugin. */
  subagentsRunning: Count,
  /** The first line of the newest agent answer after the place (a turn's stamped message); empty when there is none. */
  lastAnswer: Schema.String,
  /** When the first new message was posted; null when nothing is new. */
  since: Schema.NullOr(Schema.Number),
  /** False past 10 000 new messages: the counts are a floor, the status and last answer still the newest. */
  complete: Schema.Boolean,
})
export type Recap = typeof Recap.Type

export class CatchUpUnavailable extends Schema.TaggedError<CatchUpUnavailable>()('CatchUpUnavailable', {
  message: Schema.String,
  hint: Schema.String,
}) {}

export const catchUpRecap = defineOperation({
  id: 'catchUp.recap',
  kind: 'query',
  description:
    "What happened in a thread since the caller last read it: turns, tool calls, changed files, how the newest turn ended (done, failed, needs you), how many of its subagents still run and the first line of the last answer. Counted from the thread's messages, no model. `after` overrides the caller's place (`threads.seen`). Read-only.",
  input: Schema.Struct({
    threadId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)).annotate({ description: 'Thread id, as `mao threads list` prints it.' }),
    after: Schema.optionalKey(
      Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).annotate({
        description: 'Start after this message seq; default the caller’s place (`threads.seen`).',
      }),
    ),
  }),
  output: Recap,
  error: CatchUpUnavailable,
})

export const operations = [catchUpRecap] as const
