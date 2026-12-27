import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { CallerGrant, withInvocation } from '@notrecode/kernel/invocation'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { type OperationDef, type UnaryKind } from '@notrecode/kernel/operation'
import { Effect, Exit } from 'effect'
import { harnessGrant, harnessGrants, harnessGrantRevoke } from '../src/maintenance-contract.ts'
import { harnessUpdatePlan } from '../src/version-update-contract.ts'
import { accountsKernel, withEnv } from './harness.ts'
import { workspace } from './update-workspace.ts'

/**
 * Maintenance consent on one installation: the owner at the keyboard grants and revokes, and a caller a transport
 * authenticated is refused until a grant covers it — for the plan read and for the update itself. The identity comes from
 * the kernel's invocation, never from an input field.
 */

const coordinatorPrincipal = 'installation:coordinator'

const invoke = <I, O, E>(kernel: KernelShape, operation: OperationDef<I, O, E, UnaryKind>, input: I, env: Record<string, string>) =>
  kernel.invoke(operation, input).pipe(withEnv(env))

/** The same kernel, called as the machine a transport authenticated: a grant-holding token and a named principal. */
const asTransport = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.provideService(
    withInvocation({ participant: { id: coordinatorPrincipal, kind: 'human' }, scope: {}, correlationId: 'remote' })(effect),
    CallerGrant,
    new Set(['harness.grants', 'harness.updatePlan', 'harness.update']),
  )

describe('maintenance consent on this machine', () => {
  it.live(
    'grants, lists and revokes, and a remote caller needs a grant before any plan or update',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const work = yield* workspace()
          const { kernel } = yield* accountsKernel({ onlyNamedCli: true, accounts: { machineId: 'machine-consent' } })
          // No grant yet: a transport-authenticated caller is refused, and the hint names the command that would allow it.
          const refused = yield* Effect.exit(asTransport(invoke(kernel, harnessUpdatePlan, {}, work.env)))
          assert.isTrue(Exit.isFailure(refused))
          assert.include(JSON.stringify(Exit.isFailure(refused) ? refused.cause : {}), 'notre harness grant')
          assert.deepEqual(yield* work.installerLog(), [])
          // The owner issues a grant, restricted to one CLI and one short lifetime.
          const grant = yield* invoke(
            kernel,
            harnessGrant,
            { recipient: coordinatorPrincipal, providers: ['claude' as const], ttlMs: 60_000, confirm: true as const },
            work.env,
          )
          assert.include(grant, { machineId: 'machine-consent', recipient: coordinatorPrincipal, revokedAt: null })
          assert.deepEqual(grant.providers, ['claude'])
          assert.deepEqual(
            (yield* invoke(kernel, harnessGrants, {}, work.env)).grants.map(each => each.grantId),
            [grant.grantId],
          )
          // Under the grant the same remote read answers, for the CLI it covers.
          const plan = yield* asTransport(invoke(kernel, harnessUpdatePlan, { providers: ['claude' as const], targetVersion: '2.1.400' }, work.env))
          assert.strictEqual(plan.targets.length, 1)
          // A CLI the grant does not cover stays refused.
          const uncovered = yield* Effect.exit(asTransport(invoke(kernel, harnessUpdatePlan, { providers: ['codex' as const] }, work.env)))
          assert.isTrue(Exit.isFailure(uncovered))
          assert.include(JSON.stringify(Exit.isFailure(uncovered) ? uncovered.cause : {}), 'uncovered')
          // Revoking stops it at once: the next remote read is refused again.
          yield* invoke(kernel, harnessGrantRevoke, { grantId: grant.grantId, confirm: true as const }, work.env)
          const afterRevoke = yield* Effect.exit(asTransport(invoke(kernel, harnessUpdatePlan, { providers: ['claude' as const] }, work.env)))
          assert.isTrue(Exit.isFailure(afterRevoke))
          assert.include(JSON.stringify(Exit.isFailure(afterRevoke) ? afterRevoke.cause : {}), 'revoked')
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
    20_000,
  )

  it.live(
    'answers a caller that is not the owner with a refusal, storing nothing',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const work = yield* workspace()
          const { kernel } = yield* accountsKernel({ onlyNamedCli: true, accounts: { machineId: 'machine-consent' } })
          const asGuest = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
            Effect.provideService(
              withInvocation({ participant: { id: 'installation:guest', kind: 'human' }, scope: {}, correlationId: 'guest' })(effect),
              CallerGrant,
              new Set(['harness.grant']),
            )
          const refused = yield* Effect.exit(asGuest(invoke(kernel, harnessGrant, { recipient: 'installation:guest', confirm: true as const }, work.env)))
          assert.isTrue(Exit.isFailure(refused))
          assert.include(JSON.stringify(Exit.isFailure(refused) ? refused.cause : {}), "not this installation's owner")
          assert.deepEqual((yield* invoke(kernel, harnessGrants, {}, work.env)).grants, [])
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
    20_000,
  )
})
