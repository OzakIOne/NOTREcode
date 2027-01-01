import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { CallerGrant } from '@notrecode/kernel/invocation'
import { makeKernel } from '@notrecode/kernel/kernel'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { Effect, Exit, FileSystem, Path, Schema } from 'effect'
import { contributeUi, uiModule, uiOperations } from '../src/ui.ts'
import { uiContributions } from '../src/ui-contribution.ts'
import { uiHostPlugin } from '../src/ui-host.ts'

describe('ui host', () => {
  it.effect('loads a plugin that declares UI without the UI host: its UI contribution is skipped', () =>
    Effect.gen(function* () {
      const graphPing = defineOperation({
        id: 'graph.ping',
        kind: 'query',
        description: 'Test-only query: proves a plugin that declares UI still loads and serves its own operations when the UI host is off.',
        input: Schema.Struct({}),
        output: Schema.Struct({ ok: Schema.Boolean }),
      })
      const graph = definePlugin({
        id: 'graph',
        version: '1.0.0',
        operations: [graphPing],
        setup: Effect.succeed([
          contribute(graphPing).impl({ name: 'ping', run: () => Effect.succeed({ ok: true }) }),
          contributeUi({
            plugin: 'graph',
            entries: [{ _tag: 'PanelKind', plugin: 'graph', id: 'graph.view', title: 'Graph', source: { _tag: 'Module', path: 'ui/graph.js' } }],
          }),
        ]),
      })
      const kernel = yield* makeKernel([graph])
      assert.deepStrictEqual(yield* kernel.invoke(graphPing, {}), { ok: true })
      assert.deepStrictEqual(
        (yield* kernel.generation).plugins.map(plugin => plugin.id),
        ['graph'],
        'the plugin is loaded, not excluded',
      )
      assert.isTrue(
        Exit.isFailure(yield* Effect.exit(kernel.operation('ui.contributions'))),
        'ui.contributions is not registered, so nothing claims the declaration',
      )
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('lists the UI plugins contribute, filtered by slot', () =>
    Effect.gen(function* () {
      const graph = definePlugin({
        id: 'graph',
        version: '1.0.0',
        setup: Effect.succeed([
          contributeUi({
            plugin: 'graph',
            entries: [
              { _tag: 'PanelKind', plugin: 'graph', id: 'graph.view', title: 'Graph', source: { _tag: 'Module', path: 'ui/graph.js' } },
              {
                _tag: 'SlotItem',
                plugin: 'graph',
                slot: 'statusbar.items',
                id: 'graph.status',
                after: ['clock'],
                source: { _tag: 'Frame', path: 'ui/status.html' },
              },
            ],
          }),
        ]),
      })
      const kernel = yield* makeKernel([uiHostPlugin(), graph])
      assert.deepStrictEqual(
        (yield* kernel.invoke(uiContributions, {})).map(entry => entry.id),
        ['graph.view', 'graph.status'],
      )
      assert.deepStrictEqual(
        (yield* kernel.invoke(uiContributions, { slot: 'statusbar.items' })).map(entry => entry.id),
        ['graph.status'],
      )
      assert.deepStrictEqual(yield* kernel.invoke(uiContributions, { slot: 'sidebar.sections' }), [])
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('lists the ids a client audience serves, what a guest page reads instead of plugins.list', () =>
    Effect.gen(function* () {
      const graphPing = defineOperation({
        id: 'graph.ping',
        kind: 'query',
        exposure: ['ui'],
        description: 'Test-only query: proves the served operation list names what a plugin registers.',
        input: Schema.Struct({}),
        output: Schema.Struct({ ok: Schema.Boolean }),
      })
      const graphWrite = defineOperation({
        id: 'graph.write',
        kind: 'mutation',
        exposure: ['ui'],
        description: 'Test-only mutation: proves the served list keeps writes out of the queries.',
        input: Schema.Struct({}),
        output: Schema.Struct({ ok: Schema.Boolean }),
      })
      const graph = definePlugin({
        id: 'graph',
        version: '1.0.0',
        operations: [graphPing, graphWrite],
        setup: Effect.succeed([
          contribute(graphPing).impl({ name: 'ping', run: () => Effect.succeed({ ok: true }) }),
          contribute(graphWrite).impl({ name: 'write', run: () => Effect.succeed({ ok: true }) }),
        ]),
      })
      const kernel = yield* makeKernel([uiHostPlugin(), graph])
      const listed = yield* kernel.invoke(uiOperations, {})
      assert.include(listed.queries, 'graph.ping')
      assert.include(listed.queries, 'ui.operations')
      assert.include(listed.others, 'graph.write')
      assert.notInclude(listed.queries, 'graph.write')
      assert.notInclude(listed.others, 'graph.ping')
      const ids = [...listed.queries, ...listed.others]
      assert.strictEqual(new Set(ids).size, ids.length, 'no id is listed twice')
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('leaves out the ids no client reaches, and keeps every id the page reads by id', () =>
    Effect.gen(function* () {
      const inProcess = defineOperation({
        id: 'graph.internal',
        kind: 'query',
        description: 'Test-only query no audience serves and no declaration names: a page has no use for it.',
        input: Schema.Struct({}),
        output: Schema.Struct({ ok: Schema.Boolean }),
      })
      const required = defineOperation({
        id: 'graph.list',
        kind: 'query',
        description: 'Test-only query a slot item requires: the page draws that item, so it reads the id.',
        input: Schema.Struct({}),
        output: Schema.Struct({ ok: Schema.Boolean }),
      })
      const badged = defineOperation({
        id: 'graph.count',
        kind: 'query',
        description: 'Test-only query a panel badge reads: the page reads the count by id.',
        input: Schema.Struct({}),
        output: Schema.Struct({ ok: Schema.Boolean }),
      })
      const granted = defineOperation({
        id: 'graph.granted',
        kind: 'query',
        description: 'Test-only query only a credential granted this id may use.',
        input: Schema.Struct({}),
        output: Schema.Struct({ ok: Schema.Boolean }),
      })
      const run = () => Effect.succeed({ ok: true })
      const graph = definePlugin({
        id: 'graph',
        version: '1.0.0',
        operations: [inProcess, required, badged, granted],
        setup: Effect.succeed([
          contribute(inProcess).impl({ name: 'internal', run }),
          contribute(required).impl({ name: 'list', run }),
          contribute(badged).impl({ name: 'count', run }),
          contribute(granted).impl({ name: 'granted', run }),
          contributeUi({
            plugin: 'graph',
            entries: [
              {
                _tag: 'SlotItem',
                plugin: 'graph',
                slot: 'sidebar.sections',
                id: 'graph.section',
                title: 'Graph',
                requires: ['graph.list'],
                source: { _tag: 'Frame', path: 'ui/section.html' },
              },
              {
                _tag: 'PanelKind',
                plugin: 'graph',
                id: 'graph.panel',
                title: 'Graph',
                source: { _tag: 'Frame', path: 'ui/panel.html' },
                badge: { operation: 'graph.count' },
              },
            ],
          }),
        ]),
      })
      const kernel = yield* makeKernel([uiHostPlugin(), graph])
      const listed = yield* kernel.invoke(uiOperations, {})
      const ids = [...listed.queries, ...listed.others]
      assert.notInclude(ids, 'graph.internal', 'an operation no audience serves and no declaration names is not the page’s to know')
      assert.include(listed.queries, 'graph.list', 'a slot item that requires it must still draw')
      assert.include(listed.queries, 'graph.count', 'a badge reads it by id')
      assert.notInclude(ids, 'graph.granted', 'no audience, no declaration and no grant names it')

      const byGrant = yield* kernel.invoke(uiOperations, {}).pipe(Effect.provideService(CallerGrant, new Set(['graph.granted'])))
      assert.include(byGrant.queries, 'graph.granted', 'a credential granted the id reads it as one of its own')
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect("serves a plugin's ui/ files with their hash and refuses paths outside it", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* fs.makeTempDirectoryScoped()
      yield* fs.makeDirectory(path.join(root, 'ui', 'parts'), { recursive: true })
      yield* fs.writeFileString(path.join(root, 'ui', 'parts', 'panel.js'), 'export const body = 1\n')
      yield* fs.writeFileString(path.join(root, 'secret.txt'), 'nope')
      yield* fs.symlink(path.join(root, 'secret.txt'), path.join(root, 'ui', 'leak.js'))
      const kernel = yield* makeKernel([uiHostPlugin({ folders: { graph: path.join(root, 'ui') } })])
      const served = yield* kernel.invoke(uiModule, { plugin: 'graph', path: 'ui/parts/panel.js' })
      assert.strictEqual(served.source, 'export const body = 1\n')
      assert.strictEqual(served.contentType, 'text/javascript')
      assert.match(served.sha256, /^[0-9a-f]{64}$/)
      for (const [plugin, file] of [
        ['graph', 'ui/../secret.txt'],
        ['graph', 'secret.txt'],
        ['graph', 'ui/leak.js'],
        ['graph', 'ui/missing.js'],
        ['other', 'ui/parts/panel.js'],
      ] as const) {
        const error = yield* Effect.flip(kernel.invoke(uiModule, { plugin, path: file }))
        assert.strictEqual(error._tag, 'UiModuleUnavailable', `${plugin}:${file}`)
      }
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
