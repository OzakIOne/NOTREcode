import * as NodeServices from '@effect/platform-node/NodeServices'
import { AgentLoopSettings, agentLoopPlugin, ThreadSettings } from '@maocode/agent-loop'
import { withConfigBuiltin } from '@maocode/config/builtin'
import type { Kernel, Plugin } from '@maocode/kernel'
import { modelsPlugin, scriptedModels, type ScriptedStep } from '@maocode/models'
import { builtin, builtinPlugins, local, type Runtime, type RuntimeServices } from '@maocode/runtime'
import { ConfigProvider, Effect, FileSystem, Layer, Path, Schema } from 'effect'

/** A fresh installation home. */
export const scratch = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-annotations-' })
  return { home: path.join(root, 'home') }
})

/**
 * One process lifetime on `home`: the local runtime profile with the config built-in, the scripted provider and the
 * agent loop, as a release boots it: the annotations built-in is on by default.
 */
export const session = <A, E>(
  options: {
    readonly home: string
    readonly turns: ReadonlyArray<ScriptedStep>
    /** Plugins the test adds (a gate a turn waits on), and the tools the default agent may call. */
    readonly plugins?: ReadonlyArray<Plugin<RuntimeServices>>
    readonly tools?: ReadonlyArray<string>
  },
  use: Effect.Effect<A, E, Kernel | Runtime>,
) => {
  const extra = [
    builtin({
      id: 'models',
      description: 'Models with the scripted provider.',
      enabledByDefault: true,
      config: Schema.Struct({}),
      plugins: () => [modelsPlugin(), scriptedModels({ turns: options.turns })],
    }),
    builtin({
      id: 'agent-loop',
      description: 'Native agent loop.',
      enabledByDefault: true,
      config: AgentLoopSettings,
      threadSettings: ThreadSettings.fields,
      load: async config => [
        agentLoopPlugin(
          options.tools === undefined
            ? { ...config, defaultModel: 'scripted/default' }
            : { ...config, defaultModel: 'scripted/default', agents: [{ id: 'default', model: 'scripted/default', tools: [...options.tools] }] },
        ),
      ],
    }),
  ]
  const runtime = local({ project: null, pluginLoad: 'off', builtins: withConfigBuiltin([...builtinPlugins, ...extra]), plugins: options.plugins ?? [] })
  const environment = Layer.mergeAll(NodeServices.layer, ConfigProvider.layer(ConfigProvider.fromEnv({ env: { NOTRECODE_HOME: options.home } })))
  return use.pipe(Effect.provide(runtime.pipe(Layer.provide(environment))))
}
