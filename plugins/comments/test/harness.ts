import * as NodeServices from '@effect/platform-node/NodeServices'
import { AgentLoopSettings, agentLoopPlugin, ThreadSettings } from '@maocode/agent-loop'
import { withConfigBuiltin } from '@maocode/config/builtin'
import type { Kernel } from '@maocode/kernel'
import { modelsPlugin, scriptedModels } from '@maocode/models'
import { builtin, builtinPlugins, local, type Runtime } from '@maocode/runtime'
import { ConfigProvider, Effect, FileSystem, Layer, Path, Schema } from 'effect'

/** A fresh installation home. */
export const scratch = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-comments-' })
  return { home: path.join(root, 'home') }
})

/**
 * One process lifetime on `home`: the local runtime profile a release boots (comments and the inbox are on by default),
 * with the scripted provider and the agent loop so `agent.context` can say what a model call would read.
 */
export const session = <A, E>(options: { readonly home: string }, use: Effect.Effect<A, E, Kernel | Runtime>) => {
  const extra = [
    builtin({
      id: 'models',
      description: 'Models with the scripted provider.',
      enabledByDefault: true,
      config: Schema.Struct({}),
      plugins: () => [modelsPlugin(), scriptedModels({ turns: [] })],
    }),
    builtin({
      id: 'agent-loop',
      description: 'Native agent loop.',
      enabledByDefault: true,
      config: AgentLoopSettings,
      threadSettings: ThreadSettings.fields,
      load: async config => [agentLoopPlugin({ ...config, defaultModel: 'scripted/default' })],
    }),
  ]
  const runtime = local({ project: null, pluginLoad: 'off', builtins: withConfigBuiltin([...builtinPlugins, ...extra]), plugins: [] })
  const environment = Layer.mergeAll(NodeServices.layer, ConfigProvider.layer(ConfigProvider.fromEnv({ env: { NOTRECODE_HOME: options.home } })))
  return use.pipe(Effect.provide(runtime.pipe(Layer.provide(environment))))
}
