import { assert, describe, it } from '@effect/vitest'
import { computeFork, computeGet, computeList, computeProviders, computeProvision, computeRelease } from '@maocode/compute/contracts'
import { Kernel } from '@maocode/kernel'
import { toolsExposed } from '@maocode/mcp/contracts'
import { Effect, Layer } from 'effect'
import { fleetEnroll, fleetRun, fleetWorkers, testsPlan, testsRun } from '@maocode/fleet/contracts'
import { pairingAccept } from '@maocode/pairing/contracts'
import { relayPair } from '@maocode/relay/contracts'
import { adminOperations, exposureOf, operationsList, server, toolsExposure } from '../src/index.ts'
import { grantOf } from '../src/server.ts'
import { environment, platform, scratch } from './harness.ts'

/**
 * Running commands on this machine, spending money or machine time, and deciding whom this installation pairs with.
 * Each one is a `Tool` entry in no static group — `fleet.run`/`fleet.enroll`/`tests.run` (plugins/fleet/src/plugin.ts),
 * `compute.provision`/`compute.release`/`compute.fork` (plugins/compute/src/exposures.ts), `processes.shutdown`
 * (plugins/mcp/src/harness-exposures.ts), `relay.pair` (plugins/relay/src/plugin.ts) and `pairing.accept`
 * (plugins/pairing/src/plugin.ts) — so a `@tools` token reached them, and until T1 did so through a device grant too.
 * `checks.run` and `processes.start` are the precedent: work that runs here is the owner's.
 */
const ownerOnly: ReadonlyArray<string> = [
  fleetRun.id,
  fleetEnroll.id,
  testsRun.id,
  computeProvision.id,
  computeRelease.id,
  computeFork.id,
  'processes.shutdown',
  relayPair.id,
  pairingAccept.id,
]

/** The reads beside them: a `@tools` token keeps every one. */
const reads: ReadonlyArray<string> = [fleetWorkers.id, testsPlan.id, computeList.id, computeGet.id, computeProviders.id, 'processes.list']

describe('running, spending and pairing this installation away', () => {
  it('is @admin, never a group a default, UI or guest credential carries', () => {
    const admin = new Set(adminOperations)
    assert.deepStrictEqual(
      ownerOnly.filter(operation => !admin.has(operation)),
      [],
      'these run a command here, spend money or decide whom this machine trusts: add each to adminOperations',
    )
    const groups = ['@default', '@ui', '@guest'].flatMap(group => exposureOf(['@default', group]))
    assert.deepStrictEqual(
      ownerOnly.filter(operation => groups.includes(operation)),
      [],
      'a default, UI or guest credential carries none of them',
    )
  })

  it('is never handed to a token that serves @default and @tools, which is how a paired client reaches it', () => {
    const grant = grantOf({ expose: new Set(exposureOf(['@default', toolsExposure])), tools: true, exposedTools: new Set(ownerOnly) })
    assert.deepStrictEqual(
      ownerOnly.filter(operation => grant.has(operation)),
      [],
      'each of these reached a @tools token: adminOperations must subtract it from every exposed tool',
    )
  })

  it('leaves the reads beside them on @tools: listing workers, planning tests, machines and processes stay served', () => {
    const grant = grantOf({ expose: new Set(exposureOf(['@default', toolsExposure])), tools: true, exposedTools: new Set([...ownerOnly, ...reads]) })
    for (const operation of reads) {
      assert.notInclude(adminOperations, operation, `${operation} reads, so it stays out of adminOperations`)
      assert.isTrue(grant.has(operation), `a @tools token reached ${operation} before this change and still must`)
    }
  })

  /**
   * The list above is hand-kept; this reads the generation instead, so the next Tool that spends money fails here. Only
   * the server profile with `fleet.compute` loads the coordinator and compute, so that is the boot this sweep reads.
   */
  it.live(
    'holds every loaded Tool whose operation says it spends money, compute and fleet included',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* dirs.writeJson(dirs.installationFile, {
          server: { port: 0, tokens: [{ token: 'secret:OWNER', participant: { id: 'owner', kind: 'human' } }] },
          fleet: { enabled: true, listen: { port: 0 }, compute: { enabled: true } },
        })
        const spending = yield* Effect.gen(function* () {
          const kernel = yield* Kernel
          const exposed = yield* kernel.invoke(toolsExposed, {})
          const tools = new Set(exposed.flatMap(entry => (entry._tag === 'Tool' ? [entry.operation] : [])))
          const listed = yield* kernel.invoke(operationsList, {})
          return listed.operations.filter(row => tools.has(row.id) && row.description.includes('Spends money')).map(row => row.id)
        }).pipe(
          Effect.provide(
            server({ project: dirs.project, pluginLoad: 'off' }).pipe(
              Layer.provide(environment({ NOTRECODE_HOME: dirs.home, NOTRECODE_SECRET_OWNER: 'owner-token-5c1e' })),
            ),
          ),
        )
        assert.include(spending, computeProvision.id, 'compute is loaded, so this sweep reads its tools and is not vacuous')
        assert.deepStrictEqual(
          spending.filter(operation => !adminOperations.includes(operation)),
          [],
          'a Tool that spends money reached a @tools token: add it to adminOperations',
        )
      }).pipe(Effect.scoped, Effect.provide(platform)),
    // It boots the server profile with the fleet coordinator and compute hosted, the only profile that loads them.
    30_000,
  )
})
