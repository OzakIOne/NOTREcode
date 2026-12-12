import * as NodeServices from '@effect/platform-node/NodeServices'
import { AgentLoopSettings, agentLoopPlugin, ThreadSettings } from '@maocode/agent-loop'
import { withConfigBuiltin } from '@maocode/config/builtin'
import { instructionsPlugin } from '@maocode/instructions'
import { CurrentInvocation, Kernel, type Plugin, withInvocation } from '@maocode/kernel'
import { memoryPlugin } from '@maocode/memory'
import { pluginManagerBuiltin } from '@maocode/plugin-manager/builtin'
import { ModelsSettings, modelsPlugins, offlineModels, scriptedModels, type ScriptedStep } from '@maocode/models'
import { builtin, builtinPlugins, type BuiltinPlugin, localInvocation, Runtime, runtimeLayer, type RuntimeServices } from '@maocode/runtime'
import { registerPluginApiModules } from '@maocode/runtime/plugin-api-registry'
import { ConfigProvider, Context, Effect, type FileSystem, Layer, ManagedRuntime, type Path, Schema, Stream } from 'effect'
import { FetchHttpClient } from 'effect/http'
import type { ChildProcessSpawner } from 'effect/process'
import { makeClient, type MaocodeClient } from './client.ts'
import type { Connection } from './connection.ts'

/**
 * A plugin file's imports (`@maocode/kernel`, `effect`, …) resolve to this process's copies through the `node_modules`
 * shims written beside the plugin files. The module list loads on first use, and stays out of the runtime: a host that
 * never loads a plugin file (a thin terminal client) must not bundle the effect barrel behind it.
 */
registerPluginApiModules(() => import('@maocode/runtime/plugin-api-modules').then(modules => modules.pluginApiModules))

/** The optional built-ins `connectLocal` adds on top of the runtime's, under the same ids (and config keys) as `mao`. */
const localCapabilities = ['models', 'agent-loop', 'instructions', 'memory'] as const
type LocalCapability = (typeof localCapabilities)[number]

type PlatformServices = FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner

export interface LocalOptions {
  /** The installation directory (`NOTRECODE_HOME`). Default: `NOTRECODE_HOME`, else `~/.maocode`. */
  readonly home?: string
  /** The project whose `.maocode/` is read (once trusted). Default: the current directory; `null` for none. */
  readonly project?: string | null
  /** Configuration variables (`NOTRECODE_SECRET_<ALIAS>`, …) layered over the process environment. */
  readonly env?: Readonly<Record<string, string>>
  /** `server` also binds the transport from `server.*` in the installation config (the address is in `runtime.info`). */
  readonly profile?: 'local' | 'server'
  /** Overrides `server.host` / `server.port` for this process. */
  readonly server?: { readonly host?: string; readonly port?: number }
  /** Hot plugin loading. Default `off`: a script pays for no watcher; pass `watch` or `once` to load plugin directories. */
  readonly pluginLoad?: 'watch' | 'once' | 'off'
  /** Built-ins turned on unless the config says otherwise. Default: all of `localCapabilities`. */
  readonly capabilities?: ReadonlyArray<LocalCapability>
  /**
   * The `config` built-in as well (`config.*`, `profiles.*`): the settings registry covers every entry this connection
   * boots, so `profiles.list` names the built-ins a profile switches and `mao`-style settings reads work in a full
   * client (the TUI's Settings › Profile equivalent). Default false: a script pays for no settings registry.
   */
  readonly config?: boolean
  /** Scripted model turns: adds the `scripted/*` provider (and makes it the default model) for demos and tests. */
  readonly scripted?: ReadonlyArray<ScriptedStep>
  /** Tests only: adds the `offline/default` demo model, which answers how to add an account. Default false. */
  readonly offlineModel?: boolean
  /** More built-in entries, after the SDK's. */
  readonly builtins?: ReadonlyArray<BuiltinPlugin>
  /** Plugins added to every generation (your own operations, fixtures). */
  readonly plugins?: ReadonlyArray<Plugin<RuntimeServices>>
  /** Platform services. Default: `NodeServices.layer`. */
  readonly platform?: Layer.Layer<PlatformServices>
}

const NoConfig = Schema.Struct({})

/** The SDK's capability entries; ids match `mao`'s, so one `config.json` configures both. */
const capabilityBuiltins = (options: LocalOptions): ReadonlyArray<BuiltinPlugin> => {
  const enabled = new Set<LocalCapability>(options.capabilities ?? localCapabilities)
  const scripted = options.scripted
  return [
    builtin({
      id: 'models',
      description: 'Language-model access and provider plugins; accounts come from plugins.builtin.models.config.accounts.',
      enabledByDefault: enabled.has('models'),
      config: ModelsSettings,
      plugins: config => [
        ...modelsPlugins(config, FetchHttpClient.layer),
        ...(scripted === undefined ? [] : [scriptedModels({ turns: scripted })]),
        ...(options.offlineModel === true ? [offlineModels()] : []),
      ],
    }),
    builtin({
      id: 'agent-loop',
      description: 'The native agent loop (agent.run and the agent.turn run kind).',
      manifest: { requires: { plugins: ['runs', 'threads', 'models'] } },
      enabledByDefault: enabled.has('agent-loop'),
      config: AgentLoopSettings,
      threadSettings: ThreadSettings.fields,
      plugins: config => [
        agentLoopPlugin(config.defaultModel === undefined && scripted !== undefined ? { ...config, defaultModel: 'scripted/default' } : config),
      ],
    }),
    builtin({
      id: 'instructions',
      description: 'AGENTS.md, CLAUDE.md and rule discovery for the project.',
      enabledByDefault: enabled.has('instructions'),
      config: NoConfig,
      plugins: () => [instructionsPlugin()],
    }),
    builtin({
      id: 'memory',
      description: 'Durable notes, ranked search and prompt-ready digests.',
      enabledByDefault: enabled.has('memory'),
      config: NoConfig,
      plugins: () => [memoryPlugin()],
    }),
  ]
}

const configLayer = (options: LocalOptions) => {
  const variables = { ...options.env, ...(options.home === undefined ? {} : { NOTRECODE_HOME: options.home }) }
  return Object.keys(variables).length === 0 ? Layer.empty : ConfigProvider.layerAdd(ConfigProvider.fromUnknown(variables), { asPrimary: true })
}

/** The local runtime layer `connectLocal` boots: the chosen profile with the runtime's and the SDK's built-ins. */
const localRuntimeLayer = (options: LocalOptions = {}) => {
  const entries = [...builtinPlugins, pluginManagerBuiltin, ...capabilityBuiltins(options), ...(options.builtins ?? [])]
  return runtimeLayer(options.profile ?? 'local', {
    ...(options.project === undefined ? {} : { project: options.project }),
    // `config` last, as in `mao`: its registry covers every entry before it.
    builtins: options.config === true ? withConfigBuiltin(entries) : entries,
    pluginLoad: options.pluginLoad ?? 'off',
    ...(options.plugins === undefined ? {} : { plugins: options.plugins }),
    ...(options.server === undefined ? {} : { server: options.server }),
  }).pipe(Layer.provideMerge(Layer.mergeAll(options.platform ?? NodeServices.layer, configLayer(options))))
}

/**
 * The in-process channel: a runtime booted on the first call (not before), shared by every later call and closed by
 * `close`. Calls run as the installation's configured participant, scoped to the project, with a fresh correlation id,
 * exactly like `mao` commands. Boot failures (`InvalidConfig`, `SecretNotFound`) reject the first call, with a `hint`.
 */
export const localConnection = (options: LocalOptions = {}): Connection => {
  const managed = ManagedRuntime.make(localRuntimeLayer(options))
  const booted = Effect.runSync(
    Effect.cached(
      Effect.gen(function* () {
        const context = yield* managed.contextEffect
        const runtime = Context.get(context, Runtime)
        // Never race boot recovery: it would take this script's first run for a stranded one.
        yield* Effect.ignore(runtime.recovery)
        const info = yield* runtime.info
        return { context, kernel: Context.get(context, Kernel), participant: runtime.config.participant, project: info.project }
      }).pipe(Effect.orDie),
    ),
  )
  const invocationOf = (session: Effect.Success<typeof booted>) => localInvocation({ participant: session.participant, project: session.project })
  const inSession = <A, E>(use: (session: Effect.Success<typeof booted>) => Effect.Effect<A, E, never>) =>
    Effect.flatMap(booted, session => use(session).pipe(withInvocation(invocationOf(session)), Effect.provideContext(session.context)))
  const streamInSession = <A, E>(use: (session: Effect.Success<typeof booted>) => Stream.Stream<A, E, never>) =>
    Stream.unwrap(
      Effect.map(booted, session => use(session).pipe(Stream.provideService(CurrentInvocation, invocationOf(session)), Stream.provideContext(session.context))),
    )
  return {
    channel: 'local',
    participant: Effect.map(booted, session => session.participant),
    invoke: (operation, input) => inSession(session => session.kernel.invoke(operation, input)),
    stream: (operation, input) => streamInSession(session => session.kernel.stream(operation, input)),
    invokeEncoded: (operationId, input) => inSession(session => session.kernel.invokeEncoded(operationId, input)),
    streamEncoded: (operationId, input) => streamInSession(session => session.kernel.streamEncoded(operationId, input)),
    generations: streamInSession(session => session.kernel.generations),
    close: managed.disposeEffect,
  }
}

/** Boots maocode in this process, lazily, and returns the same client `connect` returns for a remote server. */
export const connectLocal = (options: LocalOptions = {}): MaocodeClient => makeClient(localConnection(options))
