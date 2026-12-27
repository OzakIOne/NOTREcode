import { ParticipantSchema } from '@notrecode/kernel/delegation'
import { defineOperation } from '@notrecode/kernel/operation'
import { Schema } from 'effect'

/**
 * Whether what `writer` writes on a thread may be read by the turn that runs there for `user` (owner 2026-12-26). A turn
 * acts with the rights of the person it runs for, so a message of someone with fewer rights starts a turn of its own,
 * for its writer. The loop has no roles to compare: alone it lets every message in, and membership wraps the seam with
 * the comparison.
 */
export const agentTurnAdmits = defineOperation({
  id: 'agent.turn.admits',
  kind: 'query',
  seam: true,
  version: '1',
  description:
    'Whether a message of one person may join the turn that runs on a thread for another. Internal: the agent loop and the message queue ask it before a message joins a running turn; membership answers it by comparing what the two may do.',
  input: Schema.Struct({ threadId: Schema.String, writer: ParticipantSchema, user: ParticipantSchema }),
  output: Schema.Struct({
    joins: Schema.Boolean,
    startsAs: Schema.optionalKey(ParticipantSchema).annotate({
      description: 'Who the turn that reads the writer’s messages runs for, when that is not the writer: a chat bridge answers its guests itself.',
    }),
  }),
})
