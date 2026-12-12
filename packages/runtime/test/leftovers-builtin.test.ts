import { assert, describe, it } from '@effect/vitest'
import { uiContributions } from '@maocode/runtime-contracts/ui'
import { Kernel } from '@maocode/kernel'
import { leftoversList } from '@maocode/leftovers/contracts'
import { toolsExposed } from '@maocode/mcp/contracts'
import { Effect, Layer } from 'effect'
import { local, type ProfileOptions, type Runtime } from '../src/index.ts'
import { environment, platform, scratch } from './harness.ts'

const session = <A, E>(options: { readonly home: string; readonly profile?: ProfileOptions; readonly use: Effect.Effect<A, E, Kernel | Runtime> }) =>
  options.use.pipe(Effect.provide(local(options.profile).pipe(Layer.provide(environment({ NOTRECODE_HOME: options.home })))))

/**
 * The leftovers built-in's channels: the exposure the mcp seam gets, the Settings section the plugin contributes as an
 * Effect UI island (drawn in `plugins/leftovers/test/ui.effect.test.ts`), and the preview `leftovers.list` it reads. The
 * plugin package holds the operation and its view; the exposure's wiring lives in the runtime because `@maocode/mcp`
 * reaches `@maocode/runs`, which depends on the plugin.
 */
describe('the leftovers built-in', () => {
  it.live(
    'exposes the preview and the removal, serves its Settings section, and answers the preview the section reads',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* session({
          home: dirs.home,
          profile: { project: dirs.project, pluginLoad: 'off' },
          use: Effect.gen(function* () {
            const kernel = yield* Kernel

            // Every channel gets the preview from one declaration: the agent tool, MCP, `mao` and the palette.
            const exposed = yield* kernel.invoke(toolsExposed, {})
            const entry = (operation: string) => exposed.find(candidate => candidate._tag !== 'Resource' && candidate.operation === operation)
            assert.deepInclude(entry('leftovers.list'), { _tag: 'Tool', title: 'Leftovers', cli: { path: ['leftovers'] } })
            assert.include(JSON.stringify(entry('leftovers.list')), '"each":"items"')
            assert.deepInclude(entry('leftovers.remove'), { _tag: 'Tool', destructive: true, title: 'Remove leftovers' })
            assert.deepInclude(entry('leftovers.scan'), { _tag: 'Internal' })
            assert.deepInclude(entry('leftovers.reap'), { _tag: 'Internal' })

            // Its Settings section is the plugin's own Effect UI island (`./ui/settings`), contributed by the plugin
            // itself: the built-in serves no `ui/` folder for it any more.
            const sections = (yield* kernel.invoke(uiContributions, {})).filter(entry => entry._tag === 'SettingsSection')
            assert.deepInclude(sections, {
              _tag: 'SettingsSection',
              plugin: 'leftovers',
              id: 'leftovers.settings',
              title: 'Leftovers',
              group: 'plugins',
              category: 'data',
              keywords: 'cleanup worktrees processes grace period auto-scan',
              description: 'Grace period, the kinds to list, and auto-scan.',
              icon: 'trash',
              source: { _tag: 'Island', module: '@maocode/leftovers/ui/settings' },
            })

            // The ownership ledger and the runs and artifacts built-ins are on by default: their kinds answer `ok` (the
            // ledger has no record of this run), the others `unavailable`.
            const report = yield* kernel.invoke(leftoversList, {})
            assert.deepStrictEqual(
              report.kinds.map(kind => kind.kind),
              ['process', 'workspace', 'jj-workspace', 'run', 'artifact', 'owned'],
            )
          }),
        })
      }).pipe(Effect.provide(platform)),
    // It boots the runtime (its plugins, storage and migrations) rather than calling the plugin alone.
    15_000,
  )
})
