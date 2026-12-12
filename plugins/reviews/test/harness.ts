import * as NodeServices from '@effect/platform-node/NodeServices'
import { type AgentLoopSettings, agentLoopPlugin } from '@maocode/agent-loop'
import { definePlugin, Kernel, type Plugin } from '@maocode/kernel'
import { instructionsPlugin } from '@maocode/instructions'
import { modelsPlugin, scriptedModels, type ScriptedStep } from '@maocode/models'
import { type RunState, runsWatch } from '@maocode/runs'
import { builtin, builtinPlugins, local, type Runtime, type RuntimeServices } from '@maocode/runtime'
import { messagesList, messagesSend, threadsCreate } from '@maocode/threads/contracts'
import { approvalsPlugin, type ApprovalsOptions, ShellJobs, toolsCorePlugin, Workspace } from '@maocode/tools-core'
import { ConfigProvider, Effect, FileSystem, Layer, Path, Schema, Stream } from 'effect'
import { envelopesPlugin, type ReviewsPluginOptions, reviewsPlugin } from '../src/index.ts'

const NoConfig = Schema.Struct({})

const withSetupServices = <R>(plugin: Plugin<R>, services: Layer.Layer<R>): Plugin<never> =>
  definePlugin({
    id: plugin.id,
    version: plugin.version,
    operations: plugin.operations ?? [],
    setup: Effect.flatMap(Layer.build(services), context => Effect.provide(plugin.setup, context)),
  })

export const scratch = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-reviews-' })
  const home = path.join(root, 'home')
  const workspace = path.join(root, 'workspace')
  yield* fs.makeDirectory(workspace, { recursive: true })
  return {
    home,
    workspace,
    write: (name: string, text: string) => fs.writeFileString(path.join(workspace, name), text),
    read: (name: string) => fs.readFileString(path.join(workspace, name)),
    exists: (name: string) => fs.exists(path.join(workspace, name)),
  }
})

export interface SessionOptions {
  readonly home: string
  readonly workspace: string
  readonly turns: ReadonlyArray<ScriptedStep>
  readonly agentLoop?: AgentLoopSettings
  readonly reviews?: Omit<ReviewsPluginOptions, 'threadMode'>
  readonly approvals?: ApprovalsOptions
  readonly plugins?: ReadonlyArray<Plugin<RuntimeServices>>
}

/**
 * One process lifetime: the local runtime profile (so the kernel trusts the runtime's real `approvalIssuers`) with the
 * scripted models, tools-core, the agent loop and the reviews + envelopes plugins configured by the test.
 */
export const session = <A, E>(options: SessionOptions, use: Effect.Effect<A, E, Kernel | Runtime>) => {
  const tools = withSetupServices(toolsCorePlugin(), Layer.mergeAll(NodeServices.layer, Workspace.layer(options.workspace), ShellJobs.layer))
  const extra = [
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
      plugins: () => [instructionsPlugin({ globalRoots: [], home: options.home })],
    }),
    builtin({
      id: 'agent-loop',
      description: 'Native agent loop.',
      enabledByDefault: true,
      config: NoConfig,
      plugins: () => [agentLoopPlugin({ defaultModel: 'scripted/default', ...options.agentLoop })],
    }),
    builtin({
      id: 'reviews',
      description: 'Review gates and approval envelopes.',
      enabledByDefault: true,
      config: NoConfig,
      plugins: () => [reviewsPlugin(options.reviews ?? {}), envelopesPlugin],
    }),
  ]
  const runtime = local({
    project: null,
    pluginLoad: 'off',
    builtins: [...builtinPlugins.filter(entry => entry.id !== 'reviews'), ...extra],
    plugins: options.plugins ?? [],
  })
  const environment = Layer.mergeAll(NodeServices.layer, ConfigProvider.layer(ConfigProvider.fromEnv({ env: { NOTRECODE_HOME: options.home } })))
  return use.pipe(Effect.provide(runtime.pipe(Layer.provide(environment))))
}

export const startThread = (text: string) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const thread = yield* kernel.invoke(threadsCreate, { title: 'task' })
    yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text }] })
    return thread.id
  })

export const messagesOf = (threadId: string) =>
  Effect.flatMap(Effect.service(Kernel), kernel => Effect.map(kernel.invoke(messagesList, { thread: threadId, limit: 500 }), page => page.messages))

/** Resolves once the run reaches `state` (from its journal, so it also sees a state reached before the call). */
export const untilState = (runId: string, state: RunState) =>
  Effect.flatMap(Effect.service(Kernel), kernel =>
    kernel.stream(runsWatch, { runId }).pipe(
      Stream.filter(entry => entry.event._tag === 'Lifecycle' && entry.event.state === state),
      Stream.runHead,
    ),
  )

/** The last user text of a model request: what the model answers. */
export const lastUserText = (request: { readonly messages: ReadonlyArray<{ readonly role: string; readonly content: unknown }> }) => {
  const last = request.messages.findLast(message => message.role === 'user')
  return typeof last?.content === 'string' ? last.content : ''
}
