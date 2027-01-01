import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { type Invocation, withInvocation } from '@notrecode/kernel/invocation'
import { makeKernel } from '@notrecode/kernel/kernel'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { Effect, Option } from 'effect'
import { ToolchainOperations } from '../src/operations.ts'

/** No process service here, so a caller who gets past the check meets that next and nothing is ever run. */
const upgradeAs = (participant: Invocation['participant']) =>
  Effect.gen(function* () {
    const kernel = yield* makeKernel([])

    return yield* ToolchainOperations.upgrade({ spawner: Option.none(), project: null, upgrades: false, input: { tool: 'git' } }).pipe(
      withInvocation({ participant, scope: {}, correlationId: 'toolchain-person-only' }),
      Effect.provideService(Kernel, kernel),
      Effect.flip,
      Effect.map(refused => refused.message),
    )
  }).pipe(Effect.scoped)

describe('toolchain.update', () => {
  it.effect('is for a person: an agent outside a full-access turn and someone acting for a person are refused before anything is read', () =>
    Effect.gen(function* () {
      const owner = { id: 'local', kind: 'human' } as const
      const refusal = 'Ask the person to upgrade it with `notre toolchain update <tool> --apply`.'
      assert.include(yield* upgradeAs({ id: 'agent:default', kind: 'agent', onBehalfOf: owner }), refusal)
      assert.include(yield* upgradeAs({ id: 'bob', kind: 'human', onBehalfOf: owner }), refusal)
      assert.notInclude(yield* upgradeAs(owner), refusal)
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
