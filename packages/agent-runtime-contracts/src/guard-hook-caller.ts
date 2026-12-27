import { contribute, Verdict } from '@notrecode/kernel/contribution'
import { CallerGrant, callerRootedAtOwner, CurrentInvocation, Participants } from '@notrecode/kernel/invocation'
import { Effect } from 'effect'
import { agentCodexGuardHook } from './accounts.ts'

/**
 * Trusting a hook lets it run on every shell command of that Codex home, so only the person at this machine (or a
 * credential the server granted `accounts.guardHook.<action>` by name) changes it: never an agent, a guest or a project
 * config. The account actions and the runtime's own operation ask this one check.
 */
export const guardHookCaller = Effect.fn('codex guard hook caller check')(function* (action: 'trust' | 'revoke') {
  const participant = (yield* CurrentInvocation).participant
  const refused = Verdict.deny(
    `only a person at this installation may change which hooks Codex trusts (${participant.kind} ${participant.id} asked). Run \`notre accounts guard-hook ${action} <account>\` yourself, or press ${action === 'trust' ? 'Trust' : 'Revoke'} in Settings › AI accounts.`,
  )
  if (!Participants.actsAsPerson(participant)) return refused
  if (yield* callerRootedAtOwner) return Verdict.allow

  return (yield* CallerGrant)?.has(`accounts.guardHook.${action}`) === true ? Verdict.allow : refused
})

/** What every runtime that answers `agent.codex.guardHook` registers beside its answer: anyone reads, a person changes. */
export const guardHookPersonOnly = contribute(agentCodexGuardHook).admit({
  name: 'person-only',
  guard: input => (input.action === 'status' ? Effect.succeed(Verdict.allow) : guardHookCaller(input.action)),
})
