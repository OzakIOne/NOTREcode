import * as NodeServices from '@effect/platform-node/NodeServices'
import * as NodeSocket from '@effect/platform-node/NodeSocket'
import { assert, describe, it } from '@effect/vitest'
import { Kernel, type KernelShape } from '@notrecode/kernel/kernel-service'
import { envSecrets } from '@notrecode/models'
import { layerStaticTokens, serve } from '@notrecode/transport'
import { Effect, Layer } from 'effect'
import { harnessFleetPlan, harnessFleetUpdate, harnessGrant, harnessPeerEnroll, harnessReceipts } from '../src/maintenance-contract.ts'
import { accountsKernel, withEnv } from './harness.ts'
import { type Workspace, workspace } from './update-workspace.ts'

/**
 * Two installations in one process, reached the way a real fleet reaches them: the target serves its own operations on a
 * loopback transport and the coordinator connects with a token, so the principal the target checks a grant against is the
 * one its channel authenticated — never a value the caller names. One target is running; the other is enrolled at the
 * address it had before it stopped, which is what an offline machine looks like from here.
 */

const coordinatorPrincipal = 'installation:coordinator'
const targetMachineId = 'machine-target'
/** The CLIs a target exposes to the fleet: read its grants, preview an update, run that update. Nothing else. */
const exposed = ['harness.grants', 'harness.updatePlan', 'harness.update']
const peerToken = 'peer-token-7f21'

const tokenTable = new Map([
  [
    peerToken,
    {
      participant: { id: coordinatorPrincipal, kind: 'human' as const },
      scope: {},
      granted: new Set(exposed),
    },
  ],
])

const serveTarget = (kernel: KernelShape) =>
  serve({ expose: [...exposed], port: 0 }).pipe(Effect.provideService(Kernel, kernel), Effect.provide(layerStaticTokens(tokenTable)))

/** The address a server had before it stopped: bound on a free port, then closed, so nothing listens there. */
const offlineUrl = (kernel: KernelShape) =>
  Effect.scoped(
    serve({ expose: [...exposed], port: 0 }).pipe(
      Effect.provideService(Kernel, kernel),
      Effect.provide(layerStaticTokens(tokenTable)),
      Effect.map(server => server.wsUrl),
    ),
  )

const enrol = (kernel: KernelShape, peer: { readonly peerId: string; readonly url: string; readonly machineId: string }) =>
  kernel.invoke(harnessPeerEnroll, {
    peerId: peer.peerId,
    kind: 'worker' as const,
    principal: coordinatorPrincipal,
    machineId: peer.machineId,
    url: peer.url,
    tokenRef: 'secret:NOTRECODE_PEER_TOKEN',
    confirm: true as const,
  })

describe('a fleet update over the transport', () => {
  it.live(
    'asks a running machine to run its own update and reports the offline one as offline',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          // One process plays both machines; the coordinating side runs no installer, so the target's scratch PATH serves.
          const work: Workspace = yield* workspace()
          return yield* Effect.gen(function* () {
            const target = yield* accountsKernel({ onlyNamedCli: true, accounts: { machineId: targetMachineId } })
            const coordinator = yield* accountsKernel({ onlyNamedCli: true, accounts: { machineId: 'machine-coordinator' } })
            const running = yield* serveTarget(target.kernel)
            const stopped = yield* offlineUrl(target.kernel)
            yield* enrol(coordinator.kernel, { peerId: 'peer-target', url: running.wsUrl, machineId: targetMachineId })
            yield* enrol(coordinator.kernel, { peerId: 'peer-offline', url: stopped, machineId: 'machine-offline' })
            // Enrolled is not granted: the running machine answers, and its row names the command its owner runs.
            const ungranted = yield* coordinator.kernel.invoke(harnessFleetPlan, { targetVersion: '2.1.400' })
            assert.deepEqual(
              ungranted.machines.map(machine => [machine.peerId, machine.reachable, machine.state, machine.grant]),
              [
                ['peer-target', true, 'no-grant', 'missing'],
                ['peer-offline', false, 'unreachable', 'missing'],
              ],
            )
            assert.include(ungranted.machines[0]?.hint ?? '', 'notre harness grant --recipient installation:coordinator')
            // The offline row says what to fix, not just that it failed.
            assert.include(ungranted.machines[1]?.hint ?? '', stopped)

            // The target's owner grants on its own machine: the grant check happens there, on the authenticated caller.
            yield* target.kernel.invoke(harnessGrant, {
              recipient: coordinatorPrincipal,
              note: 'the coordinating installation',
              confirm: true as const,
            })
            const plan = yield* coordinator.kernel.invoke(harnessFleetPlan, { targetVersion: '2.1.400' })
            assert.deepEqual(
              plan.machines.map(machine => [machine.peerId, machine.state, machine.summary.ready]),
              [
                ['peer-target', 'ready', 1],
                ['peer-offline', 'unreachable', 0],
              ],
            )
            const report = yield* coordinator.kernel.invoke(harnessFleetUpdate, { planId: plan.planId, confirm: true as const })
            assert.deepEqual(
              report.outcomes.map(outcome => [outcome.peerId, outcome.state]),
              [
                ['peer-target', 'updated'],
                ['peer-offline', 'unreachable'],
              ],
            )
            // The running machine ran its own installer once; the offline one was never touched.
            assert.deepEqual(yield* work.installerLog(), ['install --global --ignore-scripts @anthropic-ai/claude-code@2.1.400'])
            assert.strictEqual(yield* work.version('claude'), '2.1.400 (Claude Code)')
            const receipts = yield* coordinator.kernel.invoke(harnessReceipts, {})
            assert.deepEqual(
              receipts.map(receipt => [receipt.peerId, receipt.state]),
              [
                ['peer-offline', 'unreachable'],
                ['peer-target', 'updated'],
              ],
            )
          }).pipe(
            withEnv({ ...work.env, NOTRECODE_PEER_TOKEN: peerToken }),
            // A running installation resolves `secret:ALIAS` through its own store; the test's is the environment's.
            Effect.provide(envSecrets),
          )
        }),
      ).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeSocket.layerWebSocketConstructor))),
    30_000,
  )

  it.live(
    'reports a machine that refuses the token as declined, not as offline',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const work: Workspace = yield* workspace()
          return yield* Effect.gen(function* () {
            const target = yield* accountsKernel({ onlyNamedCli: true, accounts: { machineId: targetMachineId } })
            const coordinator = yield* accountsKernel({ onlyNamedCli: true, accounts: { machineId: 'machine-coordinator' } })
            const running = yield* serveTarget(target.kernel)
            // A token that machine no longer accepts: the enrollment's own reference is stale.
            yield* coordinator.kernel.invoke(harnessPeerEnroll, {
              peerId: 'peer-target',
              kind: 'worker' as const,
              principal: coordinatorPrincipal,
              machineId: targetMachineId,
              url: running.wsUrl,
              tokenRef: 'secret:NOTRECODE_STALE_TOKEN',
              confirm: true as const,
            })
            const plan = yield* coordinator.kernel.invoke(harnessFleetPlan, {})
            assert.deepEqual(
              plan.machines.map(machine => [machine.state, machine.reachable]),
              [['unsupported', true]],
            )
            assert.include(plan.machines[0]?.hint ?? '', 'secret:NOTRECODE_STALE_TOKEN')
            assert.deepEqual(yield* work.installerLog(), [])
          }).pipe(withEnv({ ...work.env, NOTRECODE_STALE_TOKEN: 'not-the-token-that-machine-accepts' }), Effect.provide(envSecrets))
        }),
      ).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeSocket.layerWebSocketConstructor))),
    30_000,
  )
})
