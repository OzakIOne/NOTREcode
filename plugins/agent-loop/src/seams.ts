import { defineOperation } from '@notrecode/kernel/operation'
import { Context, Effect, Schema } from 'effect'

/**
 * Seams other plugins (external hooks, policies) use to talk back to the model during a turn. Kept free of the loop's
 * own imports so a plugin can depend on them without loading the agent loop.
 */

/** One note for the model about the tool call that just ran: a hook's block reason or its additional context. */
export interface ToolFeedbackNote {
  readonly source: string
  readonly kind: 'block' | 'context'
  readonly text: string
}

export interface ToolFeedbackShape {
  /** Adds a note to the tool result the model reads; outside an agent tool call it is dropped. */
  readonly add: (note: ToolFeedbackNote) => Effect.Effect<void>
}

/**
 * Provided by the agent loop around each tool call it runs. A `finalize` on the tool's operation (which runs in the same
 * fiber) adds notes; the loop puts them in the tool result. The default, outside a tool call, drops them.
 */
export const ToolFeedback = Context.Reference<ToolFeedbackShape>('notrecode/agent-loop/ToolFeedback', {
  defaultValue: () => ({ add: () => Effect.void }),
})

const StopCheckInput = Schema.Struct({
  runId: Schema.String,
  threadId: Schema.String,
  agent: Schema.String,
  step: Schema.Int,
  /** True when an earlier check in this turn already kept it going (Claude Code's `stop_hook_active`): avoid loops. */
  stopHookActive: Schema.Boolean,
})
type StopCheckInput = typeof StopCheckInput.Type

export const StopCheckOutput = Schema.Struct({
  /** Keep the turn going: `reason` is posted to the thread and the model answers it. */
  continue: Schema.Boolean,
  reason: Schema.NullOr(Schema.String),
})
export type StopCheckOutput = typeof StopCheckOutput.Type

/**
 * Asked when an agent turn is about to stop. The agent loop answers `{ continue: false }`; a plugin `finalize` may answer
 * `{ continue: true, reason }` to keep the turn going, at most `maxStopContinues` times per turn. Changes nothing itself.
 */
export const agentStopCheck = defineOperation({
  id: 'agent.stopCheck',
  kind: 'query',
  description:
    'Asked when an agent turn is about to stop; a plugin may answer continue: true with a reason to keep the turn going (bounded per turn). Changes nothing.',
  input: StopCheckInput,
  output: StopCheckOutput,
})
