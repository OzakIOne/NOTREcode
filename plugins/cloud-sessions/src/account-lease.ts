import { agentExternalAccount } from '@notrecode/agent-runtime-contracts/accounts'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { Effect } from 'effect'
import { CloudSessionRefused } from './contracts.ts'

/**
 * The lease of one message: the official CLI of `agent`, signed in as exactly `account` from its own config folder `home`,
 * on this machine. A lease that names another account, or no folder, is a refusal: never another account and never the
 * machine's own sign-in.
 */
export const leaseAs = Effect.fn('cloud account lease')(function* (
  agent: 'codex' | 'claude',
  home: 'CODEX_HOME' | 'CLAUDE_CONFIG_DIR',
  account: string,
  threadId: string,
) {
  const kernel = yield* Kernel
  const only = 'This session takes that account only, so nothing was sent.'
  const lease = yield* kernel.invoke(agentExternalAccount, { agent, threadId, exclude: [], requiredAccount: account, strictQuota: true }).pipe(
    Effect.mapError(error =>
      error._tag === 'ExternalAccountUnavailable'
        ? new CloudSessionRefused({ message: `${account} cannot be used now: ${error.message}. ${only}`, hint: error.hint })
        : new CloudSessionRefused({
            message: `Whether ${account} can be used could not be read. ${only}`,
            hint: 'Check that the ai-accounts plugin is on: `notre accounts list`.',
          }),
    ),
  )
  if (lease.account !== account || !lease.environment[home] || (lease.host !== undefined && lease.host !== 'local'))
    return yield* new CloudSessionRefused({
      message: `${account} is not usable on this machine. ${only}`,
      hint: '`notre accounts list` shows where each account is signed in.',
    })

  return lease
})
