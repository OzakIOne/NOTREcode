import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { withConfigBuiltin } from '@notrecode/config/builtin'
import { inspectHide, uiProvenance, uiRegions } from '@notrecode/inspect/contracts'
import { CurrentInvocation, withInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { agent, human } from '@notrecode/kernel-test/invocation'
import { local } from '@notrecode/runtime'
import { exposureOf } from '@notrecode/runtime-contracts/exposure-groups'
import { uiContributions } from '@notrecode/runtime-contracts/ui-contribution'
import { ConfigProvider, Effect, FileSystem, Layer } from 'effect'

/**
 * `ui.provenance` and `ui.regions` on the real local runtime with the goals plugin, the slots and the inspect plugin
 * turned on: what the shell knows when it fills a slot, asked as one query, by a person's page and by an agent.
 */

const person = human('alice', { correlationId: 'inspect-test' })

const withRuntime = <A, E>(use: Effect.Effect<A, E, Kernel>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const home = yield* fs.makeTempDirectoryScoped({ prefix: 'notre-inspect-' })
    const runtime = local({
      project: null,
      pluginLoad: 'off',
      builtins: distribution => withConfigBuiltin(distribution.map(entry => (entry.id === 'inspect' ? { ...entry, enabledByDefault: true } : entry))),
    })
    const environment = ConfigProvider.layer(ConfigProvider.fromEnv({ env: { NOTRECODE_HOME: home } }))
    return yield* use.pipe(Effect.provide(runtime.pipe(Layer.provide(Layer.mergeAll(NodeServices.layer, environment)))))
  }).pipe(Effect.provideService(CurrentInvocation, person), Effect.scoped, Effect.provide(NodeServices.layer))

describe('ui.provenance', () => {
  it.effect(
    'names the goals plugin, its version and hash, and the ui.contributions contribution behind thread.composer.dock',
    () =>
      withRuntime(
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const answer = yield* kernel.invoke(uiProvenance, { regionId: 'thread.composer.dock' })
          assert.strictEqual(answer.regionId, 'thread.composer.dock')
          const goal = answer.items.find(item => item.itemId === 'goals.row')
          assert.isDefined(goal, `the dock lists the goal row: ${answer.items.map(item => item.itemId).join(', ')}`)
          if (goal === undefined) return
          assert.deepStrictEqual(goal.plugin.id, 'goals')
          assert.isTrue(goal.plugin.on)
          assert.strictEqual(goal.plugin.version, '0.1.0')
          assert.match(goal.plugin.hash ?? '', /^\S{8,}$/u)
          assert.strictEqual(goal.plugin.enabledBy, 'default')
          assert.deepStrictEqual(goal.producedBy, { operation: 'ui.contributions', contribution: 'goals/ui-goals', phase: 'finalize' })
          assert.strictEqual(goal.loads, 'island @notrecode/goals/ui/goal-row')
          assert.deepStrictEqual(goal.layout, { hidden: false, first: false, layer: 'default' })

          const one = yield* kernel.invoke(uiProvenance, { regionId: 'thread.composer.dock', itemId: 'goals.row' })
          assert.deepStrictEqual(
            one.items.map(item => item.itemId),
            ['goals.row'],
          )
        }),
      ),
    30_000,
  )

  it.effect(
    'hides an item through web.regions and shows it again, leaving the slot itself as the plugin declared it',
    () =>
      withRuntime(
        Effect.gen(function* () {
          const kernel = yield* Kernel
          assert.deepStrictEqual(yield* kernel.invoke(inspectHide, { regionId: 'thread.composer.dock', itemId: 'goals.row', hidden: true }), {
            regionId: 'thread.composer.dock',
            hidden: ['goals.row'],
          })
          const hidden = yield* kernel.invoke(uiProvenance, { regionId: 'thread.composer.dock', itemId: 'goals.row' })
          assert.deepStrictEqual(hidden.items[0]?.layout, { hidden: true, first: false, layer: 'installation' })
          const slot = yield* kernel.invoke(uiContributions, { slot: 'thread.composer.dock' })
          assert.isTrue(slot.some(entry => entry.id === 'goals.row'))
          yield* kernel.invoke(inspectHide, { regionId: 'thread.composer.dock', itemId: 'goals.row', hidden: false })
          const shown = yield* kernel.invoke(uiProvenance, { regionId: 'thread.composer.dock', itemId: 'goals.row' })
          assert.isFalse(shown.items[0]?.layout.hidden)
        }),
      ),
    30_000,
  )

  // Owner ask (plans/work/plugin-source.md, "make this panel narrower"): an agent told about a place on the screen finds
  // the plugin that draws it, without a page to ask and without knowing what the page calls that region.
  it.effect(
    'answers an agent caller the regions a plugin fills and the plugin behind a slot item, and keeps the page’s own audience',
    () =>
      withRuntime(
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const operations = yield* kernel.operations
          // A client token is any caller that is not the page: an agent over MCP, a paired view device, and the page's
          // own server (whose `server.expose` names `@default` too). Both reads are `@default`, so both reach every one.
          const servedTo = (expose: ReadonlyArray<string>) => [...exposureOf({ expose, operations })]
          assert.includeMembers(servedTo(['@default']), [uiRegions.id, uiProvenance.id], 'a client token is served both reads')
          assert.includeMembers(servedTo(['@default', '@ui']), [uiRegions.id, uiProvenance.id], 'the page keeps both reads')

          const agentCaller = withInvocation(agent('agent:coder'))
          const regions = yield* kernel.invoke(uiRegions, {}).pipe(agentCaller)
          assert.deepStrictEqual(
            regions.regions.map(region => region.regionId),
            regions.regions.map(region => region.regionId).toSorted(),
            'the regions read in a stable order',
          )
          const dock = regions.regions.find(region => region.regionId === 'thread.composer.dock')
          assert.isDefined(dock, `the region list names where the goal row is drawn: ${regions.regions.map(region => region.regionId).join(', ')}`)
          if (dock === undefined) return
          assert.include(dock.plugins, 'goals', 'the region names the plugin that fills it')
          assert.include(dock.items, 'goals.row')

          const answer = yield* kernel.invoke(uiProvenance, { regionId: dock.regionId, itemId: 'goals.row' }).pipe(agentCaller)
          assert.deepStrictEqual(
            answer.items.map(item => [item.itemId, item.plugin.id, item.loads]),
            [['goals.row', 'goals', 'island @notrecode/goals/ui/goal-row']],
            'an agent reads the same provenance the panel draws',
          )
        }),
      ),
    30_000,
  )
})
