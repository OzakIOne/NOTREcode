import './support/no-network.ts'
import { describe, expect, it } from '@effect/vitest'
import { withInvocation } from '@notrecode/kernel/invocation'
import { makeKernel } from '@notrecode/kernel/kernel'
import { definePlugin } from '@notrecode/kernel/plugin'
import { personOnlyPlugin } from '@notrecode/runtime-contracts/person-only'
import { Effect, FileSystem, Layer } from 'effect'
import { ChildProcessSpawner } from 'effect/process'
import { prCockpitForgesList } from '../src/contracts/forges-list-contract.ts'
import { prCockpitPullRequestsChangeLabels } from '../src/contracts/pull-request-label-contracts.ts'
import { prCockpitPullRequestsDetail } from '../src/contracts/pull-request-detail-contract.ts'
import { ForgeHost } from '../src/domain/forge-repository.ts'
import { PullRequestNumber } from '../src/domain/pull-request.ts'
import { PullRequestTarget } from '../src/domain/pull-request-target.ts'
import { registerForge } from '../src/forge/forge.ts'
import { prCockpitPlugin } from '../src/plugin.ts'
import { makeInMemoryForgeStrategy } from './support/in-memory-forge-strategy.ts'
import type { InMemoryForgeStrategy } from './support/in-memory-forge-strategy.ts'
import { layerInMemorySqlClient } from './support/node-sqlite-sql-client.ts'
import { makePullRequestDetail, makeRepositoryRef } from './support/pull-request-fixtures.ts'
import { makeScriptedChildProcessSpawner } from './support/scripted-child-process-spawner.ts'

const forgeHost = ForgeHost.make('forge.example')
const repository = makeRepositoryRef({ host: forgeHost, owner: 'octo-org', name: 'octo-repo' })
const target = PullRequestTarget.make({
  host: forgeHost,
  repository: `${repository.owner}/${repository.name}`,
  number: PullRequestNumber.make(7),
})

const hostPlugin = (forge: InMemoryForgeStrategy) =>
  definePlugin({
    id: 'test-forge-host',
    version: '1.0.0',
    setup: Effect.succeed(registerForge(forge.strategy)),
  })

const makeInMemoryHost = () =>
  makeInMemoryForgeStrategy({
    host: forgeHost,
    forgeName: 'Example forge',
    viewer: 'ada',
    details: [
      makePullRequestDetail({
        number: 7,
        repository,
        title: 'Example change',
        headBranch: 'feature-7',
        updatedAt: '2026-12-13T10:00:00Z',
      }),
    ],
    labelCandidates: [{ name: 'bug', color: 'd73a4a', description: null }],
  })

const bootPlugin = (forge?: InMemoryForgeStrategy) =>
  Effect.gen(function* () {
    const scripted = makeScriptedChildProcessSpawner(() => ({ _tag: 'NotInstalled' }))
    const services = Layer.mergeAll(FileSystem.layerNoop({}), Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, scripted.spawner), layerInMemorySqlClient)
    const plugins = [personOnlyPlugin, prCockpitPlugin, ...(forge === undefined ? [] : [hostPlugin(forge)])]
    const kernel = yield* makeKernel(plugins).pipe(Effect.provide(services))

    return { kernel, scripted }
  })

const person = { participant: { id: 'ada', kind: 'human' }, scope: {}, correlationId: 'person', channel: 'web' } as const
const agent = { participant: { id: 'writer', kind: 'agent' }, scope: {}, correlationId: 'agent', channel: 'web' } as const

describe('the core plugin reads its code hosts through the forge contract', () => {
  it.effect('lists the host another plugin registered, reads its detail, and lets only a person write', () =>
    Effect.gen(function* () {
      const forge = makeInMemoryHost()
      const { kernel } = yield* bootPlugin(forge)

      const listed = yield* kernel.invoke(prCockpitForgesList, {})
      const example = listed.forges.find(entry => entry.host === forgeHost)
      expect(example).toMatchObject({
        host: forgeHost,
        forgeName: 'Example forge',
        viewer: { _tag: 'SignedIn', login: 'ada' },
      })
      expect(listed.forges.map(entry => entry.host)).toEqual([forgeHost])

      const detail = yield* kernel.invoke(prCockpitPullRequestsDetail, target)
      expect(detail).toMatchObject({ _tag: 'Found', forgeName: 'Example forge', detail: { number: 7, title: 'Example change' } })
      expect(forge.detailReads()).toEqual([target])

      const change = { pullRequest: target, add: ['bug'], remove: [] }
      const refused = yield* Effect.flip(kernel.invoke(prCockpitPullRequestsChangeLabels, change).pipe(withInvocation(agent)))
      expect(refused._tag).toBe('OperationDenied')
      expect(forge.labelChangeRuns()).toEqual([])

      const written = yield* kernel.invoke(prCockpitPullRequestsChangeLabels, change).pipe(withInvocation(person))
      expect(written).toEqual({ _tag: 'Done' })
      expect(forge.labelChangeRuns()).toEqual([{ pullRequest: target, change: { add: ['bug'], remove: [] } }])
    }).pipe(Effect.scoped),
  )

  it.effect('boots without the host plugin and answers UnsupportedHost for its host', () =>
    Effect.gen(function* () {
      const { kernel } = yield* bootPlugin()
      const listed = yield* kernel.invoke(prCockpitForgesList, {})
      expect(listed.forges).toEqual([])

      const detail = yield* kernel.invoke(prCockpitPullRequestsDetail, target)
      expect(detail).toMatchObject({ _tag: 'UnsupportedHost', host: forgeHost })
      const githubTarget = PullRequestTarget.make({ host: ForgeHost.make('github.com'), repository: 'octo-org/octo-repo', number: target.number })
      expect(yield* kernel.invoke(prCockpitPullRequestsDetail, githubTarget)).toMatchObject({ _tag: 'UnsupportedHost', host: 'github.com' })
    }).pipe(Effect.scoped),
  )
})
