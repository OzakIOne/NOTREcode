import { assert, describe, it } from '@effect/vitest'
import { uiContributions, uiModule } from '@maocode/runtime-contracts/ui'
import { Kernel } from '@maocode/kernel'
import { Effect, Layer } from 'effect'
import { local, type Runtime } from '../src/index.ts'
import { environment, platform, scratch } from './harness.ts'

/**
 * Every panel kind a built-in ships as a sandboxed frame must come from a package root the layout knows, or
 * `ui.module` refuses the frame and the panel renders nothing.
 */
const session = <A, E>(options: { readonly home: string; readonly project: string; readonly use: Effect.Effect<A, E, Kernel | Runtime> }) =>
  options.use.pipe(Effect.provide(local({ project: options.project, pluginLoad: 'off' }).pipe(Layer.provide(environment({ NOTRECODE_HOME: options.home })))))

describe('built-in UI folders', () => {
  it.live(
    'every panel kind a built-in contributes serves its frame',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* dirs.writeJson(dirs.installationFile, { plugins: { builtin: { backlog: { enabled: true }, 'task-collab': { enabled: true } } } })
        yield* session({
          home: dirs.home,
          project: dirs.project,
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            const panels = (yield* kernel.invoke(uiContributions, {})).filter(entry => entry._tag === 'PanelKind')
            const frames = panels.flatMap(entry => (entry._tag === 'PanelKind' && entry.source._tag === 'Frame' ? [entry] : []))
            assert.isAtLeast(frames.length, 3, 'the backlog, tasks and agent-mail panels are frames')
            for (const frame of frames) {
              if (frame.source._tag !== 'Frame') continue
              const served = yield* kernel.invoke(uiModule, { plugin: frame.plugin, path: frame.source.path })
              assert.strictEqual(served.contentType, 'text/html', `${frame.id}: ${frame.source.path}`)
              assert.isAbove(served.source.length, 0)
            }
          }),
        })
      }).pipe(Effect.provide(platform)),
    // Boots the local runtime with the backlog and task-collab builtins.
    20_000,
  )
})
