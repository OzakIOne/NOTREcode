import { assert, describe, it } from '@effect/vitest'
import { activityList, activityScan } from '@maocode/activity/contracts'
import { contribute, definePlugin, Kernel } from '@maocode/kernel'
import { toolsExposed } from '@maocode/mcp/contracts'
import { type HistoryEntry, pluginsHistory } from '@maocode/plugin-host/contracts'
import { Effect, Layer } from 'effect'
import { adminOperations, clientOperations, exposureOf, guestOperations, local, type ProfileOptions, type Runtime } from '../src/index.ts'
import { environment, platform, scratch } from './harness.ts'

const session = <A, E>(options: { readonly home: string; readonly profile?: ProfileOptions; readonly use: Effect.Effect<A, E, Kernel | Runtime> }) =>
  options.use.pipe(Effect.provide(local(options.profile).pipe(Layer.provide(environment({ NOTRECODE_HOME: options.home })))))

/** One plugin generation the fixture host reports: a rejected file, which the timeline shows as a warning. */
const historyRow: HistoryEntry = {
  id: 3,
  at: 1_700_000_000_000,
  manifest: 'a3f1c9d2'.repeat(8),
  files: { 'installation/hello.plugin.ts': 'b7e2d4f6'.repeat(8) },
  status: 'rejected',
  reason: 'the file threw while loading',
}

/**
 * Stands in for the plugin host in a runtime that loads no plugin files (`plugins.load: off`). The `plugin` kind reads
 * `plugins.history`; the adapter under test is the one this built-in contributes.
 */
const pluginHistoryFixture = definePlugin({
  id: 'activity-history-fixture',
  version: '1.0.0',
  operations: [pluginsHistory],
  setup: Effect.succeed([contribute(pluginsHistory).impl({ name: 'fixture', run: () => Effect.succeed([historyRow]) })]),
})

/** A readable kind beside the failing one, so the case proves a failed kind hides no other. */
const readableKindFixture = definePlugin({
  id: 'activity-readable-fixture',
  version: '1.0.0',
  setup: Effect.succeed([contribute(activityScan).impl({ name: 'fixture', match: { keys: ['fix-other'] }, run: () => Effect.succeed([]) })]),
})

/**
 * The activity built-in's channels: the exposure the mcp seam gets, and the `plugin` kind the runtime contributes because
 * it owns the plugin host. The plugin package holds the operation and its rendering; the wiring lives in the runtime
 * because `@maocode/activity` may only depend on the kernel and Effect.
 */
describe('the activity built-in', () => {
  it.live(
    'exposes the timeline and lists plugin generations',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* session({
          home: dirs.home,
          profile: { project: dirs.project, pluginLoad: 'off', plugins: [pluginHistoryFixture] },
          use: Effect.gen(function* () {
            const kernel = yield* Kernel

            // Every channel gets the timeline from one declaration: the agent tool, MCP, `mao` and the palette.
            const exposed = yield* kernel.invoke(toolsExposed, {})
            const entry = (operation: string) => exposed.find(candidate => candidate._tag !== 'Resource' && candidate.operation === operation)
            assert.deepInclude(entry('activity.list'), { _tag: 'Tool', title: 'Activity', cli: { path: ['activity'] } })
            assert.include(JSON.stringify(entry('activity.list')), '"each":"entries"')
            assert.deepInclude(entry('activity.scan'), { _tag: 'Internal' })

            // One kind only: the plugin host's history, through the adapter the built-in contributes.
            const timeline = yield* kernel.invoke(activityList, { kinds: ['plugin'] })
            assert.deepStrictEqual(timeline.kinds, [{ kind: 'plugin', state: 'ok', count: 1, message: null }])
            assert.lengthOf(timeline.entries, 1)
            assert.deepInclude(timeline.entries[0], { id: 'plugin:3', kind: 'plugin', level: 'warn', inspect: 'mao plugins history' })
            assert.strictEqual(timeline.entries[0]?.title, 'hello rejected', 'the row names the plugin, not its content address')
            assert.strictEqual(timeline.entries[0]?.detail, 'the file threw while loading')
          }),
        })
      }).pipe(Effect.provide(platform)),
    // It boots the runtime (its plugins, storage and migrations) rather than calling the plugin alone.
    15_000,
  )

  it.live(
    'reports the plugin kind failed with its recovery hint when the plugin host did not load, and hides no other kind',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* session({
          home: dirs.home,
          profile: { project: dirs.project, pluginLoad: 'off', plugins: [readableKindFixture] },
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            const timeline = yield* kernel.invoke(activityList, { kinds: ['plugin', 'fix-other'] })
            assert.deepStrictEqual(
              timeline.kinds.map(kind => kind.kind),
              ['plugin', 'fix-other'],
            )
            const plugin = timeline.kinds[0]
            assert.strictEqual(plugin?.state, 'failed')
            assert.include(plugin?.message ?? '', 'needs the plugin host')
            assert.include(plugin?.message ?? '', 'plugins.load')
            // A readable kind beside it is still listed: one failed kind never hides the others.
            assert.deepInclude(timeline.kinds[1], { kind: 'fix-other', state: 'ok', count: 0, message: null })
          }),
        })
      }).pipe(Effect.provide(platform)),
    15_000,
  )
})

/**
 * The exposure groups are a permission boundary, so a change to them is pinned here: `activity.list` is one merged read
 * a UI or CLI client needs (its kinds re-check the caller's grant themselves), and the owner seam stays internal.
 */
describe('activity.list exposure', () => {
  it('is readable by @default clients, and the owner seam is in no group', () => {
    assert.include(clientOperations, 'activity.list')
    assert.include(exposureOf(['@default']), 'activity.list')
    assert.notInclude(clientOperations, 'activity.scan')
    assert.notInclude([...adminOperations, ...guestOperations], 'activity.scan')
    // A guest is invited into one thread; the timeline spans the installation, so it is not part of a guest's reach.
    assert.notInclude(guestOperations, 'activity.list')
  })
})
