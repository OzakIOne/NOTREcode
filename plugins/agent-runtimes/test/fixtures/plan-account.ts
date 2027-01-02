/**
 * The one account a server in a process of its own leases (`turn-server.ts`, its `plugins`): the account a case's own
 * server calls spent, so a turn that server started stops on its plan once another server follows it. A case cannot hand
 * a plugin value to that process, so the module builds itself from the options the server boots with, and its profile
 * lives beside the home both servers serve.
 */
import { agentExternalAccount, type ExternalAccountLease } from '@notrecode/agent-runtime-contracts/accounts'
import { contribute } from '@notrecode/kernel/contribution'
import { definePlugin } from '@notrecode/kernel/plugin'
import { Effect } from 'effect'
import type { TurnServerPluginModule } from '../turn-server.ts'

/** The account that server leases, and the one every case's plan fixture spends in its own process. */
export const leasedAccount = 'first'

const onePlanAccount: TurnServerPluginModule = options => {
  const lease = (account: string): ExternalAccountLease => ({ account, environment: { CLAUDE_CONFIG_DIR: `${options.home}/profiles/${account}` } })

  return definePlugin({
    id: 'fixture-plan-account',
    version: '1.0.0',
    operations: [agentExternalAccount],
    setup: Effect.succeed([
      contribute(agentExternalAccount).impl({
        name: 'one',
        run: request => Effect.as(Effect.void, lease(request.requiredAccount ?? leasedAccount)),
      }),
    ]),
  })
}

export default onePlanAccount
