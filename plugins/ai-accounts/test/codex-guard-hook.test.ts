import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { agentCodexGuardHook } from '@notrecode/agent-runtime-contracts/accounts'
import { guardHookPersonOnly } from '@notrecode/agent-runtime-contracts/guard-hook-caller'
import { contribute } from '@notrecode/kernel/contribution'
import { CallerGrant, CurrentInvocation } from '@notrecode/kernel/invocation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { Effect } from 'effect'
import { accountsGuardHook, accountsGuardHookRevoke, accountsGuardHookTrust } from '../src/panel-contracts.ts'
import { accountsAdd } from '../src/contracts.ts'
import { accountsKernel } from './harness.ts'

const agent = { participant: { id: 'agent-1', kind: 'agent' as const }, scope: {}, correlationId: 't1' }

/** A Codex runtime that keeps the trust in memory, with the check every runtime registers beside its answer. */
const codexInMemory = () => {
  let state: 'trusted' | 'untrusted' = 'untrusted'
  return definePlugin({
    id: 'codex-in-memory',
    version: '1.0.0',
    operations: [agentCodexGuardHook],
    setup: Effect.succeed([
      guardHookPersonOnly,
      contribute(agentCodexGuardHook).impl({
        name: 'memory',
        run: input =>
          Effect.sync(() => {
            if (input.action !== 'status') state = input.action === 'trust' ? 'trusted' : 'untrusted'
            return { state, command: 'guard' }
          }),
      }),
    ]),
  })
}

describe('accounts.guardHook', () => {
  it.effect('a person trusts and revokes through the account, and so does a credential granted that action', () =>
    Effect.gen(function* () {
      const { kernel } = yield* accountsKernel({ plugins: [codexInMemory()] })
      yield* kernel.invoke(accountsAdd, { id: 'work', kind: 'codex' })
      const status = Effect.map(kernel.invoke(accountsGuardHook, { account: 'work' }), answer => answer.state)

      assert.strictEqual((yield* kernel.invoke(accountsGuardHookTrust, { account: 'work' })).state, 'trusted')
      assert.strictEqual(yield* status.pipe(Effect.provideService(CurrentInvocation, agent)), 'trusted')
      assert.strictEqual((yield* kernel.invoke(accountsGuardHookRevoke, { account: 'work', confirm: true })).state, 'untrusted')

      const granted = kernel.invoke(accountsGuardHookTrust, { account: 'work' }).pipe(Effect.provideService(CallerGrant, new Set(['accounts.guardHook.trust'])))
      assert.strictEqual((yield* granted).state, 'trusted')

      const direct = yield* Effect.flip(
        kernel.invoke(agentCodexGuardHook, { codexHome: '/any', action: 'revoke' }).pipe(Effect.provideService(CurrentInvocation, agent)),
      )
      assert.strictEqual(direct._tag, 'OperationDenied')
      assert.strictEqual(yield* status, 'trusted')
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('only a person changes which hooks a Codex home trusts; with no Codex runtime the status says how to get one', () =>
    Effect.gen(function* () {
      const { kernel } = yield* accountsKernel()
      yield* kernel.invoke(accountsAdd, { id: 'work', kind: 'codex' })
      yield* kernel.invoke(accountsAdd, { id: 'claude-work', kind: 'claude' })

      const trust = yield* Effect.flip(kernel.invoke(accountsGuardHookTrust, { account: 'work' }).pipe(Effect.provideService(CurrentInvocation, agent)))
      assert.strictEqual(trust._tag, 'OperationDenied')
      const relayed = yield* Effect.flip(
        kernel.invoke(accountsGuardHookTrust, { account: 'work' }).pipe(
          Effect.provideService(CurrentInvocation, {
            participant: { id: 'bob', kind: 'human', onBehalfOf: { id: 'alice', kind: 'human' } },
            scope: {},
            correlationId: 'relayed',
          }),
        ),
      )
      assert.strictEqual(relayed._tag, 'OperationDenied')
      const revoke = yield* Effect.flip(
        kernel
          .invoke(accountsGuardHookRevoke, { account: 'work', confirm: true })
          .pipe(Effect.provideService(CallerGrant, new Set(['accounts.guardHook.trust']))),
      )
      assert.strictEqual(revoke._tag, 'OperationDenied')

      const status = yield* kernel.invoke(accountsGuardHook, { account: 'work' })
      assert.strictEqual(status.state, 'unavailable')
      assert.match(status.hint ?? '', /notre plugins enable agent-runtimes/)

      const granted = yield* kernel
        .invoke(accountsGuardHookTrust, { account: 'work' })
        .pipe(Effect.provideService(CallerGrant, new Set(['accounts.guardHook.trust'])))
      assert.strictEqual(granted.state, 'unavailable')

      const notCodex = yield* Effect.flip(kernel.invoke(accountsGuardHook, { account: 'claude-work' }))
      assert.strictEqual(notCodex._tag, 'InvalidAccount')
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
