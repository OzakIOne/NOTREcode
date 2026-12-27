import { CurrentInvocation, type Participant } from '@notrecode/kernel/invocation'
import { Context, Effect } from 'effect'
import { isGuestSubject } from './guests.ts'

/**
 * The agent whose turn an MCP client serves, as `agent:<id>`: said by the runtime that started the client, on the owner's
 * credential. The client's own name (`mcp:claude-code`) is what it calls itself, so nothing is granted on it.
 */
export const TurnAgent = Context.Reference<string | undefined>('notrecode/TurnAgent', { defaultValue: () => undefined })

/** Whether anyone in the chain is a guest or comes from another installation. */
export const fromOutside = (participant: Participant): boolean => {
  for (let each: Participant | undefined = participant; each !== undefined; each = each.onBehalfOf)
    if (each.installation !== undefined || isGuestSubject(each.id)) return true

  return false
}

/**
 * The agent of this installation that makes this call, as `agent:<id>`: NOTREcode's own, or one a CLI's turn runs. None for a
 * person, for an MCP client no turn started, and for an agent that acts for a guest or for another installation.
 */
export const callingAgent: Effect.Effect<string | undefined> = /* @__PURE__ */ Effect.gen(function* () {
  const { participant } = yield* CurrentInvocation
  if (fromOutside(participant)) return undefined
  if (participant.kind === 'agent') return participant.id

  return participant.kind === 'mcp' ? yield* TurnAgent : undefined
})
