import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { CallerGrant, withInvocation } from '@notrecode/kernel/invocation'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { Effect, Exit } from 'effect'
import {
  harnessFleetPlan,
  harnessFleetUpdate,
  harnessGrant,
  harnessGrantRevoke,
  harnessPeerEnroll,
  harnessPeerRemove,
  harnessPeers,
  harnessReceipts,
} from '../src/maintenance-contract.ts'
import { MaintenanceChannelFailure, MaintenancePeers } from '../src/maintenance.ts'
import { accountsKernel, withEnv } from './harness.ts'
import { type Workspace, workspace } from './update-workspace.ts'

/**
 * Two installations in one process, as a fleet of two: this machine coordinates and the other is the target. Each has its
 * own database, machine id and scratch CLI installs, so a grant, a plan and an installer run really happen on the target —
 * the coordinator never runs one. The link is the in-process channel a transport provides: it delivers the coordinator's
 * authenticated principal and a grant-holding token, and nothing here reaches the network.
 */

const coordinatorPrincipal = 'installation:coordinator'
const targetMachineId = 'machine-target'

interface Peer {
  readonly work: Workspace
  readonly kernel: KernelShape
}

/** The channel from the coordinator to the target: one authenticated call, as a transport would deliver it. */
const linkTo = (target: Peer) => ({
  invoke: (request: { readonly peer: { readonly peerId: string }; readonly operation: string; readonly input: unknown }) =>
    target.kernel.invokeEncoded(request.operation, request.input).pipe(
      withInvocation({ participant: { id: coordinatorPrincipal, kind: 'human' }, scope: {}, correlationId: 'fleet-test' }),
      Effect.provideService(CallerGrant, new Set(['harness.grants', 'harness.updatePlan', 'harness.update'])),
      withEnv(target.work.env),
      Effect.mapError(
        error =>
          new MaintenanceChannelFailure({
            peerId: request.peer.peerId,
            kind: 'lost' as const,
            message: `the target refused or failed the request: ${error._tag}`,
            hint: 'Check the target machine itself: its own refusal is what stopped it.',
          }),
      ),
    ),
})

const twoMachines = () =>
  Effect.gen(function* () {
    const targetWork = yield* workspace()
    const targetKernel = (yield* accountsKernel({ onlyNamedCli: true, accounts: { machineId: targetMachineId } })).kernel
    const coordinatorWork = yield* workspace()
    const coordinatorKernel = (yield* accountsKernel({ onlyNamedCli: true, accounts: { machineId: 'machine-coordinator' } })).kernel

    const target: Peer = { work: targetWork, kernel: targetKernel }
    return { target, coordinator: { work: coordinatorWork, kernel: coordinatorKernel } }
  })

const enroll = (coordinator: KernelShape, work: Workspace) =>
  coordinator
    .invoke(harnessPeerEnroll, {
      peerId: 'peer-target',
      kind: 'worker' as const,
      principal: coordinatorPrincipal,
      machineId: targetMachineId,
      confirm: true as const,
    })
    .pipe(withEnv(work.env))

const grantTo = (target: Peer) =>
  target.kernel
    .invoke(harnessGrant, { recipient: coordinatorPrincipal, note: 'the coordinating installation', confirm: true as const })
    .pipe(withEnv(target.work.env))

const withPeers = <A, E, R>(link: ReturnType<typeof linkTo>, effect: Effect.Effect<A, E, R>) => Effect.provideService(effect, MaintenancePeers, link)

describe('a fleet update across two machines', () => {
  it.live(
    'refuses a machine whose owner granted nothing, and runs the update on the target once it does',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const { target, coordinator } = yield* twoMachines()
          const link = linkTo(target)
          yield* enroll(coordinator.kernel, coordinator.work)
          // Enrolled is not granted: the row says so and names the command the target's owner runs.
          const ungranted = yield* withPeers(
            link,
            coordinator.kernel.invoke(harnessFleetPlan, { targetVersion: '2.1.400' }).pipe(withEnv(coordinator.work.env)),
          )
          assert.deepEqual(
            ungranted.machines.map(machine => [machine.peerId, machine.state, machine.grant, machine.machineId]),
            [['peer-target', 'no-grant', 'missing', targetMachineId]],
          )
          assert.include(ungranted.machines[0]?.hint ?? '', 'notre harness grant --recipient installation:coordinator')
          const refused = yield* withPeers(
            link,
            coordinator.kernel.invoke(harnessFleetUpdate, { planId: ungranted.planId, confirm: true as const }).pipe(withEnv(coordinator.work.env)),
          )
          assert.deepEqual(
            refused.outcomes.map(outcome => outcome.state),
            ['refused'],
          )
          // Nothing ran on either machine, and the coordinator keeps the refusal as a receipt.
          assert.deepEqual(yield* target.work.installerLog(), [])
          assert.deepEqual(yield* coordinator.work.installerLog(), [])
          const receipts = yield* coordinator.kernel.invoke(harnessReceipts, {}).pipe(withEnv(coordinator.work.env))
          assert.deepEqual(
            receipts.map(receipt => [receipt.state, receipt.machineId]),
            [['refused', targetMachineId]],
          )

          // The target's owner grants, and the same fleet plan becomes ready.
          yield* grantTo(target)
          const plan = yield* withPeers(link, coordinator.kernel.invoke(harnessFleetPlan, { targetVersion: '2.1.400' }).pipe(withEnv(coordinator.work.env)))
          assert.deepEqual(
            plan.machines.map(machine => [machine.state, machine.grant, machine.summary.ready]),
            [['ready', 'valid', 1]],
          )
          const report = yield* withPeers(
            link,
            coordinator.kernel.invoke(harnessFleetUpdate, { planId: plan.planId, confirm: true as const }).pipe(withEnv(coordinator.work.env)),
          )
          assert.deepEqual(
            report.outcomes.map(outcome => outcome.state),
            ['updated'],
          )
          // The target ran its own installer, exactly once; the coordinator ran none.
          assert.deepEqual(yield* target.work.installerLog(), ['install --global --ignore-scripts @anthropic-ai/claude-code@2.1.400'])
          assert.deepEqual(yield* coordinator.work.installerLog(), [])
          assert.strictEqual(yield* target.work.version('claude'), '2.1.400 (Claude Code)')
          // The receipt names the version the target reports, not an exit code.
          const after = yield* coordinator.kernel.invoke(harnessReceipts, {}).pipe(withEnv(coordinator.work.env))
          assert.deepEqual(
            after.map(receipt => receipt.state),
            ['updated', 'refused'],
          )
          assert.strictEqual(after[0]?.outcomes[0]?.verifiedVersion, '2.1.400')
          // Running the same approved plan again is idempotent on the target: nothing is installed twice.
          const again = yield* withPeers(
            link,
            coordinator.kernel.invoke(harnessFleetUpdate, { planId: plan.planId, confirm: true as const }).pipe(withEnv(coordinator.work.env)),
          )
          assert.deepEqual(
            again.outcomes.map(outcome => outcome.state),
            ['already-current'],
          )
          assert.deepEqual(yield* target.work.installerLog(), ['install --global --ignore-scripts @anthropic-ai/claude-code@2.1.400'])
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
    30_000,
  )

  it.live(
    'stops at once when the target revokes between the plan and the run',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const { target, coordinator } = yield* twoMachines()
          const link = linkTo(target)
          yield* enroll(coordinator.kernel, coordinator.work)
          const grant = yield* grantTo(target)
          const plan = yield* withPeers(link, coordinator.kernel.invoke(harnessFleetPlan, { targetVersion: '2.1.400' }).pipe(withEnv(coordinator.work.env)))
          assert.deepEqual(
            plan.machines.map(machine => machine.state),
            ['ready'],
          )
          // The target's owner revokes before the coordinator dispatches.
          yield* target.kernel.invoke(harnessGrantRevoke, { grantId: grant.grantId, confirm: true as const }).pipe(withEnv(target.work.env))
          const report = yield* withPeers(
            link,
            coordinator.kernel.invoke(harnessFleetUpdate, { planId: plan.planId, confirm: true as const }).pipe(withEnv(coordinator.work.env)),
          )
          assert.deepEqual(
            report.outcomes.map(outcome => outcome.state),
            ['refused'],
          )
          assert.deepEqual(yield* target.work.installerLog(), [])
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
    30_000,
  )

  it.live(
    'reports an unreachable machine as unreachable, and never falls back to a shell',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const { target, coordinator } = yield* twoMachines()
          yield* enroll(coordinator.kernel, coordinator.work)
          yield* grantTo(target)
          // A machine enrolled but with no channel at all: this installation has no transport to it.
          const unavailable = {
            invoke: () =>
              Effect.fail(
                new MaintenanceChannelFailure({
                  peerId: 'peer-target',
                  kind: 'unreachable' as const,
                  message: 'no channel reaches peer-target.',
                  hint: 'Pair it, then plan again.',
                }),
              ),
          }
          const plan = yield* withPeers(unavailable, coordinator.kernel.invoke(harnessFleetPlan, {}).pipe(withEnv(coordinator.work.env)))
          assert.deepEqual(
            plan.machines.map(machine => [machine.state, machine.reachable]),
            [['unreachable', false]],
          )
          const report = yield* withPeers(
            unavailable,
            coordinator.kernel.invoke(harnessFleetUpdate, { planId: plan.planId, confirm: true as const }).pipe(withEnv(coordinator.work.env)),
          )
          assert.deepEqual(
            report.outcomes.map(outcome => outcome.state),
            ['unreachable'],
          )
          assert.deepEqual(yield* target.work.installerLog(), [])
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
    30_000,
  )

  it.live(
    'refuses a plan it did not print, and one whose subset names an unknown machine',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const { target, coordinator } = yield* twoMachines()
          const link = linkTo(target)
          yield* enroll(coordinator.kernel, coordinator.work)
          const stale = yield* Effect.exit(
            withPeers(
              link,
              coordinator.kernel.invoke(harnessFleetUpdate, { planId: 'never-printed', confirm: true as const }).pipe(withEnv(coordinator.work.env)),
            ),
          )
          assert.isTrue(Exit.isFailure(stale))
          const plan = yield* withPeers(link, coordinator.kernel.invoke(harnessFleetPlan, {}).pipe(withEnv(coordinator.work.env)))
          const unknown = yield* Effect.exit(
            withPeers(
              link,
              coordinator.kernel
                .invoke(harnessFleetUpdate, { planId: plan.planId, peers: ['peer-elsewhere'], confirm: true as const })
                .pipe(withEnv(coordinator.work.env)),
            ),
          )
          assert.isTrue(Exit.isFailure(unknown))
          assert.include(JSON.stringify(Exit.isFailure(unknown) ? unknown.cause : {}), 'peer-elsewhere')
          // Enrolling and removing are the coordinator's own records: removal stops a machine appearing in a plan.
          yield* coordinator.kernel.invoke(harnessPeerRemove, { peerId: 'peer-target', confirm: true as const }).pipe(withEnv(coordinator.work.env))
          assert.deepEqual(yield* coordinator.kernel.invoke(harnessPeers, {}).pipe(withEnv(coordinator.work.env)), [])
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
    30_000,
  )
})
