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

/**
 * Whose turn a thread's agent is in: the person the running turn was started for, else the one of the thread's newest
 * turn, because a command-line agent's session goes on in the background after its turn. With `runId`, the person of
 * that one run of the thread instead (a run of another thread answers `Unknown`), and `until` caps what that run is
 * taken to have read at a point in time. `NoTurn` says the thread never had one; `Unknown` that there is one whose
 * person cannot be read, which no caller may take for the owner.
 */
export const agentTurnPerson = defineOperation({
  id: 'agent.turn.person',
  kind: 'query',
  seam: true,
  version: '1',
  description:
    'The person a thread’s turn runs for. Internal: the MCP server asks it for a call from a command-line agent, so the call acts for the person whose turn it serves; the agent loop answers it.',
  input: Schema.Struct({
    threadId: Schema.String,
    runId: Schema.optionalKey(
      Schema.String.annotate({ description: 'Answer for this run of the thread instead of the turn it serves now. A run of another thread answers Unknown.' }),
    ),
    until: Schema.optionalKey(
      Schema.Number.annotate({ description: 'With runId: only the messages written at or before this time (ms) count as read by the run.' }),
    ),
  }),
  output: Schema.Union([
    Schema.Struct({
      _tag: Schema.Literal('Person'),
      person: ParticipantSchema,
      onlyPerson: Schema.Boolean.annotate({
        description:
          'True when every message the turn reads was written by that person directly. False when someone else wrote one, or when the thread could not be read.',
      }),
      runId: Schema.String.annotate({ description: 'The run the answer is about.' }),
    }),
    Schema.Struct({ _tag: Schema.Literal('NoTurn') }),
    Schema.Struct({ _tag: Schema.Literal('Unknown') }),
  ]),
})

/**
 * Whether a message that `writer` wrote on a thread counts as written by `person`, because the writer passes on that
 * person's own turn: a helper a turn of the person started takes the person's words as its own. Internal: the agent loop
 * asks it once per message another writer than the person wrote when it reads a turn's input (`messageId` names that
 * message); delegation answers it for a helper's brief, about the coordinator's run that posted that very brief. Without
 * an answerer nothing is vouched.
 */
export const agentTurnVouches = defineOperation({
  id: 'agent.turn.vouches',
  kind: 'query',
  seam: true,
  version: '1',
  description:
    'Whether one message that writer wrote in a thread counts as written by person, because the writer passes on that person’s own turn. Internal: the agent loop asks it once per message another writer than the person wrote; delegation answers it for a helper’s brief, about the coordinator’s run that posted that brief.',
  input: Schema.Struct({
    threadId: Schema.String,
    writer: ParticipantSchema,
    person: ParticipantSchema,
    messageId: Schema.String.annotate({ description: 'The message being judged.' }),
  }),
  output: Schema.Struct({ vouched: Schema.Boolean }),
})
