import { type EventBusSettings, layerFromSettings } from '@maocode/events-bus'
import { BootTrace, definePlugin, Kernel, type KernelShape, layer as kernelLayer, type ObserverFailureHandler, type Plugin } from '@maocode/kernel'
import { sqlDecisionRing } from '@maocode/observability/decisions-sql'
import { reportHealth } from '@maocode/observability/health'
import { sqlUsageStore } from '@maocode/observability/usage-store-sql'
import { makeRelayCarriers, RelayCarriers } from '@maocode/relay/carrier'
import { makeRelayPortals, RelayPortals } from '@maocode/relay/config'
import { RelayPeerApp } from '@maocode/relay/config'
// Contracts only: the runs plugin itself (and XState) loads with its built-in, not with every module that boots a runtime.
import { type RecoveryReport, runsRecover } from '@maocode/runs/contracts'
import { openStorage, type StorageDriver } from '@maocode/storage'
import { sqliteDriver } from '@maocode/storage-sqlite'
import type { PluginHost, PluginHostOptions, PluginSource } from '@maocode/plugin-host'
import { makeConnectionRegistry, type RunningServer } from '@maocode/transport'
import { ServerConnections } from '@maocode/server-clients/contracts'
import { settingsFrom } from '@maocode/server-clients/settings'
import {
  Cause,
  Clock,
  Config,
  Context,
  type Duration,
  Effect,
  Exit,
  FileSystem,
  Layer,
  Option,
  Path,
  PubSub,
  Redacted,
  Ref,
  Scope,
  Semaphore,
  Schema,
  Stream,
} from 'effect'
import * as Digest from 'effect/crypto/Digest'
import type { ChildProcessSpawner } from 'effect/process'
import { type BuiltinPlugin, builtinPlugins, resolveBuiltins, type RuntimeServices } from './builtins.ts'
import { integrationQueueBuiltin } from './integration-queue-builtin.ts'
import type { ResolvedProfile } from './user-profiles.ts'
import { TriggersRuntime } from './triggers-builtin.ts'
import {
  type InstallationDocument,
  type InvalidConfig,
  ConfigLayers,
  loadInstallation,
  type MaocodeConfig,
  type PluginLoad,
  type ProfileConfig,
  RuntimeConfig,
  RuntimeLocations,
  RuntimeProfile,
  runtimePaths,
} from './config.ts'
import { ConfigStore, type ConfigStoreShape, ConfigStores, type JsonObject } from './config-store.ts'
import { FederationMount, makeFederationMount } from './federation-mount.ts'
import { makeWebAppMount, WebAppMount } from './web-mount.ts'
import { type ConfigApplied, LiveConfig, LiveConfigRules, type LiveConfigShape, type LiveState, type PendingRestart } from './live-config.ts'
import { withLocalParticipant } from './participant.ts'
import { preparePluginApiSource } from './plugin-api.ts'
import { type ActivePlugins, PluginApplyFailed, PluginControl, type PluginControlShape } from './plugin-control.ts'
import { type BuiltinProbation, makeBuiltinProbation } from './builtin-probation.ts'
import { pluginsDisable } from './plugin-switch-contracts.ts'
import { type Profile, type RuntimeInfo, runtimePlugin } from './runtime-plugin.ts'
import { layerEnvSecrets, Secrets, secretsUsed } from './secrets.ts'
import { cacheTokensOf, type CacheTokens } from './cache-tokens.ts'
import { backendSecretsLookup } from '@maocode/runtime-contracts/secret-backends'
import type { ServeRestarted, ServeRestartFailed } from '@maocode/runtime-contracts/serve-restart'
import type { MountedRoute, ServerControl, ServerHandoff } from './server.ts'
import { makeProjectTrust, type TrustChange, type TrustInfo, type TrustReport, TrustStore } from './trust.ts'
import { approvalIssuers, contributionArrangers, coreScopeModel } from './vocabulary.ts'
import { bootRecovery, recoveryConcurrency } from './boot-recovery.ts'
import { applyStagedRestore } from './backup-staged.ts'
import { loadComputePlugins } from './compute-hosted.ts'
import { loadPlugin } from './plugin-loaders.gen.ts'

/**
 * A detached observer that failed shows in `health.list` instead of only in a log. A failure while observing
 * `health.report` itself is only logged, so a broken health observer cannot report itself forever.
 */
const reportObserverFailure: ObserverFailureHandler = failure =>
  failure.operationId === 'health.report'
    ? Effect.logWarning(`observer ${failure.contribution} on health.report failed`, failure.cause)
    : reportHealth({
        source: `observer:${failure.contribution}`,
        problem: `the observer ${failure.contribution} on ${failure.operationId} failed; the call it watched was not affected`,
        hint: `Check or disable the plugin ${failure.pluginId} (mao plugins disable ${failure.pluginId}); mao ops explain ${failure.operationId} lists its observers.`,
        cause: failure.cause,
      })

interface HostedExtras {
  /** Built-in ids to list in `runtime.info`, in load order. */
  readonly ids: ReadonlyArray<string>
  /** Plugins the runtime hosts on top of its built-ins; they need nothing beyond the entry's platform services. */
  readonly plugins: ReadonlyArray<Plugin<RuntimeServices | ChildProcessSpawner.ChildProcessSpawner>>
  /** Operation ids a hosted plugin serves, added to the transport exposure (fleet's coordinator). */
  readonly expose: ReadonlyArray<string>
}

const federationUrl = (config: MaocodeConfig) => config.federation.publicUrl ?? `http://${config.server.host}:${config.server.port}`

const trustInfoOf = (report: TrustReport): TrustInfo => ({
  project: report.project,
  status: report.status,
  source: report.source,
  fingerprint: report.fingerprint,
  hint: report.hint,
})

/** The plugin sources a project contributes: `.maocode/plugins` plus the directories its config declares, when they exist. */
const projectSourcesOf = (report: TrustReport): ReadonlyArray<PluginSource> =>
  report.loads.directories.filter(directory => directory.exists).map(directory => ({ name: directory.name, directory: directory.directory }))

const dedupeSources = (sources: ReadonlyArray<PluginSource>) =>
  sources.filter((source, index) => sources.findIndex(other => other.directory === source.directory) === index)

const isInstalledSource = (source: PluginSource) => source.name.startsWith('installed-')

/**
 * Installation sources, then the installed plugins the merged config enables (a trusted project may disable one), then
 * the project's own directories.
 */
const candidateSources = (options: {
  readonly merged: MaocodeConfig
  readonly installation: MaocodeConfig
  readonly projectSources: ReadonlyArray<PluginSource>
}) =>
  dedupeSources([
    ...options.installation.plugins.sources.filter(source => !isInstalledSource(source)),
    ...options.merged.plugins.sources.filter(isInstalledSource),
    ...options.projectSources,
  ])

const installedIdsOf = (sources: ReadonlyArray<PluginSource>) => sources.filter(isInstalledSource).map(source => source.name.slice('installed-'.length))

type FederationModule = typeof import('@maocode/federation')
type FederationNodeModule = typeof import('@maocode/federation/node')
type RelayPeerModule = typeof import('@maocode/relay/peer')
type FleetModule = typeof import('@maocode/fleet')

/**
 * Federation as a runtime built-in: ensure the installation identity (created on first boot), load the plugin, and
 * register the peer-facing app so the server profile mounts it beside the transport. The identity lives exactly as long
 * as the runtime's generation, like every other plugin resource.
 */
const hostedFederation = (
  federation: FederationModule,
  node: FederationNodeModule,
  url: string,
  settings: MaocodeConfig['federation'],
  relay: RelayPeerModule,
) =>
  definePlugin({
    id: federation.federationPlugin.id,
    version: federation.federationPlugin.version,
    operations: federation.federationPlugin.operations ?? [],
    setup: Effect.gen(function* () {
      // Peer calls to a `relays://` host go through its relay, signed in as this installation (VT8); others stay plain HTTP.
      const services = yield* Layer.build(
        node.layerFederatedInstallation({ url, peerHttpClient: peer => relay.makeRelayHttpClient({ underlying: peer.client, identity: peer.identity }) }),
      )
      const contributions = yield* Effect.provideContext(
        federation.makeFederationPlugin({ redaction: settings.redaction, peerTimeoutMs: settings.peerTimeoutMs }).setup,
        services,
      )
      const installation = Context.get(services, federation.LocalInstallation)
      const identities = Context.get(services, federation.KeyIdentities)
      const events = Context.get(services, federation.FederationEvents)
      const mount = yield* FederationMount
      yield* Ref.set(
        mount,
        Option.some(kernel => federation.makeFederationApp({ kernel, identities, installation: installation.identity, events })),
      )
      return contributions
    }),
  })

/**
 * The optional built-ins, imported only when config enables them: the fleet coordinator (server profile only) and the
 * federation identity plus peer-facing app. Keeping the imports dynamic is what keeps a default boot free of them.
 */
const loadHostedExtras = Effect.fn('runtime hosted extras')(function* (options: { readonly profile: Profile; readonly config: MaocodeConfig }) {
  const plugins: Array<Plugin<RuntimeServices | ChildProcessSpawner.ChildProcessSpawner>> = []
  const ids: Array<string> = []
  const expose: Array<string> = []

  if (options.profile === 'server' && options.config.fleet.enabled) {
    const fleet: FleetModule = yield* Effect.promise(() => loadPlugin('@maocode/fleet'))
    const settings = options.config.fleet
    plugins.push(
      fleet.hostedFleetPlugin({
        listen: settings.listen,
        leaseTtlMs: settings.leaseTtlMs,
        heartbeatMs: settings.heartbeatMs,
        commandTimeoutMs: settings.commandTimeoutMs,
        testCommand: settings.testCommand,
        minFreeDiskMb: settings.minFreeDiskMb,
        // The rejoin tokens live in the installation's data directory, so a restart of `mao serve` admits its workers again.
        stateDirectory: options.config.dataDir,
      }),
    )
    ids.push('fleet')
    expose.push(...fleet.fleetOperationIds)
    // On-demand workers ride on the coordinator: `fleet.compute.enabled` adds compute and its enabled adapters.
    if (settings.compute?.enabled === true) {
      const hosted = yield* loadComputePlugins(settings.compute)
      plugins.push(...hosted.plugins)
      ids.push(...hosted.ids)
      expose.push(...hosted.expose)
    }
  }

  if (options.config.federation.enabled) {
    const federation: FederationModule = yield* Effect.promise(() => loadPlugin('@maocode/federation'))
    const node: FederationNodeModule = yield* Effect.promise(() => import('@maocode/federation/node'))
    const relay: RelayPeerModule = yield* Effect.promise(() => import('@maocode/relay/peer'))
    plugins.push(hostedFederation(federation, node, federationUrl(options.config), options.config.federation, relay))
    ids.push('federation')
  }

  return { ids, plugins, expose } satisfies HostedExtras
})

export interface ProfileOptions {
  /** The project directory whose `.maocode/` is read. Default: the current directory. `null`: no project. */
  readonly project?: string | null
  /** The built-in list. Default `builtinPlugins`; extend it to add a built-in. */
  readonly builtins?: ReadonlyArray<BuiltinPlugin>
  /** Plugins an entry point adds to the base set (an app's run kinds, a test's fixtures). They never hot-reload. */
  readonly plugins?: ReadonlyArray<Plugin<RuntimeServices>>
  /**
   * Boot only these of the enabled built-ins (and what they require): the CLI's one-shot query names the entries its
   * operation's plan needs. Omitted: every enabled built-in.
   */
  readonly onlyBuiltins?: ReadonlyArray<string>
  /** A capability-scoped one-shot query leaves stranded runs for a complete generation. Defaults to true. */
  readonly recoverRuns?: boolean
  /** How long each core read may take while a built-in switched on live is on probation. Default fifteen seconds. */
  readonly probationHealthBudget?: Duration.Input
  /** Overrides `plugins.load`: a one-shot CLI command passes `off`, so the plugin host is never imported. */
  readonly pluginLoad?: PluginLoad
  /**
   * Overrides `server.host` / `server.port` for this process (the server profile and `mao serve --port` use it);
   * `handoff` takes a taken port over from the server holding it (`mao serve --restart`).
   */
  readonly server?: {
    readonly host?: string
    readonly port?: number | undefined
    readonly handoff?: ServerHandoff | undefined
    /** `serve.restart` in this process: the `mao serve` command starts its successor (`apps/cli/src/serve-handoff.ts`). */
    readonly restart?: Effect.Effect<ServeRestarted, ServeRestartFailed> | undefined
    /** Emits when a successor `restart` started died and this server serves on (`--hot` watches core saves again). */
    readonly servingAgain?: Stream.Stream<void> | undefined
  }
  /**
   * Storage drivers this profile adds beside `sqlite` (`@maocode/storage-sqlite`), selected by `storage.driver`: an
   * in-memory driver in a test, a second engine in a distribution.
   */
  readonly storageDrivers?: ReadonlyArray<StorageDriver>
  /**
   * Where configuration documents live. Default: the files under the home and the project (`ConfigStores.file`). A
   * SQLite or Durable Object store boots and live-reloads the runtime the same way.
   */
  readonly configStore?: Layer.Layer<ConfigStore, unknown, FileSystem.FileSystem | Path.Path>
  /**
   * Apply configuration edits as they happen (`ConfigStore.changes`). Default: on for the server profile and whenever
   * plugin files are watched (`plugins.load: watch`), off for one-shot commands. `config.set` applies either way.
   */
  readonly watchConfig?: boolean
  /**
   * The default for `HostLifetime.submitOnly` when the process provides no opinion: a host that builds these options
   * directly (an embedded kernel in a script) says here that it lives for one call. The CLI provides the service instead,
   * because one CLI process composes several boots.
   */
  readonly submitOnly?: boolean
  /**
   * The live-event backend when the installation's `events.backend` is unset. Default `sqlite` for a file-backed home
   * (the `mao` CLI, the web dev server, the SDK's `connectLocal`), so every process on the home sees each other's
   * changes live. A `:memory:` database always stays in-process: no other process can read it.
   */
  readonly eventsBackend?: 'in-process' | 'sqlite'
  /**
   * Reload a built-in plugin in this process when its source in this checkout is saved (`mao serve --hot`,
   * `hot-plugins.ts`). Off by default; a bundle has no sources and ignores it.
   */
  readonly hot?: boolean
}

/** What the hosting process says about its own lifetime: `submitOnly` boots record durably and pump nothing. */
interface HostLifetimeShape {
  readonly submitOnly?: boolean
}

/**
 * Who owns the fibers a boot starts, as a property of the host process: a one-shot `mao` command exits after its call, so
 * a pump forked into it would die and leave its target claimed, while a server, daemon or embedded kernel pumps and
 * recovers. Default: long-lived, which is every runtime that outlives one call.
 */
const HostLifetime = Context.Reference<HostLifetimeShape>('maocode/runtime/HostLifetime', {
  defaultValue: (): HostLifetimeShape => ({ submitOnly: false }),
})

/**
 * The built-in list a boot composes. A one-shot process keeps the integration queue's declaration but asks it to submit
 * only: a pump forked into a process that exits leaves its target claimed, which is what a landing nobody finished looks
 * like. Every other entry is untouched, so the catalog stays the same data on every host.
 */
const hostLifetimeCatalog = (catalog: ReadonlyArray<BuiltinPlugin>, submitOnly: boolean): ReadonlyArray<BuiltinPlugin> =>
  submitOnly ? catalog.map(entry => (entry.id === 'integration-queue' ? integrationQueueBuiltin({ submitOnly: true }) : entry)) : catalog

/** The bus settings a runtime starts with: the installation's, else the profile's default, never SQLite for `:memory:`. */
const eventSettings = (config: MaocodeConfig, fallback: 'in-process' | 'sqlite'): EventBusSettings => {
  const configured = config.events?.backend ?? fallback
  const backend = configured === 'sqlite' && config.sqlite.endsWith(':memory:') ? 'in-process' : configured
  return { ...config.events, backend }
}

export interface RuntimeShape {
  readonly profile: Profile
  /** The configuration at boot. `LiveConfig.current` is the one the current generation runs with. */
  readonly config: MaocodeConfig
  readonly info: Effect.Effect<RuntimeInfo>
  /** Waits for boot recovery, when enabled and the runs plugin is present. Workers never recover. */
  readonly recovery: Effect.Effect<Option.Option<RecoveryReport>, unknown>
  /** The address at boot (server profile). `address` follows a rebind after `server.host` / `server.port` change. */
  readonly server: Option.Option<RunningServer>
  readonly address: Effect.Effect<Option.Option<RunningServer>>
  /**
   * Closes the server profile's listener (`ServerControl.release`); the kernel keeps running to finish its runs, and the
   * trigger supervisor, the chat listener and the relay connection keep running until `stopBackground`. Nothing elsewhere.
   */
  readonly release: Effect.Effect<void>
  /**
   * Stops the trigger supervisor, the chat listener and the relay connection: a server whose successor passed its
   * probation hands them over, so nothing fires or answers twice. Until then they stay here, and a rollback keeps them.
   */
  readonly stopBackground: Effect.Effect<void>
  /**
   * Starts the trigger supervisor, the chat listener and the relay connection once. A server that took its port over
   * (`server.handoff`) boots without them and starts them when the server it replaced handed them over; every other
   * server starts them at boot. Calling it again does nothing.
   */
  readonly startBackground: Effect.Effect<void>
  /** Binds the released address again (`ServerControl.rebind`): a takeover whose successor died gives the port back. */
  readonly rebind: Effect.Effect<Option.Option<RunningServer>, unknown>
}

export class Runtime extends Context.Service<Runtime, RuntimeShape>()('maocode/runtime/Runtime') {}

const serverModule = Effect.promise(() => import('./server.ts'))

const sameJson = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right)

/** A profile's resolved settings as the JSON document `config.resolve` reads a path from. */
const profileJson = (config: ProfileConfig): JsonObject =>
  Option.getOrElse(Schema.decodeUnknownOption(Schema.Record(Schema.String, Schema.Json))(config), () => ({}))

/**
 * Gives a plugin's setup the configuration of the generation it is built for, so a rebuilt built-in reads the new
 * `RuntimeConfig` (the kernel captured the boot one). Getters keep plugins whose operations change at run time working.
 */
const withRuntimeServices = <R>(options: {
  readonly plugin: Plugin<R>
  readonly config: Effect.Effect<MaocodeConfig>
  readonly profile: Effect.Effect<ResolvedProfile | null>
}): Plugin<R> => ({
  get id() {
    return options.plugin.id
  },
  get version() {
    return options.plugin.version
  },
  get operations() {
    return options.plugin.operations ?? []
  },
  setup: Effect.gen(function* () {
    const config = yield* options.config
    const profile = yield* options.profile
    return yield* options.plugin.setup.pipe(
      Effect.provideService(RuntimeConfig, config),
      Effect.provideService(RuntimeProfile, profile),
      Effect.provideService(RuntimeLocations, { home: config.home, project: config.project }),
    )
  }),
})

const applyFailed = (error: InvalidConfig | { readonly _tag: string; readonly message: string }) =>
  error._tag === 'InvalidConfig' && 'hint' in error && typeof error.hint === 'string'
    ? new PluginApplyFailed({ message: error.message, hint: error.hint })
    : new PluginApplyFailed({
        message: `the configuration could not be read: ${error.message}`,
        hint: 'Check NOTRECODE_HOME and the configuration store, then apply again.',
      })

/** The file store over this home, with thread documents under the configured data directory. */
const defaultConfigStore = (paths: { readonly home: string; readonly project: string | null }) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const bootstrap = yield* ConfigStores.file({ home: paths.home })
    const installation = yield* loadInstallation({ home: paths.home, store: bootstrap })
    const dataDir = path.resolve(paths.home, installation.value.dataDir ?? 'data')
    return yield* ConfigStores.file({ home: paths.home, dataDir, watchProject: paths.project })
  })

/** The composition root behind `local`, `server` and `worker`. */
export const runtimeLayer = (profile: Profile, options: ProfileOptions = {}) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const started = yield* Clock.currentTimeMillis
      const paths = yield* runtimePaths({ project: options.project })
      const store: ConfigStoreShape =
        options.configStore === undefined ? yield* defaultConfigStore(paths) : Context.get(yield* Layer.build(options.configStore), ConfigStore)
      const installation = yield* loadInstallation({ home: paths.home, store })
      /** `mao --safe` / `NOTRECODE_SAFE=1`: no profile and no project config, and no plugin files; the recovery boot. */
      const safe = Option.getOrElse(yield* Config.option(Config.String('NOTRECODE_SAFE')), () => '') !== ''
      // Trust is decided before the project document is read: an untrusted repository cannot even make boot fail through it.
      const trust = yield* makeProjectTrust({
        home: paths.home,
        policy: { default: installation.value.trust?.default ?? 'ask', reaskOnChange: installation.value.trust?.reaskOnChange ?? true },
      }).pipe(Effect.provide(Digest.layerWebCrypto))
      const bootTrust = paths.project === null ? null : yield* trust.status(paths.project)
      const includeProject = bootTrust === null || bootTrust.status === 'trusted'
      const layers = yield* BootTrace.phase('config decode', ConfigLayers.load({ project: options.project, installation, includeProject, store, safe }))
      const loaded = layers.config
      // Project sources are installation sources plus what a (trusted) project contributes; the plugin host gates the latter.
      const installationConfig = (yield* ConfigLayers.load({ project: null, installation, store, safe })).config
      const projectSources = bootTrust === null ? [] : projectSourcesOf(bootTrust)
      const candidates = candidateSources({ merged: loaded, installation: installationConfig, projectSources })
      const trustedNow = bootTrust === null || bootTrust.status === 'trusted'
      const activeSources = trustedNow ? candidates : installationConfig.plugins.sources
      // A worker serves what its coordinator pins; it never picks up plugin files on its own. Safe mode loads none.
      const load: PluginLoad = profile === 'worker' || safe ? 'off' : (options.pluginLoad ?? loaded.plugins.load)
      const withOverrides = (file: MaocodeConfig, sources: MaocodeConfig['plugins']['sources']): MaocodeConfig => ({
        ...file,
        project: paths.project,
        server: {
          ...file.server,
          ...(options.server?.host === undefined ? {} : { host: options.server.host }),
          ...(options.server?.port === undefined ? {} : { port: options.server.port }),
        },
        plugins: { ...file.plugins, load, sources: load === 'off' ? [] : sources },
      })
      const config = withOverrides(loaded, activeSources)
      const lifetime = yield* HostLifetime
      const catalog = hostLifetimeCatalog(options.builtins ?? builtinPlugins, lifetime.submitOnly ?? options.submitOnly ?? false)
      // A boot that loads plugin files composes every enabled built-in, whatever narrowing a one-shot query asked for
      // (`onlyBuiltins`): a plugin file may target any built-in's operations — the guide's `exposeTools` targets mcp's
      // `tools.exposed` — so a narrowed base rejects the whole file with `contributions target unknown operation`.
      const narrowing = load === 'off' && options.onlyBuiltins !== undefined ? { only: options.onlyBuiltins } : {}
      const builtins = yield* BootTrace.phase('plugin resolution', resolveBuiltins({ builtins: catalog, config, ...narrowing }))
      const hostedRef = yield* Ref.make(yield* loadHostedExtras({ profile, config }))
      const federationMount = yield* makeFederationMount
      const webAppMount = yield* makeWebAppMount
      yield* fs.makeDirectory(config.dataDir, { recursive: true })
      // A restore into this home's open database staged it; it replaces the old file before SQLite opens.
      yield* applyStagedRestore(config.sqlite)
      const info = yield* Ref.make<RuntimeInfo>({
        profile,
        home: config.home,
        project: config.project,
        participant: config.participant,
        sqlite: config.sqlite,
        plugins: { load, sources: load === 'off' ? [] : activeSources, builtin: [...builtins.ids, ...(yield* Ref.get(hostedRef)).ids] },
        approvals: config.approvals.mode,
        trust: bootTrust === null ? null : trustInfoOf(bootTrust),
        bootMillis: null,
        server: null,
        pendingRestart: [],
      })

      // What the current generation runs with. Setups read it through `withRuntimeServices` (the configuration and the
      // resolved profile); `config.resolve` and the live services (secrets, server, trust) read it per call.
      const bootState: LiveState & { readonly file: MaocodeConfig } = {
        config,
        file: loaded,
        installation: installation.raw,
        project: layers.project?.raw ?? null,
        profile: layers.profile === null ? null : profileJson(layers.profile.config),
      }
      const live = yield* Ref.make(bootState)
      const currentConfig = Effect.map(Ref.get(live), state => state.config)
      // The resolved user profile, for what a plugin cannot read from the merged configuration (the accounts it declares).
      const profileRef = yield* Ref.make<ResolvedProfile | null>(layers.profile)
      const currentProfile = Effect.flatMap(Ref.get(profileRef), resolved => Effect.succeed(resolved))
      const servicesOf = <R>(plugin: Plugin<R>) => withRuntimeServices({ plugin, config: currentConfig, profile: currentProfile })
      // audit-justified unbounded-queue: one event per applied config change, at human speed
      const appliedHub = yield* PubSub.unbounded<ConfigApplied>()
      const applyRef = yield* Ref.make<Option.Option<(force: boolean) => Effect.Effect<ConfigApplied, PluginApplyFailed>>>(Option.none())
      const notBooted = new PluginApplyFailed({ message: 'the runtime is still booting', hint: 'Retry once the runtime is up.' })
      const liveConfig: LiveConfigShape = {
        current: currentConfig,
        apply: applyOptions =>
          Effect.flatMap(Ref.get(applyRef), bound =>
            Option.match(bound, { onNone: () => Effect.fail(notBooted), onSome: run => run(applyOptions?.force ?? false) }),
          ),
        resolve: LiveConfigRules.resolver({ catalog, state: Ref.get(live), store }),
        applied: Stream.fromPubSub(appliedHub),
      }

      const ownPlugin = runtimePlugin(info, paths.project, options.server?.restart)
      const extraPlugins = (options.plugins ?? []).map(servicesOf)
      const baseOf = (
        resolved: ReadonlyArray<Plugin<RuntimeServices>>,
        hosted: HostedExtras,
      ): ReadonlyArray<Plugin<RuntimeServices | ChildProcessSpawner.ChildProcessSpawner>> => [
        ownPlugin,
        ...resolved.map(servicesOf),
        ...hosted.plugins.map(servicesOf),
        ...extraPlugins,
      ]
      const base = baseOf(builtins.plugins, yield* Ref.get(hostedRef))

      // Trust state the plugin host gates on, and the report the running info shows. Both change only through `trust.*`
      // or a changed trust policy.
      const trustReport = yield* Ref.make<Option.Option<TrustReport>>(Option.fromNullishOr(bootTrust))
      const projectDirectories = yield* Ref.make<ReadonlySet<string>>(new Set(projectSources.map(source => source.directory)))
      const hostRef = yield* Ref.make<Option.Option<PluginHost>>(Option.none())
      const canonicalProject = bootTrust === null ? null : bootTrust.project

      // The plugin manager's view of this composition root; `apply` is bound once the kernel (and host) exist.
      const platform = yield* Effect.context<FileSystem.FileSystem | Path.Path>()
      const ownIds = () => [ownPlugin.id, ...extraPlugins.map(plugin => plugin.id)]
      const activeRef = yield* Ref.make<Omit<ActivePlugins, 'reverted'>>({
        builtin: builtins.ids,
        members: builtins.members,
        definitions: builtins.definitions,
        installed: load === 'off' ? [] : installedIdsOf(activeSources),
        base: [...ownIds(), ...(yield* Ref.get(hostedRef)).plugins.map(plugin => plugin.id)],
        hosting: load !== 'off',
      })
      const installedSettings = yield* Ref.make(config.plugins.installed)
      const kernelRef = yield* Ref.make<Option.Option<KernelShape>>(Option.none())
      const probationRef = yield* Ref.make<Option.Option<BuiltinProbation>>(Option.none())
      const projectTrusted = Effect.map(Ref.get(trustReport), report => Option.match(report, { onNone: () => true, onSome: each => each.status === 'trusted' }))
      const readDocuments = (preloaded?: InstallationDocument) =>
        Effect.gen(function* () {
          const trusted = yield* projectTrusted
          const freshInstallation = preloaded ?? (yield* loadInstallation({ home: paths.home, store }))
          const fresh = yield* ConfigLayers.load({
            project: options.project,
            installation: freshInstallation,
            includeProject: trusted && !safe,
            store,
            safe,
          })
          const freshInstallationOnly = (yield* ConfigLayers.load({ project: null, installation: freshInstallation, store, safe })).config
          return { fresh, freshInstallation, freshInstallationOnly }
        }).pipe(Effect.provideContext(platform), Effect.mapError(applyFailed))
      const pluginControl: PluginControlShape = {
        catalog,
        home: paths.home,
        project: paths.project,
        files: {
          installation: store.location({ scope: 'installation' }),
          project: paths.project === null ? null : store.location({ scope: 'project', project: paths.project }),
        },
        projectTrusted,
        read: Effect.map(readDocuments(), each => ({ ...each.fresh.config, project: paths.project })),
        active: Effect.gen(function* () {
          const active = yield* Ref.get(activeRef)
          const probation = yield* Ref.get(probationRef)
          return { ...active, reverted: Option.isSome(probation) ? yield* probation.value.reverted : {} }
        }),
        settingsOf: id => Effect.map(Ref.get(installedSettings), settings => settings[id]?.config),
        prepareSource: directory => Effect.asVoid(preparePluginApiSource(directory)),
        apply: Effect.flatMap(liveConfig.apply({ force: true }), () =>
          Effect.flatMap(Ref.get(kernelRef), kernel => Option.match(kernel, { onNone: () => Effect.fail(notBooted), onSome: shape => shape.generation })),
        ),
      }

      // Storage is provided to the kernel layer, so one connection lives exactly as long as the runtime.
      const storage = BootTrace.layer(
        'DB open/migrate',
        yield* openStorage({ drivers: [sqliteDriver, ...(options.storageDrivers ?? [])], filename: config.sqlite, settings: config.storage }),
      )
      // One connection registry per serving process: the transport reports sessions and their in-flight calls to it and
      // the server-clients plugin reads and persists them. A profile that serves nothing pays no tracking.
      const connections =
        profile === 'server' && config.plugins.builtin['server-clients']?.enabled !== false
          ? yield* makeConnectionRegistry({ httpIdleMillis: settingsFrom(config).httpIdleMillis })
          : undefined
      const services = Layer.mergeAll(
        Layer.succeed(RuntimeConfig, config),
        ...(connections === undefined ? [] : [Layer.succeed(ServerConnections, connections)]),
        Layer.succeed(TrustStore, trust),
        layerEnvSecrets({
          mapping: Effect.map(currentConfig, each => each.secrets),
          homeSecrets: `${paths.home}/secrets`,
          lookup: backendSecretsLookup({ kernel: Ref.get(kernelRef), mapping: Effect.map(currentConfig, each => each.secrets) }),
          // A caller never waits on, nor fails because of, the last-used time: without the secrets plugin it is not kept.
          onResolved: alias =>
            Effect.flatMap(Ref.get(kernelRef), kernel =>
              Option.match(kernel, { onNone: () => Effect.void, onSome: shape => Effect.ignore(shape.invoke(secretsUsed, { alias })) }),
            ),
        }),
        // Persisted, so `decisions.recent` (and `mao decisions`) also lists what another process recorded.
        sqlDecisionRing(),
        sqlUsageStore,
        Layer.succeed(FederationMount, federationMount),
        // Empty until the `web-app` built-in registers its page and session resolver; the server profile reads both.
        Layer.succeed(WebAppMount, webAppMount),
        // Paired installations reach the same peer app through the relay (`relay.pair`); empty until federation registers it.
        Layer.succeed(RelayPeerApp, {
          app: kernel =>
            Effect.map(
              Ref.get(federationMount),
              Option.map(make => make(kernel)),
            ),
        }),
        // Empty until a carrier plugin (carrier-iroh) registers in its setup; the relay reads it per serve and join.
        Layer.effect(RelayCarriers, makeRelayCarriers),
        // Empty until the portals built-in registers its server in its setup; the relay asks it per portal channel.
        Layer.effect(RelayPortals, makeRelayPortals),
        Layer.succeed(PluginControl, pluginControl),
        Layer.succeed(ConfigStore, store),
        Layer.succeed(LiveConfig, liveConfig),
        // Built once per runtime, so watchers keep their feeds across generations; `events.backend: sqlite` reaches
        // every process on this home (a CLI sees what `mao serve` publishes).
        layerFromSettings(eventSettings(config, options.eventsBackend ?? 'sqlite')),
      ).pipe(Layer.provideMerge(storage))
      // With plugin loading on, the host composes `base`, its own plugin and the plugin files as soon as boot starts.
      // Composing `base` here as well ran every built-in's setup twice per boot (60 setups, both generations).
      const kernel = kernelLayer(load === 'off' ? base : [ownPlugin], {
        planCacheCapacity: config.planCacheCapacity,
        scopes: coreScopeModel,
        approvalIssuers,
        arrangers: contributionArrangers,
        onObserverFailure: reportObserverFailure,
      }).pipe(Layer.provideMerge(services))

      const boot = Effect.gen(function* () {
        const shape = yield* Kernel
        yield* Ref.set(kernelRef, Option.some(shape))
        const probation = yield* makeBuiltinProbation({
          kernel: shape,
          probation: config.plugins.probation,
          healthBudget: options.probationHealthBudget,
          disable: id => shape.invoke(pluginsDisable, { id }),
        })
        yield* Ref.set(probationRef, Option.some(probation))
        // Captured once: a cache token is resolved per config apply without threading the service through the ref's type.
        const secretsForCache = yield* Secrets
        if (load !== 'off') {
          const { makePluginHost } = yield* Effect.promise(() => import('@maocode/plugin-host'))
          const sourceTrust = (source: PluginSource) =>
            Effect.gen(function* () {
              const directories = yield* Ref.get(projectDirectories)
              if (!directories.has(source.directory)) return true
              return Option.exists(yield* Ref.get(trustReport), report => report.status === 'trusted')
            })
          const secrets = yield* Secrets
          // Plugins written in other languages (stdio, WASM, Lua): their files hold data only, this loader runs them confined.
          const { makeLanguageHost } = yield* Effect.promise(() => import('@maocode/language-host'))
          const languages = yield* makeLanguageHost({ allowUnenforced: config.plugins.isolationNetwork.allowUnenforced })
          const hostOptions: PluginHostOptions = {
            kernel: shape,
            base,
            sources: candidates,
            sourceTrust,
            historyDirectory: config.plugins.historyDirectory,
            historyLimit: config.plugins.historyLimit,
            imports: config.plugins.imports,
            // Isolated plugins reach secrets and their own config only through the host, which checks their grant first.
            isolation: {
              resolveSecret: ref => Effect.map(secrets.resolve(ref), Redacted.value),
              settingsOf: id => Effect.map(Ref.get(installedSettings), settings => settings[id]?.config),
              network: config.plugins.isolationNetwork,
            },
            loaders: [languages.loader],
            // A dropped-in plugin file imports @maocode/kernel, effect and the rest: the shims written per source make
            // those resolve to this process's copies instead of a package the installation does not have on disk.
            prepareSource: preparePluginApiSource,
          }
          const probation = config.plugins.probation
          const host = yield* makePluginHost(
            probation === null
              ? hostOptions
              : { ...hostOptions, probation: { window: `${probation.windowSeconds} seconds`, maxDefects: probation.maxDefects } },
          ).pipe(Effect.provide(Digest.layerWebCrypto))
          yield* Ref.set(hostRef, Option.some(host))
          const bootstrap = (yield* shape.generation).id
          const outcome = yield* host.reload
          // The host kept the bootstrap generation (no generation with its plugin could be built): serve `base` as a boot
          // without the host does, so a base that cannot compose fails the boot instead of leaving only runtime.info.
          if ((yield* shape.generation).id === bootstrap) yield* shape.reload(base)
          if (outcome._tag === 'Kept')
            yield* Effect.logWarning(`plugin files were not loaded: ${outcome.reason}. Fix the plugin file, or inspect plugins.history and use plugins.revert.`)
          if (load === 'watch') yield* Effect.forkScoped(host.watch)
        }
        /** Applies a grant or revoke in this process: the project sources load or drop without a restart. */
        const applyTrust = (change: TrustChange, options: { readonly reapply: boolean }) =>
          Effect.gen(function* () {
            if (canonicalProject === null || change.report.project !== canonicalProject) return
            const nextProjectSources = projectSourcesOf(change.report)
            yield* Ref.set(trustReport, Option.some(change.report))
            yield* Ref.set(projectDirectories, new Set(nextProjectSources.map(source => source.directory)))
            const hosting = yield* Ref.get(hostRef)
            if (Option.isSome(hosting)) {
              const installationSources = (yield* readDocuments().pipe(Effect.option)).pipe(
                Option.match({ onNone: () => installationConfig.plugins.sources, onSome: each => each.freshInstallationOnly.plugins.sources }),
              )
              yield* hosting.value.setSources(dedupeSources([...installationSources, ...nextProjectSources]))
              const outcome = yield* hosting.value.refreshSources
              if (outcome._tag === 'Kept')
                yield* Effect.logWarning(
                  `project trust changed, but its plugins were not loaded: ${outcome.reason}. Fix the plugin file, then grant trust again.`,
                )
            }
            const sources = Option.isSome(hosting) ? yield* hosting.value.sources : activeSources
            yield* Ref.update(info, current => ({
              ...current,
              trust: trustInfoOf(change.report),
              plugins: { ...current.plugins, sources: load === 'off' ? [] : sources },
            }))
            // The project's own config (its profiles, approvals, settings) only counts once trusted, so re-apply it now:
            // a human just confirmed those files, and the profiles list and every client reload on the new generation.
            // Skipped from inside a config apply (the policy path below): that apply already holds the apply semaphore.
            if (options.reapply)
              yield* liveConfig
                .apply({ force: true })
                .pipe(Effect.catch(error => Effect.logWarning(`project trust changed, but its config was not re-applied: ${error.message}`)))
          })
        yield* trust.setReaction(change => applyTrust(change, { reapply: true }))

        const federationRoutes = Effect.map(Ref.get(federationMount), factory =>
          Option.match(factory, { onNone: (): ReadonlyArray<MountedRoute> => [], onSome: make => [{ prefix: '/federation/', app: make(shape) }] }),
        )
        /** The `/v8/artifacts` tokens, resolved from `secret:` aliases on every apply: a rotated token needs no restart. */
        const cacheTokensFor = (next: MaocodeConfig): Effect.Effect<CacheTokens | undefined> =>
          cacheTokensOf(next).pipe(Effect.provideService(Secrets, secretsForCache))
        const serverRef = yield* Ref.make<Option.Option<ServerControl>>(Option.none())

        /**
         * Turns the configuration documents into what runs: trust policy re-evaluated, built-ins and hosted extras
         * re-resolved, installed sources re-listed, one make-before-break swap, then the server re-keyed or rebound.
         * `restart` keys keep their running value and are listed in `runtime.info.pendingRestart`.
         */
        const applyLock = yield* Semaphore.make(1)
        const applyConfig = (force: boolean) =>
          Effect.gen(function* () {
            const previous = yield* Ref.get(live)
            const freshInstallation = yield* loadInstallation({ home: paths.home, store }).pipe(Effect.provideContext(platform), Effect.mapError(applyFailed))
            const policy = { default: freshInstallation.value.trust?.default ?? 'ask', reaskOnChange: freshInstallation.value.trust?.reaskOnChange ?? true }
            const policyChanged = !sameJson(policy, { default: previous.config.trust.default, reaskOnChange: previous.config.trust.reaskOnChange })
            yield* trust.setPolicy(policy)
            // Only a changed policy re-decides trust here; a grant or revoke already applies through `trust.*`.
            if (policyChanged && paths.project !== null && canonicalProject !== null) {
              const before = Option.getOrNull(yield* Ref.get(trustReport))
              const report = yield* Effect.option(trust.status(paths.project))
              if (Option.isSome(report) && report.value.status !== before?.status)
                yield* applyTrust({ report: report.value, previous: before?.status ?? null }, { reapply: false })
            }
            const read = yield* readDocuments(freshInstallation)
            const nextProject: JsonObject | null = read.fresh.project?.raw ?? null
            const nextProfile = read.fresh.profile === null ? null : profileJson(read.fresh.profile.config)
            const unchanged =
              sameJson(previous.installation, freshInstallation.raw) && sameJson(previous.project, nextProject) && sameJson(previous.profile, nextProfile)
            if (unchanged && !force) return { generation: null, changed: [], pendingRestart: (yield* Ref.get(info)).pendingRestart } satisfies ConfigApplied
            const held = LiveConfigRules.holdRestartKeys({ running: previous.config, previous: bootState.file, next: read.fresh.config })
            const report = Option.getOrNull(yield* Ref.get(trustReport))
            const nextCandidates = candidateSources({
              merged: read.fresh.config,
              installation: read.freshInstallationOnly,
              projectSources: report === null ? [] : projectSourcesOf(report),
            })
            const next = withOverrides(held.config, nextCandidates)
            const changed = [
              ...LiveConfigRules.changedRuntimeKeys(previous.file, read.fresh.config),
              ...LiveConfigRules.changedBuiltins(previous.file, read.fresh.config).map(id => `plugins.builtin.${id}`),
            ]
            const resolved = yield* resolveBuiltins({ builtins: catalog, config: next, ...narrowing }).pipe(Effect.mapError(applyFailed))
            // A built-in switched on by this apply is on probation from its first setup: metered, then health-checked.
            const servingBuiltins = new Set((yield* Ref.get(activeRef)).builtin)
            const turnedOn = resolved.ids.filter(id => !servingBuiltins.has(id))
            yield* probation.watch(turnedOn)
            const ownerOf = new Map(Object.entries(resolved.members).flatMap(([id, members]) => members.map(member => [member, id] as const)))
            const metered = yield* Effect.forEach(resolved.plugins, plugin => {
              const owner = ownerOf.get(plugin.id)
              return owner === undefined ? Effect.succeed(plugin) : probation.instrument(owner, plugin)
            })
            const previousHosted = yield* Ref.get(hostedRef)
            const hostedChanged = !sameJson(previous.config.fleet, next.fleet) || !sameJson(previous.config.federation, next.federation)
            const hosted = hostedChanged ? yield* loadHostedExtras({ profile, config: next }) : previousHosted
            const nextBase = baseOf(metered, hosted)
            const hosting = yield* Ref.get(hostRef)
            // Setups of the next generation read what is active (the manager marks MCP tools only when mcp loads) and the
            // next configuration (`withRuntimeServices`); a rejected generation restores all three.
            const previousActive = yield* Ref.getAndUpdate(activeRef, current => ({
              ...current,
              builtin: resolved.ids,
              members: resolved.members,
              definitions: resolved.definitions,
              base: [...ownIds(), ...hosted.plugins.map(plugin => plugin.id)],
            }))
            const previousSettings = yield* Ref.getAndSet(installedSettings, next.plugins.installed)
            yield* Ref.set(live, { config: next, file: read.fresh.config, installation: freshInstallation.raw, project: nextProject, profile: nextProfile })
            yield* Ref.set(profileRef, read.fresh.profile)
            const pendingRestart: ReadonlyArray<PendingRestart> = held.held
            // Published with the swap, so a client that sees the new generation reads the new info.
            const previousInfo = yield* Ref.getAndUpdate(info, current => ({
              ...current,
              approvals: next.approvals.mode,
              plugins: { ...current.plugins, builtin: [...resolved.ids, ...hosted.ids] },
              pendingRestart,
            }))
            const previousMount = yield* Ref.getAndSet(federationMount, Option.none())
            // The page and the session resolver belong to a generation: cleared here, so a built-in switched off stops serving
            // instead of leaving the last generation's route mounted, and re-registered by the next generation's setup.
            const previousWebApp = yield* Ref.getAndSet(webAppMount.app, Option.none())
            const previousWebCredentials = yield* Ref.getAndSet(webAppMount.credentials, Option.none())
            const settle = <A, E>(swap: Effect.Effect<A, E>) =>
              swap.pipe(
                Effect.onError(() =>
                  Effect.all([
                    Ref.set(activeRef, previousActive),
                    Ref.set(installedSettings, previousSettings),
                    Ref.set(live, previous),
                    Ref.set(info, previousInfo),
                    Ref.set(federationMount, previousMount),
                    Ref.set(webAppMount.app, previousWebApp),
                    Ref.set(webAppMount.credentials, previousWebCredentials),
                  ]),
                ),
              )
            if (Option.isSome(hosting)) {
              yield* settle(
                Effect.flatMap(hosting.value.reconfigure({ base: nextBase, sources: nextCandidates }), outcome =>
                  outcome._tag === 'Kept'
                    ? Effect.fail(
                        new PluginApplyFailed({
                          message: `the new plugin set was not loaded: ${outcome.reason}`,
                          hint: 'The previous plugins keep serving; fix the reported plugin or config, then apply again.',
                        }),
                      )
                    : Effect.void,
                ),
              )
            } else {
              yield* settle(shape.reload(nextBase, { strict: true })).pipe(
                Effect.mapError(
                  error =>
                    new PluginApplyFailed({
                      message: `the new plugin set was rejected: ${error.errors.map(each => each.message).join('; ')}`,
                      hint: 'The previous plugins keep serving; fix the reported plugin or config, then apply again.',
                    }),
                ),
              )
            }
            yield* Ref.set(hostedRef, hosted)
            const sources = Option.isSome(hosting) ? yield* hosting.value.sources : []
            yield* Ref.update(activeRef, current => ({ ...current, installed: installedIdsOf(sources) }))
            const serving = yield* Ref.get(serverRef)
            const address = Option.isSome(serving)
              ? Option.some(
                  (yield* serving.value
                    .update({
                      config: next,
                      extraExpose: hosted.expose,
                      ...(yield* serverModule).routesFor({
                        config: next,
                        kernel: shape,
                        federation: yield* federationRoutes,
                        cacheTokens: yield* cacheTokensFor(next),
                      }),
                      web: webAppMount,
                    })
                    .pipe(
                      Effect.mapError(
                        error =>
                          new PluginApplyFailed({
                            message: `the plugins applied, but the server kept its previous settings: ${error instanceof Error ? error.message : String(error)}`,
                            hint: 'Fix server.tokens (each secret must be set) or free server.port, then save the config again.',
                          }),
                      ),
                    )).address,
                )
              : Option.none()
            yield* Ref.update(info, current => ({
              ...current,
              plugins: { ...current.plugins, sources },
              server: Option.isSome(address) ? address.value : current.server,
            }))
            if (pendingRestart.length > 0)
              yield* Effect.logWarning(
                `config saved, but ${pendingRestart.map(each => `${each.key} (${each.reason})`).join('; ')} applies after a restart. ${pendingRestart[0]?.hint ?? ''}`,
              )
            yield* probation.start(turnedOn)
            const generation = yield* shape.generation
            const applied: ConfigApplied = { generation: generation.id, changed, pendingRestart }
            yield* PubSub.publish(appliedHub, applied)
            return applied
          }).pipe(Effect.withSpan('config apply', { attributes: { force } }))
        yield* Ref.set(
          applyRef,
          Option.some((force: boolean) => applyLock.withPermit(applyConfig(force))),
        )

        // After the first plugin load: runs pinned on hot plugins resume on the same plan identity. A profile that keeps
        // running also comes back to a run another process still leases, once the deadline that lease reported passes.
        const operations = yield* shape.operations
        const recover = options.recoverRuns !== false && profile !== 'worker' && operations.some(operation => operation.id === runsRecover.id)
        const recovery = recover
          ? yield* bootRecovery({
              recover: shape
                .invoke(runsRecover, { concurrency: recoveryConcurrency })
                .pipe(Effect.tapCause(cause => Effect.logWarning('boot recovery of runs failed; call runs.recover again or inspect runs.list', cause))),
            })
          : undefined
        // The trigger supervisor, the chat listener and the relay connection belong to the server that holds the address
        // past its probation: a draining server stops them only once its successor proved itself (`stopBackground`), and a
        // successor starts them only then (`startBackground`), so nothing fires or answers twice and a rollback loses none.
        const background = yield* Scope.fork(yield* Effect.scope)
        if (profile === 'server') {
          const module = yield* serverModule
          const hosted = yield* Ref.get(hostedRef)
          const control = yield* module.startServer({
            config,
            kernel: shape,
            connections,
            extraExpose: hosted.expose,
            ...module.routesFor({ config, kernel: shape, federation: yield* federationRoutes, cacheTokens: yield* cacheTokensFor(config) }),
            web: webAppMount,
            handoff: options.server?.handoff,
          })
          yield* Ref.set(serverRef, Option.some(control))
        }
        const backgroundStarted = yield* Ref.make(false)
        const startBackground = Effect.gen(function* () {
          if (profile !== 'server' || (yield* Ref.getAndSet(backgroundStarted, true))) return
          // A served installation keeps its triggers firing for as long as it serves (`plugins.builtin.triggers.config.supervise`).
          if (TriggersRuntime.supervise(config) && operations.some(operation => operation.id === 'triggers.run'))
            yield* Effect.forkIn(
              shape.streamEncoded('triggers.run', {}).pipe(
                Stream.runDrain,
                Effect.catchCause(cause => Effect.logWarning('the trigger supervisor stopped; restart mao serve, or run mao triggers run', cause)),
              ),
              background,
            )
          // A served installation with the chat bridge on keeps its chat connection (the Discord Gateway) while it serves.
          if (operations.some(operation => operation.id === 'chatBridge.serve'))
            yield* Effect.forkIn(
              shape.streamEncoded('chatBridge.serve', {}).pipe(
                Stream.runDrain,
                Effect.catchCause(cause => Effect.logWarning('the chat bridge stopped listening; run mao chat-bridge status, then restart mao serve', cause)),
              ),
              background,
            )
          // A served installation with the relay built-in on keeps its outbound relay connection while it serves.
          if (operations.some(operation => operation.id === 'relay.serve'))
            yield* Effect.forkIn(
              shape.streamEncoded('relay.serve', {}).pipe(
                Stream.runDrain,
                Effect.catchCause(cause =>
                  Effect.logWarning('the relay connection stopped; check plugins.builtin.relay.config.url, then restart mao serve', cause),
                ),
              ),
              background,
            )
        })
        if (options.server?.handoff === undefined) yield* startBackground
        const watchConfig = options.watchConfig ?? (profile === 'server' || load === 'watch')
        if (watchConfig && profile !== 'worker')
          yield* Effect.gen(function* () {
            yield* Effect.forkScoped(
              store.changes.pipe(
                Stream.filter(target => target.scope !== 'thread'),
                Stream.debounce('50 millis'),
                Stream.runForEach(() =>
                  liveConfig.apply().pipe(
                    Effect.catch(error => Effect.logWarning(`a config edit was not applied: ${error.message}. ${error.hint}`)),
                    withLocalParticipant({ participant: config.participant, project: config.project }),
                  ),
                ),
              ),
              // Subscribed before boot returns: a write right after boot (a SQLite store never yields) is not missed.
              { startImmediately: true },
            )
            // Reading `changes` is what installs the store's watchers: boot ends only once they buffer their events, so
            // a config saved right after boot (the edit a person is most likely to make) cannot be missed.
            yield* store.armed
          })
        // `mao serve --hot`: a built-in's source saved in this checkout reloads here, through the same strict apply.
        if (options.hot === true && profile !== 'worker') {
          const { watchHotBuiltins } = yield* Effect.promise(() => import('./hot-plugins.ts'))
          const path = yield* Path.Path
          const restartForHot = options.server?.restart
          // Awaited: the watchers are live before the server answers, so no save made after that is missed.
          yield* watchHotBuiltins({
            apply: liveConfig.apply({ force: true }).pipe(withLocalParticipant({ participant: config.participant, project: config.project })),
            cacheDir: path.join(paths.home, 'cache', 'hot'),
            report: line => Effect.logWarning(line),
            reportHealth,
            // A core edit runs the takeover `mao serve --restart` runs: make-before-break, rolled back if the successor dies.
            onCoreEdit:
              restartForHot === undefined
                ? undefined
                : () => Effect.map(restartForHot, started => `handed over to pid ${started.nextPid}; this one finishes its runs and exits`),
            servingAgain: options.server?.servingAgain,
          }).pipe(Effect.catchCause(cause => Effect.logWarning('hot: built-in plugin sources are not watched; restart mao serve --hot', cause)))
        }
        // `trust.json` is per home, not per runtime: another process (`mao trust` in a shell, another runtime) may
        // grant or revoke while this one keeps running. `trust.*` reactions only fire in the process that called them,
        // so watch the file and send a changed verdict through the same `applyTrust` path.
        const trustProject = paths.project
        if (watchConfig && trustProject !== null && canonicalProject !== null) {
          const path = yield* Path.Path
          const trustFile = path.join(paths.home, 'trust.json')
          const unreadableReport = (previous: TrustReport | null, reason: string): TrustReport => ({
            project: canonicalProject,
            status: 'untrusted',
            source: 'none',
            fingerprint: previous?.fingerprint ?? '',
            trustedFingerprint: null,
            reaskOnChange: previous?.reaskOnChange ?? true,
            loads: { config: null, files: [], large: [], plugins: [], directories: [], hooks: [] },
            hint: `${trustFile} is unreadable (${reason}), so this project is not trusted. Fix or remove ${trustFile}, then grant trust again.`,
          })
          yield* Effect.forkScoped(
            fs.watch(paths.home).pipe(
              Stream.filter(event => path.basename(event.path) === 'trust.json'),
              Stream.debounce('50 millis'),
              Stream.catchTag('PlatformError', error =>
                Stream.drain(
                  Stream.fromEffect(
                    Effect.logWarning(
                      `stopped watching ${trustFile} for trust changes from other processes (${error.message}); a change applies at the next restart`,
                    ),
                  ),
                ),
              ),
              Stream.runForEach(() =>
                Effect.gen(function* () {
                  const previous = Option.getOrNull(yield* Ref.get(trustReport))
                  const report = yield* trust.status(trustProject).pipe(
                    Effect.catchCause(cause => {
                      const reason = Option.match(Cause.findErrorOption(cause), { onNone: () => Cause.pretty(cause), onSome: error => error.reason })
                      return Effect.logWarning(
                        `could not read ${trustFile} (${reason}); this project is not trusted until the store is fixed. Fix or remove ${trustFile}, then grant trust again.`,
                      ).pipe(Effect.as(unreadableReport(previous, reason)))
                    }),
                  )
                  if (report.status === previous?.status) return
                  yield* applyTrust({ report, previous: previous?.status ?? null }, { reapply: true })
                }).pipe(
                  Effect.catchCause(cause =>
                    Effect.logWarning(
                      `a trust change from another process was not applied (${Cause.pretty(cause)}). Grant or revoke again, or restart the runtime.`,
                    ),
                  ),
                ),
              ),
            ),
            { startImmediately: true },
          )
        }
        const serving = yield* Ref.get(serverRef)
        const address = Option.isSome(serving) ? Effect.map(serving.value.address, Option.some) : Effect.succeedNone
        const bootAddress = yield* address
        const bootMillis = (yield* Clock.currentTimeMillis) - started
        yield* Ref.update(info, current => ({ ...current, bootMillis, server: Option.getOrNull(bootAddress) }))
        const runtime: RuntimeShape = {
          profile,
          config,
          info: Ref.get(info),
          recovery: recovery === undefined ? Effect.succeedNone : Effect.map(recovery.first, Option.some),
          server: bootAddress,
          address,
          release: Option.isSome(serving) ? serving.value.release : Effect.void,
          stopBackground: Scope.close(background, Exit.void),
          startBackground,
          rebind: Option.isSome(serving) ? Effect.map(serving.value.rebind, Option.some) : Effect.succeedNone,
        }
        return runtime
      }).pipe(Effect.withSpan('runtime boot', { attributes: { profile } }))

      // Boot work (`runs.recover`, the first plugin load, the server) runs as the configured identity, so a recovery's
      // provenance is the installation's participant rather than the kernel's `local` default.
      const booted = boot.pipe(withLocalParticipant({ participant: config.participant, project: config.project }))
      return Layer.effect(Runtime, booted).pipe(Layer.provideMerge(kernel))
    }),
  )
