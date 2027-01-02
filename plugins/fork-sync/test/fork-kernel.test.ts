import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@notrecode/kernel/invocation'
import { makeKernel } from '@notrecode/kernel/kernel'
import { agent, human } from '@notrecode/kernel-test/invocation'
import { Effect } from 'effect'
import { forkStatus, forkSync } from '../src/contracts.ts'
import { forkSyncPlugin } from '../src/index.ts'
import { personOnlyPlugin } from '@notrecode/runtime-contracts/person-only'

/**
 * Owner round 26 (item 5): syncing rewrites the checkout the server runs from, so only a person may ask for it (golden
 * rule 12); an agent reads the fork's status like anyone else.
 */
const asAgent = withInvocation(agent('agent:builder', { scope: { thread: 'th-1' }, correlationId: 'turn-1' }))

describe('fork-sync through the kernel', () => {
  it.effect('refuses a sync an agent asks for, naming who may, and lets an agent read the status', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([personOnlyPlugin, forkSyncPlugin({ checkout: '/nonexistent/notrecode' })])
      const refused = yield* Effect.flip(kernel.invoke(forkSync, { confirm: true }).pipe(asAgent))
      assert.strictEqual(refused._tag, 'OperationDenied')
      assert.include(JSON.stringify(refused), 'Ask the person to sync it with `notre fork sync --yes`')
      const relayed = yield* Effect.flip(
        kernel.invoke(forkSync, { confirm: true }).pipe(withInvocation(human('bob', { onBehalfOf: { id: 'alice', kind: 'human' } }))),
      )
      assert.include(JSON.stringify(relayed), 'Ask the person to sync it with `notre fork sync --yes`')
      // A person gets past the guard: here the checkout is missing, which the engine says.
      const missing = yield* Effect.flip(kernel.invoke(forkSync, { confirm: true }))
      assert.include(missing.message, 'does not run from a checkout')
      const status = yield* kernel.invoke(forkStatus, {}).pipe(asAgent)
      assert.strictEqual(status.kind, 'none')
      assert.include(status.next ?? '', '/nonexistent/notrecode does not exist')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
