import { assert, describe, it } from '@effect/vitest'
import { agentExternalAccount } from '@notrecode/agent-runtime-contracts/accounts'
import { CallerGrant, type Participant, withInvocation } from '@notrecode/kernel/invocation'
import { Effect } from 'effect'
import { accountsAdd, accountsSelect } from '../src/contracts.ts'
import { accountsKernel } from './harness.ts'

/** What a paired device or a token carries: even `agent.run` and the lease operations themselves. */
const granted = Effect.provideService(CallerGrant, new Set(['agent.run', 'runs.start', 'accounts.select', 'agent.external.account']))
const ownerAgent: Participant = { id: 'agent:helper', kind: 'agent' }

/**
 * A subscription login is the owner's: a native `agent.turn` a grant started may use API keys or free routes, never the
 * owner's subscription accounts, and the lease is where that holds whatever path asked for it.
 */
describe('a subscription lease is the owner’s', () => {
  it.effect('a grant-rooted caller cannot lease a subscription account, and is told who can', () =>
    Effect.gen(function* () {
      const { kernel } = yield* accountsKernel()
      yield* kernel.invoke(accountsAdd, { id: 'cc-a', kind: 'claude' })
      const refusals = [
        yield* Effect.flip(kernel.invoke(accountsSelect, { kind: 'claude' }).pipe(granted)),
        yield* Effect.flip(kernel.invoke(agentExternalAccount, { agent: 'claude-code', threadId: 't1', exclude: [] }).pipe(granted)),
      ]
      for (const refused of refusals) {
        assert.strictEqual(refused._tag, 'OperationDenied')
        if (refused._tag !== 'OperationDenied') continue
        assert.include(refused.reason, 'subscription')
        assert.include(refused.reason, 'the installation owner, or a trigger, agent or task the owner started')
      }
    }),
  )

  it.effect('an API key stays leasable under a grant, and the owner’s own agent leases the subscription', () =>
    Effect.gen(function* () {
      const { kernel } = yield* accountsKernel()
      yield* kernel.invoke(accountsAdd, { id: 'cc-a', kind: 'claude' })
      const api = yield* Effect.flip(kernel.invoke(accountsSelect, { kind: 'api', provider: 'openai' }).pipe(granted))
      assert.notStrictEqual(api._tag, 'OperationDenied', 'no API account here, but the lease is not refused')
      const asAgent = withInvocation({ participant: ownerAgent, scope: {}, correlationId: 'turn-1' })
      assert.strictEqual((yield* kernel.invoke(accountsSelect, { kind: 'claude' }).pipe(asAgent)).account.id, 'cc-a')
    }),
  )
})
