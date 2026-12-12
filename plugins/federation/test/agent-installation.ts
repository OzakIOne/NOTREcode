import * as NodeServices from '@effect/platform-node/NodeServices'
import { AgentLoopSettings, ThreadSettings, agentLoopPlugin } from '@maocode/agent-loop'
import { withConfigBuiltin } from '@maocode/config/builtin'
import { instructionsPlugin } from '@maocode/instructions'
import { definePlugin, Kernel, type Plugin } from '@maocode/kernel'
import { modelsPlugin, scriptedModels, type ScriptedStep } from '@maocode/models'
import { builtin, type BuiltinPlugin, builtinPlugins, local } from '@maocode/runtime'
import { approvalsPlugin, type ApprovalsOptions, ShellJobs, toolsCorePlugin, Workspace } from '@maocode/tools-core'
import { ConfigProvider, Context, Deferred, Effect, FileSystem, Layer, Path, Schema } from 'effect'
import { identitiesEnsure } from '../src/contracts.ts'
import { KeyIdentities, type KeyIdentity } from '../src/identity.ts'
import { makeFederationPlugin } from '../src/plugin.ts'
import { bindFederationServer } from '../src/server.ts'
import { FederationEvents, LocalInstallation } from '../src/services.ts'
import { layerFederatedInstallation } from '../src/node.ts'

const NoConfig = Schema.Struct({})

const scriptedModel = 'scripted/default'

const withSetupServices = <R>(plugin: Plugin<R>, services: Layer.Layer<R>): Plugin<never> =>
  definePlugin({
    id: plugin.id,
    version: plugin.version,
    operations: plugin.operations ?? [],
    setup: Effect.flatMap(Layer.build(services), context => Effect.provide(plugin.setup, context)),
  })

export interface AgentInstallationOptions {
  readonly name: string
  readonly turns: ReadonlyArray<ScriptedStep>
  readonly approvals?: ApprovalsOptions | undefined
  /** Loads the config built-in (`config.*`, thread-scope settings). */
  readonly withConfig?: boolean
  /** Built-in ids left out of this installation, to act as a target whose plugin is missing or older. */
  readonly omitBuiltins?: ReadonlyArray<string> | undefined
  /**
   * More built-ins in this installation (members, for a guarded peer call). A test one carrying the id `members` *replaces*
   * the built-in of that id, since the profile loads one entry per id.
   */
  readonly builtins?: ReadonlyArray<BuiltinPlugin> | undefined
  /** The model the agent loop runs on when a turn names none; any name under the scripted provider. */
  readonly defaultModel?: string
}

/**
 * A real installation with the native agent loop: the runtime's local profile (threads, runs, budgets, triggers…), a
 * scripted model, tools-core in its own workspace, and federation on its own loopback port, as the runtime's server
 * profile hosts it. The peer app is served with the runtime's kernel once it is ready.
 */
export const startAgentInstallation = Effect.fn('federation test agent installation')(function* (options: AgentInstallationOptions) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: `mao-agent-${options.name}-` })
  const home = path.join(root, 'home')
  const workspace = path.join(root, 'workspace')
  yield* fs.makeDirectory(workspace, { recursive: true })
  const server = yield* bindFederationServer({})
  const hosted = yield* Deferred.make<{
    readonly identities: KeyIdentities['Service']
    readonly installation: KeyIdentity
    readonly events: FederationEvents['Service']
  }>()
  const federation = makeFederationPlugin()
  const federationBuiltin = definePlugin({
    id: federation.id,
    version: federation.version,
    operations: federation.operations ?? [],
    setup: Effect.gen(function* () {
      const services = yield* Layer.build(layerFederatedInstallation({ url: server.url }))
      const contributions = yield* Effect.provideContext(federation.setup, services)
      yield* Deferred.succeed(hosted, {
        identities: Context.get(services, KeyIdentities),
        installation: Context.get(services, LocalInstallation).identity,
        events: Context.get(services, FederationEvents),
      })
      return contributions
    }),
  })
  const tools = withSetupServices(toolsCorePlugin(), Layer.mergeAll(NodeServices.layer, Workspace.layer(workspace), ShellJobs.layer))
  const replaced = new Set((options.builtins ?? []).map(entry => entry.id))
  const listed = [
    ...builtinPlugins.filter(entry => !(options.omitBuiltins ?? []).includes(entry.id) && !replaced.has(entry.id)),
    builtin({
      id: 'models',
      description: 'Models with the scripted provider.',
      enabledByDefault: true,
      config: NoConfig,
      plugins: () => [modelsPlugin(), scriptedModels({ turns: options.turns })],
    }),
    builtin({
      id: 'tools',
      description: 'File and shell tools.',
      enabledByDefault: true,
      config: NoConfig,
      plugins: () => (options.approvals === undefined ? [tools] : [tools, approvalsPlugin(options.approvals)]),
    }),
    builtin({
      id: 'instructions',
      description: 'AGENTS.md discovery.',
      enabledByDefault: true,
      config: NoConfig,
      plugins: () => [instructionsPlugin({ globalRoots: [], home })],
    }),
    builtin({
      id: 'agent-loop',
      description: 'Native agent loop.',
      enabledByDefault: true,
      config: AgentLoopSettings,
      threadSettings: ThreadSettings.fields,
      plugins: () => [agentLoopPlugin({ defaultModel: options.defaultModel ?? scriptedModel })],
    }),
    ...(options.builtins ?? []),
  ]
  const builtins = options.withConfig === true ? withConfigBuiltin(listed) : listed
  const runtime = local({ project: null, pluginLoad: 'off', builtins, plugins: [federationBuiltin] })
  const environment = Layer.mergeAll(NodeServices.layer, ConfigProvider.layer(ConfigProvider.fromEnv({ env: { NOTRECODE_HOME: home } })))
  const context = yield* Layer.build(runtime.pipe(Layer.provide(environment)))
  const kernel = Context.get(context, Kernel)
  const services = yield* Deferred.await(hosted)
  yield* server.serve({ kernel, ...services })
  const participant = (name: string) =>
    Effect.map(kernel.invoke(identitiesEnsure, { name }), created => ({ id: created.did, kind: 'human' as const, installation: services.installation.did }))
  return {
    did: services.installation.did,
    url: server.url,
    kernel,
    workspace,
    databasePath: path.join(home, 'data', 'maocode.sqlite'),
    participant,
  }
})
