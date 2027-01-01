import * as NodeServices from '@effect/platform-node/NodeServices'
import { builtCli } from '@notrecode/cli-testing/served'
import { withConfigBuiltin } from '@notrecode/config/builtin'
import { evalsPlugin } from '@notrecode/evals'
import { evalsBuiltin, type EvalsOptions } from '@notrecode/evals/builtin'
import { Host } from '@notrecode/host'
import type { Kernel } from '@notrecode/kernel/kernel-service'
import { modelsPlugin, scriptedModels } from '@notrecode/models'
import { builtin, local, type Runtime } from '@notrecode/runtime'
import { ConfigProvider, Effect, FileSystem, Layer, Path, Schema } from 'effect'

/** A home for the installation that runs the eval, and the directory its runs make their scratch homes in. */
export const scratch = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-evals-test-' })
  const runs = path.join(root, 'runs')
  yield* fs.makeDirectory(runs, { recursive: true })

  return { home: path.join(root, 'home'), runs, left: fs.readDirectory(runs) }
})

/** One process on `home` with the evals built-in switched on, starting runs with this checkout's `notre`. */
export const session = <A, E>(
  options: { readonly home: string; readonly evals: EvalsOptions; readonly judgeTurns?: ReadonlyArray<{ readonly text: ReadonlyArray<string> }> },
  use: Effect.Effect<A, E, Kernel | Runtime>,
) =>
  Effect.gen(function* () {
    const host = yield* Host
    // The repository's own `notre`, so a run starts the code under test rather than an installed release.
    const notre = yield* builtCli
    const evals: EvalsOptions = { cli: { command: host.execPath, args: ['--no-warnings', notre] }, ...options.evals }
    // A priced scripted model, so the estimate has a price to gate on; the runs themselves start their own `notre`.
    const models = builtin({
      id: 'models',
      description: 'Models with a priced scripted provider.',
      enabledByDefault: true,
      config: Schema.Struct({}),
      plugins: () => [
        modelsPlugin(),
        scriptedModels({ turns: options.judgeTurns ?? [], repeat: true, price: { inputPerMillion: 1_000_000, outputPerMillion: 1_000_000 } }),
      ],
    })
    const runtime = local({
      project: null,
      pluginLoad: 'off',
      builtins: distribution =>
        withConfigBuiltin([...distribution, models, builtin({ ...evalsBuiltin, enabledByDefault: true, load: async () => [evalsPlugin(evals)] })]),
      plugins: [],
    })
    const environment = Layer.mergeAll(
      NodeServices.layer,
      ConfigProvider.layer(ConfigProvider.fromEnv({ env: { NOTRECODE_HOME: options.home, HOME: options.home, PATH: process.env.PATH ?? '' } })),
    )
    return yield* use.pipe(Effect.provide(runtime.pipe(Layer.provide(environment))))
  })
