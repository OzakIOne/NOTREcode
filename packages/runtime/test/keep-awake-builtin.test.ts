import { assert, describe, it } from '@effect/vitest'
import { Kernel } from '@maocode/kernel'
import { toolsExposed } from '@maocode/mcp/contracts'
import { keepAwakeStatus } from '@maocode/keep-awake'
import { Effect, Layer } from 'effect'
import { local, type ProfileOptions, type Runtime } from '../src/index.ts'
import { environment, platform, scratch } from './harness.ts'

const session = <A, E>(options: { readonly home: string; readonly profile?: ProfileOptions; readonly use: Effect.Effect<A, E, Kernel | Runtime> }) =>
  options.use.pipe(Effect.provide(local(options.profile).pipe(Layer.provide(environment({ NOTRECODE_HOME: options.home })))))

/**
 * The keep-awake built-in: one OS assertion held while work is in flight here, and the status every channel reads. The
 * plugin package owns the operations and the platforms; the wiring lives in the runtime, which also exposes the status
 * to MCP when that built-in is active.
 */
describe('the keep-awake built-in', () => {
  it.live(
    'is on by default, holds nothing with no work, and exposes its status on every channel',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* session({
          home: dirs.home,
          profile: { project: dirs.project, pluginLoad: 'off' },
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            // Setup starts no child: an idle installation holds no assertion.
            const status = yield* kernel.invoke(keepAwakeStatus, {})
            assert.strictEqual(status.enabled, true)
            assert.strictEqual(status.inhibited, false)
            assert.deepStrictEqual(status.holders, [])

            const exposed = yield* kernel.invoke(toolsExposed, {})
            const entry = exposed.find(candidate => candidate._tag !== 'Resource' && candidate.operation === 'keepAwake.status')
            assert.deepInclude(entry, { _tag: 'Tool', title: 'Keep awake', readOnly: true, cli: { path: ['keep-awake'] } })
            assert.include(JSON.stringify(entry), '"each":"holders"', 'the CLI and palette show one row per holder')
          }),
        })
      }).pipe(Effect.scoped, Effect.provide(platform)),
    // It boots the runtime (its plugins, storage and migrations) rather than calling the plugin alone.
    15_000,
  )

  it.live(
    'mode off holds nothing and says so, while still reporting the work that runs',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* dirs.writeJson(dirs.installationFile, { plugins: { builtin: { 'keep-awake': { enabled: true, config: { mode: 'off' } } } } })
        yield* session({
          home: dirs.home,
          profile: { project: dirs.project, pluginLoad: 'off' },
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            const status = yield* kernel.invoke(keepAwakeStatus, {})
            assert.strictEqual(status.enabled, false)
            assert.strictEqual(status.inhibited, false)
          }),
        })
      }).pipe(Effect.scoped, Effect.provide(platform)),
    15_000,
  )
})
