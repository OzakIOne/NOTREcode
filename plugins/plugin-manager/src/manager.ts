import { callerIsPerson, CurrentInvocation } from '@notrecode/kernel/invocation'
import { ConfigStore, PluginControl, type PluginControlShape } from '@notrecode/runtime-contracts/services'
import { Host, resolveNetworkWrapper } from '@notrecode/host'
import type { ConformanceReport } from '@notrecode/conformance/report'
import { type GenerationInfo, Kernel, type KernelShape } from '@notrecode/kernel/kernel-service'
import {
  type BuiltinPlugin,
  builtinPackage,
  dropBuiltinEdit,
  HomeSettingsRules,
  isBuiltinEnabled,
  PluginSources,
  requestedBuiltinIds,
  joinBuiltins,
  type OnboardingStep,
  profileSets,
  type PluginManifest,
  pluginApiVersion,
  requiredPlugins,
  satisfiesRange,
  writeBuiltinEdit,
} from '@notrecode/runtime'
import { Verdict } from '@notrecode/kernel/contribution'
import { effectiveMode } from '@notrecode/runtime-contracts/approval-mode'
import { ApprovalModes } from '@notrecode/runtime-contracts/approvals'
import { fromOutside } from '@notrecode/runtime-contracts/calling-agent'
import { PersonGate } from '@notrecode/runtime-contracts/person-only'
import { uiContributions } from '@notrecode/runtime-contracts/ui-contribution'
import { WallClock } from '@notrecode/runtime-contracts/wall-clock'
import { PersonSettings } from '@notrecode/runtime/person-settings'
import { fetchBuiltinSource, releaseBuiltinSource } from '@notrecode/runtime/builtin-source'
import { quarantinedInstalls } from '@notrecode/runtime/plugin-source'
import { sourceRawUrlPattern } from '@notrecode/runtime-contracts/build-stamp'
import { Clock, Config, Context, Effect, Exit, FileSystem, Option, Path, Ref, Schema, SchemaIssue, Stream } from 'effect'
import { Base64 } from 'effect/encoding'
import { FetchHttpClient } from 'effect/http'
import {
  type ConfigIssue,
  type ConfigScope,
  type SwitchScope,
  type ConformanceResult,
  DraftFile,
  type EditDraft,
  type EditRequest,
  type FileChange,
  type GenerationChange,
  type IsolationStatus,
  type LockEntry,
  type Lockfile,
  type OnboardingStepStatus,
  type PluginAnatomy,
  type PluginAsset,
  type PluginImpact,
  type PluginIncoming,
  type PluginSource,
  PluginConfigInvalid,
  type PluginDetail,
  type PluginEditableSource,
  PluginNotFound,
  PluginOperationFailed,
  type PluginPermissions,
  PluginPermissionsMissing,
  PluginRequirementsMissing,
  type PluginStatus,
  type PluginSummary,
  type Requirement,
  SetupPlace,
  type SharingHold,
  type SharingSet,
  type SharingStatus,
  SharingStopRefused,
  StoredUpdate,
  packageManagersQuery,
  SetupManager,
  SharingWords,
  terminalFollowId,
  terminalOpenId,
} from './contracts.ts'
import { admitSource, type AdmissionNote, type AdmissionReport, draftSourceSkip } from './admission.ts'
import { Anatomy } from './anatomy.ts'
import { personRequest } from './edit-request.ts'
import { appendEdit, readEdits } from './edits.ts'
import { runTests, type TestRun } from './create.ts'
import { Grants } from './grants.ts'
import { releaseSourceOf } from './release-source.ts'
import { Incoming } from './incoming.ts'
import { Marketplace } from './marketplace.ts'
import { CheckingOnboarding, harnessSteps, Onboarding, RunFacts, type RunContext } from './onboarding.ts'
import { makePacks, withRollback } from './pack-engine.ts'
import { makePresets } from './preset-engine.ts'
import { Sources } from './sources.ts'
import { type JsonObject, Store } from './store.ts'

/** The manager's own built-in id; disabling it from itself would leave nothing to enable it again. */
export const managerId = 'plugin-manager'

type Manifest = Omit<PluginManifest, 'id'>

/** A lock entry with writable fields, so `kind` and `command` are set only when present. */
type LockEntryFields = { -readonly [Key in keyof LockEntry]: LockEntry[Key] }

/** One config file change inside a transaction: `update` maps the file's current object to the new one. */
export interface Edit {
  readonly file: string
  readonly change: string
  readonly update: (config: JsonObject) => JsonObject
  /**
   * The file is the plugin manager's own record, so an update that leaves it `{}` removes it instead of writing it (the
   * join's record, multiplayer M67): a solo home keeps no empty file behind. A rejected generation writes it back.
   */
  readonly removeWhenEmpty?: true
}

export interface Known {
  readonly id: string
  readonly kind: 'builtin' | 'installed' | 'hot'
  readonly manifest: Manifest
  readonly description: string
  readonly source: string
  readonly builtin: BuiltinPlugin | undefined
  readonly lock: LockEntry | undefined
  /** Configured on in the merged config (hot plugins: always). */
  readonly configured: boolean
  /** Plugin ids in the generation this entry accounts for. */
  readonly members: ReadonlyArray<string>
}

const jsonSchemaOf = (codec: Schema.Top): Schema.Json => {
  const document = Schema.toJsonSchemaDocument(codec)
  const definitions = Object.keys(document.definitions).length === 0 ? {} : { $defs: document.definitions }
  return Option.getOrElse(Schema.decodeUnknownOption(Schema.Json)({ ...document.schema, ...definitions }), () => ({}))
}

const issuesOf = (issue: SchemaIssue.Issue): ReadonlyArray<ConfigIssue> =>
  SchemaIssue.makeFormatterStandardSchemaV1()(issue).issues.map(each => ({
    path: (each.path ?? []).map(segment => String(typeof segment === 'object' ? segment.key : segment)).join('.'),
    message: each.message,
  }))

const changeOf = (info: GenerationInfo): GenerationChange => ({ generation: info.id, ...info.changes })

const isJsonObject = Schema.is(Schema.Record(Schema.String, Schema.Json))

/** The strings of a JSON array, anything else read as none. */
const stringsOf = (value: Schema.Json | undefined): ReadonlyArray<string> =>
  Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : []

/** The join's record with `joined` as its list, the key dropped when nothing is left. */
const withJoinedRecord = (record: JsonObject, joined: ReadonlyArray<string>): JsonObject => {
  const { joined: _joined, ...rest } = record
  return joined.length === 0 ? rest : { ...rest, joined: [...joined] }
}

const matchesOperation = Anatomy.matchesOperation

/** How a refusal names a people table's rows, one and many: the words a person would use, not the table. */
const peopleRows = {
  members_orgs: ['organization', 'organizations'],
  members_memberships: ['membership', 'memberships'],
  members_grants: ['thread grant', 'thread grants'],
  members_invitations: ['organization invitation', 'organization invitations'],
  invites: ['invitation', 'invitations'],
  share_links: ['share link', 'share links'],
  // Only someone else's count (multiplayer D114): the owner's own comments never hold.
  comments: ['comment by someone else', 'comments by other people'],
} satisfies Readonly<Record<string, readonly [string, string]>>

/** Whether a hold's id is a people table a refusal has words for. */
const isWordedTable = (id: string): id is keyof typeof peopleRows => Object.hasOwn(peopleRows, id)

/** What to do about each kind of hold, in the order they are listed. */
const stopHint = (holds: ReadonlyArray<SharingHold>) => {
  const kinds = new Set(holds.map(each => each.kind))
  return [
    kinds.has('data')
      ? 'Each listed row is shared with someone: revoke the invitations and share links, remove the thread grants, the members and organizations.'
      : null,
    holds.some(each => each.id === 'comments')
      ? 'Comments other people wrote are never deleted, so they keep a home shared; your own comments do not hold it.'
      : null,
    kinds.has('token') ? 'Take the other people’s tokens out of the server.tokens setting (`notre config get server.tokens` lists them).' : null,
    kinds.has('switch')
      ? 'The listed plugins are enabled by the active profile: pick another one (`notre profiles use <name>`), or take them out of it.'
      : null,
    kinds.has('unreadable') ? 'Check the database file and its permissions (`notre doctor`).' : null,
    'Then `notre sharing stop` again.',
  ]
    .filter(each => each !== null)
    .join(' ')
}

export interface ManagerOptions {
  /** Where relative local sources resolve (the project, else the current directory). */
  readonly cwd: string
  /** Where a release fetches a built-in's own files from (`plugins.builtinSource`): a URL with `{commit}` and `{path}`. */
  readonly builtinSource?:
    | {
        readonly url?: string | undefined
      }
    | undefined
}

export const makeManager = Effect.fn('manager make')(function* (options: ManagerOptions) {
  const control: PluginControlShape = yield* PluginControl
  const configStore = yield* ConfigStore
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const pluginsDirectory = path.join(control.home, 'plugins')
  const lockFile = path.join(control.home, 'plugins.lock.json')
  const packsDirectory = path.join(control.home, 'packs')
  const stagingDirectory = path.join(control.home, '.plugin-staging')
  /**
   * The built-ins a team join switched on (multiplayer M61, D148; moved here by M64, D154): the join's switches, not the
   * person's, so `sharing.stop` turns them off like the team profile's set. The plugin manager's own file, never the
   * installation file: an older binary decodes config.json strictly, and the owner rolls back by restoring the binary.
   */
  const joinedFile = path.join(control.home, 'sharing-joined.json')
  /** Operation ids per plugin id, computed once per generation through `explain`. */
  const exposures = yield* Ref.make<
    Option.Option<{
      readonly generation: number
      readonly byPlugin: ReadonlyMap<string, ReadonlyArray<string>>
      /** Each plugin's contributions to operations it does not implement, by phase. */
      readonly stepsByPlugin: ReadonlyMap<string, ReadonlyArray<{ readonly operation: string; readonly phase: string }>>
    }>
  >(Option.none())
  const manifests = new Map<string, Manifest>()

  const registryOf = (kernel: KernelShape) =>
    Effect.gen(function* () {
      const generation = yield* kernel.generation
      const cached = yield* Ref.get(exposures)
      if (Option.isSome(cached) && cached.value.generation === generation.id) return cached.value
      const byPlugin = new Map<string, Array<string>>()
      const stepsByPlugin = new Map<string, Array<{ readonly operation: string; readonly phase: string }>>()
      for (const operation of yield* kernel.operations) {
        // An operation with a match key may not explain without an input; it is then attributed to nobody.
        const plan = yield* Effect.exit(kernel.explain(operation))
        if (plan._tag === 'Failure') continue
        const winner = plan.value.impl.winner
        const plugin = winner.slice(0, winner.lastIndexOf('/'))
        byPlugin.set(plugin, [...(byPlugin.get(plugin) ?? []), operation.id])
        for (const step of plan.value.steps)
          if (step.plugin !== plugin)
            stepsByPlugin.set(step.plugin, [...(stepsByPlugin.get(step.plugin) ?? []), { operation: operation.id, phase: step.phase }])
      }
      const registry = { generation: generation.id, byPlugin, stepsByPlugin }
      yield* Ref.set(exposures, Option.some(registry))

      return registry
    })

  const exposedBy = (kernel: KernelShape) => Effect.map(registryOf(kernel), registry => registry.byPlugin)

  const contentRoot = (id: string, entry: LockEntry) => path.join(pluginsDirectory, id, Store.contentDirectory(entry.integrity))

  const installedManifest = (id: string, entry: LockEntry) =>
    Effect.gen(function* () {
      const cached = manifests.get(entry.integrity)
      if (cached !== undefined) return cached
      const read = yield* Effect.option(Sources.readManifest(contentRoot(id, entry)))

      const manifest: Manifest = Option.getOrElse(read, () => ({ entry: entry.entry }))
      manifests.set(entry.integrity, manifest)
      return manifest
    })

  const collect = Effect.gen(function* () {
    const kernel = yield* Kernel
    const config = yield* control.read
    const active = yield* control.active
    const generation = yield* kernel.generation
    const lock = yield* Store.readLock(lockFile)
    const loadedIds = new Set(generation.plugins.map(plugin => plugin.id))
    // `configured` is what the boot loads: a built-in another on built-in requires is on too (builtin-closure.ts), and
    // one whose requirement is off reads `failed` below, never `disabled`.
    const requested = requestedBuiltinIds(control.catalog, config)
    const builtins: Array<Known> = control.catalog.map(entry => ({
      id: entry.id,
      kind: 'builtin',
      manifest: entry.manifest ?? {},
      description: entry.description,
      source: 'builtin',
      builtin: entry,
      lock: undefined,
      configured: requested.has(entry.id),
      members: active.members[entry.id] ?? [],
    }))
    // A built-in this build names but carries no entry for (a core-only build): only its id is known here.
    const catalogIds = new Set(control.catalog.map(entry => entry.id))
    const uncarried: Array<Known> = active.notInstalled
      .filter(id => !catalogIds.has(id))
      .map(id => ({
        id,
        kind: 'builtin',
        manifest: {},
        description: '',
        source: 'builtin',
        builtin: undefined,
        lock: undefined,
        configured: config.plugins.builtin[id]?.enabled !== false,
        members: [],
      }))
    const installedIds = [...new Set([...Object.keys(lock.plugins), ...Object.keys(config.plugins.installed)])].sort()
    const installed = yield* Effect.forEach(installedIds, id =>
      Effect.gen(function* () {
        const entry = lock.plugins[id]
        const manifest: Manifest = entry === undefined ? {} : yield* installedManifest(id, entry)

        return {
          id,
          kind: 'installed',
          manifest,
          description: manifest.description ?? '',
          source: entry === undefined ? 'not in plugins.lock.json' : Sources.describeSource(entry.source),
          builtin: undefined,
          lock: entry,
          configured: config.plugins.installed[id]?.enabled !== false,
          members: [id],
        } satisfies Known
      }),
    )
    const accounted = new Set([...builtins.flatMap(each => each.members), ...installedIds, ...active.base, 'plugin-host'])
    const hot: Array<Known> = generation.plugins
      .filter(plugin => !accounted.has(plugin.id))
      .map(plugin => ({
        id: plugin.id,
        kind: 'hot',
        manifest: {},
        description: 'A plugin file in a plugin folder.',
        source: 'plugin file',
        builtin: undefined,
        lock: undefined,
        configured: true,
        members: [plugin.id],
      }))
    const registered = new Set((yield* kernel.operations).map(operation => operation.id))

    return { kernel, config, active, generation, lock, loadedIds, registered, known: [...builtins, ...uncarried, ...installed, ...hot] }
  }).pipe(Effect.withSpan('plugins collect'))

  type Collected = Effect.Success<typeof collect>

  /**
   * The collect of the call in progress, for the reads its onboarding checks make: `plugins.recommended` lists every
   * plugin again inside `onboarding.status`, and would otherwise collect the installation a second time.
   */
  const CollectedNow = Context.Reference<Collected | undefined>('plugin-manager/CollectedNow', { defaultValue: () => undefined })
  const collectShared = Effect.flatMap(CollectedNow, shared => (shared === undefined ? collect : Effect.succeed(shared)))

  const find = (collected: Collected, id: string) =>
    Option.match(Option.fromNullishOr(collected.known.find(each => each.id === id)), {
      onNone: () =>
        Effect.fail(
          new PluginNotFound({
            id,
            message: `no plugin named ${id}`,
            hint: `\`notre plugins list\` shows every plugin; install one with \`notre plugins install <directory | git URL | npm:package>\`.`,
          }),
        ),
      onSome: Effect.succeed,
    })

  const statusOf = (collected: Collected, known: Known): PluginStatus => {
    if (!known.configured) return 'disabled'
    if (known.kind === 'installed' && !collected.active.hosting) return 'pending'
    if (known.kind === 'builtin' && collected.active.notInstalled.includes(known.id)) return 'not-installed'
    // A built-in entry that resolves no plugin holds settings only (its config). It loads no code, so it cannot fail, unless
    // a plugin it requires is configured off: then the boot drops it and it reads `failed` with that requirement's fix.
    const requirementOff = requiredPlugins(known.manifest).some(each => collected.known.some(other => other.id === each.id && !other.configured))
    if (known.kind === 'builtin' && known.members.length === 0 && !requirementOff) return 'settings-only'
    const loaded = known.members.length > 0 && known.members.every(member => collected.loadedIds.has(member))
    return loaded ? 'enabled' : 'failed'
  }

  /** The version this installation has of `known`: its lock entry, its manifest, else what the generation loaded. */
  const versionOf = (collected: Collected, known: Known): string | undefined =>
    known.lock?.version ?? known.manifest.version ?? collected.generation.plugins.find(plugin => known.members.includes(plugin.id))?.version

  /** Requirements of `known` that are not met when `enabledIds` are the plugins configured on. */
  const missingOf = (collected: Collected, known: Known, enabledIds: ReadonlySet<string>): ReadonlyArray<Requirement> => {
    const requires = known.manifest.requires
    const declared = collected.known.filter(each => enabledIds.has(each.id)).flatMap(each => each.manifest.capabilities?.operations ?? [])
    const operations = (requires?.operations ?? []).filter(id => !collected.registered.has(id) && !declared.some(pattern => matchesOperation(pattern, id)))
    const runtime: ReadonlyArray<Requirement> =
      requires?.notrecode === undefined || satisfiesRange({ version: pluginApiVersion, range: requires.notrecode })
        ? []
        : [
            {
              kind: 'runtime',
              id: 'notrecode',
              wanted: requires.notrecode,
              found: pluginApiVersion,
              fix: `update notrecode, or install a release of ${known.id} written for plugin API ${pluginApiVersion}`,
            },
          ]
    return [
      ...requiredPlugins(known.manifest).flatMap((each): ReadonlyArray<Requirement> => {
        const target = collected.known.find(other => other.id === each.id)
        if (!enabledIds.has(each.id))
          return [
            {
              kind: 'plugin',
              id: each.id,
              fix: target === undefined ? `install it: notre plugins install <source of ${each.id}>` : `enable it: notre plugins enable ${each.id}`,
            },
          ]
        if (each.range === undefined) return []
        const found = target === undefined ? undefined : versionOf(collected, target)
        if (found !== undefined && satisfiesRange({ version: found, range: each.range })) return []
        return [
          {
            kind: 'plugin',
            id: each.id,
            wanted: each.range,
            found: found ?? 'unknown',
            fix:
              target?.kind === 'builtin'
                ? `this notrecode ships ${each.id} ${found ?? 'unknown'}; update notrecode or ask the author of ${known.id} to widen the range`
                : `update it: notre plugins update ${each.id} (or install a version matching ${each.range})`,
          },
        ]
      }),
      ...runtime,
      ...operations.map((id): Requirement => {
        const provider = collected.known.find(each => (each.manifest.capabilities?.operations ?? []).some(pattern => matchesOperation(pattern, id)))
        return {
          kind: 'operation',
          id,
          fix:
            provider === undefined
              ? `install a plugin that serves ${id} (notre plugins list shows what each one exposes)`
              : `enable ${provider.id}: notre plugins enable ${provider.id}`,
        }
      }),
    ]
  }

  /**
   * What the machine must provide for `manifest`: binaries on `PATH`, environment variables set, physical memory. No
   * span of its own: one pass per plugin is bookkeeping the listing operation's span already covers, and a span here
   * runs outside that operation (boot plumbing calls `plugins.list`), so each became a root trace of its own and buried
   * the work in `traces.list`.
   */
  const resourcesMissing = (manifest: Manifest) =>
    Effect.gen(function* () {
      const resources = manifest.requires?.resources
      if (resources === undefined) return []
      const path = yield* Path.Path
      const files = yield* FileSystem.FileSystem
      const host = yield* Host
      const pathValue = yield* Effect.orElseSucceed(Config.option(Config.String('PATH')), () => Option.none<string>())
      const directories = Option.getOrElse(pathValue, () => '')
        .split(host.platform === 'win32' ? ';' : ':')
        .filter(directory => directory !== '')
      const onPath = (name: string) =>
        path.isAbsolute(name)
          ? Effect.orElseSucceed(files.exists(name), () => false)
          : Effect.forEach(directories, directory => Effect.orElseSucceed(files.exists(path.join(directory, name)), () => false), { concurrency: 1 }).pipe(
              Effect.map(results => results.some(Boolean)),
            )
      const binaries = yield* Effect.forEach(resources.binaries ?? [], name => Effect.map(onPath(name), present => ({ name, present })), { concurrency: 2 })
      const variables = yield* Effect.forEach(
        resources.env ?? [],
        name =>
          Effect.map(
            Effect.orElseSucceed(Config.option(Config.String(name)), () => Option.none<string>()),
            value => ({ name, set: Option.exists(value, each => each !== '') }),
          ),
        { concurrency: 2 },
      )
      const totalBytes = yield* host.totalMemory

      const availableMb = totalBytes === 0 ? undefined : Math.floor(totalBytes / 1_048_576)
      const memory: ReadonlyArray<Requirement> =
        resources.memoryMb === undefined || availableMb === undefined || availableMb >= resources.memoryMb
          ? []
          : [
              {
                kind: 'resource',
                id: 'memory',
                wanted: `${resources.memoryMb} MB`,
                found: `${availableMb} MB`,
                fix: `run it on a machine with at least ${resources.memoryMb} MB, or ask its author to lower requires.resources.memoryMb`,
              },
            ]
      return [
        ...binaries
          .filter(binary => !binary.present)
          .map((binary): Requirement => ({
            kind: 'resource',
            id: `binary:${binary.name}`,
            wanted: 'on PATH',
            found: 'missing',
            fix: `install ${binary.name} and put it on the PATH notrecode starts with`,
          })),
        ...variables
          .filter(variable => !variable.set)
          .map((variable): Requirement => ({
            kind: 'resource',
            id: `env:${variable.name}`,
            wanted: 'set',
            found: 'not set',
            fix: `set ${variable.name} in the environment notrecode starts from (or in the shell that runs notre serve)`,
          })),
        ...memory,
      ]
    })

  /** Every requirement of `known` that is not met: declared dependencies, the plugin API, then machine resources. */
  const unmet = (
    collected: Collected,
    known: Known,
    enabledIds: ReadonlySet<string>,
  ): Effect.Effect<ReadonlyArray<Requirement>, never, FileSystem.FileSystem | Path.Path> =>
    Effect.flatMap(resourcesMissing(known.manifest), resources => Effect.succeed([...missingOf(collected, known, enabledIds), ...resources]))

  /** The unmet dependents that would be left behind if `wantedId` moved from `previousVersion` to `newVersion`. */
  const brokenDependents = (collected: Collected, wantedId: string, previousVersion: string, newVersion: string): ReadonlyArray<Requirement> =>
    collected.known.flatMap(dependent => {
      if (!dependent.configured || dependent.id === wantedId) return []
      return requiredPlugins(dependent.manifest).flatMap((range): ReadonlyArray<Requirement> => {
        const wanted = range.range
        if (range.id !== wantedId || wanted === undefined || satisfiesRange({ version: newVersion, range: wanted })) return []
        return [{ kind: 'plugin', id: dependent.id, wanted, found: newVersion, fix: `update ${dependent.id} first, or keep ${wantedId} at ${previousVersion}` }]
      })
    })

  /** The one refusal every call site builds from unmet requirements. */
  const requirementsRefusal = (id: string, missing: ReadonlyArray<Requirement>, detail?: string) =>
    new PluginRequirementsMissing({
      id,
      missing,
      message: `${id} needs ${missing.map(each => (each.wanted === undefined ? each.id : `${each.id} ${each.wanted}`)).join(', ')}${detail ?? ''}`,
      hint: missing.map(each => each.fix).join('; '),
    })

  /**
   * What a requirement may count on: the plugins configured on, and the people built-ins that are off only because the
   * home is solo (multiplayer M34). The boot loads those with whatever requires them (`withRequirements`), so turning on
   * drop or spaces in a solo home is not refused for members or drafts; one switched off by hand still counts as missing.
   */
  const enabledSet = (collected: Collected) =>
    new Set(
      collected.known
        .filter(
          each =>
            each.configured ||
            (each.builtin?.people === true &&
              collected.config.plugins.builtin[each.id]?.enabled === undefined &&
              isBuiltinEnabled(each.builtin, { ...collected.config, sharing: true })),
        )
        .map(each => each.id),
    )

  const stepsOf = (known: Known): ReadonlyArray<OnboardingStep> => known.manifest.onboarding ?? []

  const onboardingFile = path.join(control.home, 'onboarding.json')
  /**
   * `skipped`: steps the person left; `decided`: steps whose question the person answered (the recommended plugins);
   * `place`: where they left setup unfinished (`onboarding.place`).
   */
  const OnboardingState = Schema.Struct({
    skipped: Schema.Array(Schema.String),
    decided: Schema.optionalKey(Schema.Array(Schema.String)),
    place: Schema.optionalKey(Schema.NullOr(SetupPlace)),
    /** The package manager whose command the person last ran from a setup step, so every card opens on it. */
    packageManager: Schema.optionalKey(SetupManager),
  })
  interface OnboardingStateValue {
    readonly skipped: ReadonlySet<string>
    readonly decided: ReadonlySet<string>
    readonly place: typeof SetupPlace.Type | null
    readonly packageManager: SetupManager | null
  }
  const onboardingState = Effect.map(Store.readJsonObject(onboardingFile), (read): OnboardingStateValue =>
    Option.match(Option.flatMap(read, Schema.decodeUnknownOption(OnboardingState)), {
      onNone: () => ({ skipped: new Set<string>(), decided: new Set<string>(), place: null, packageManager: null }),
      onSome: state => ({
        skipped: new Set(state.skipped),
        decided: new Set(state.decided ?? []),
        place: state.place ?? null,
        packageManager: state.packageManager ?? null,
      }),
    }),
  )
  /** The onboarding state of the call in progress, so its checks (the recommended plugins) do not read the file again. */
  const OnboardingNow = Context.Reference<OnboardingStateValue | undefined>('plugin-manager/OnboardingNow', { defaultValue: () => undefined })
  const onboardingShared = Effect.flatMap(OnboardingNow, shared => (shared === undefined ? onboardingState : Effect.succeed(shared)))
  const writeOnboardingState = (state: OnboardingStateValue) =>
    Store.writeJson(onboardingFile, {
      skipped: [...state.skipped].toSorted(),
      decided: [...state.decided].toSorted(),
      place: state.place,
      ...(state.packageManager === null ? {} : { packageManager: state.packageManager }),
    })

  /** One plugin's steps, with the collect and the onboarding state its caller read once for the whole call. */
  const evaluate = (collected: Collected, plugin: string, steps: ReadonlyArray<OnboardingStep>, state: OnboardingStateValue, facts: RunContext) =>
    Effect.forEach(steps, step => Onboarding.evaluateStep(plugin, step, collected.registered, state.skipped), { concurrency: 'unbounded' }).pipe(
      Effect.provideService(CollectedNow, collected),
      Effect.provideService(OnboardingNow, state),
      Effect.provideService(RunFacts, facts),
    )

  /**
   * What every card's Run reads on this machine: the package managers that can install a tool here, which one wrote each
   * executable a step installs, the manager the person chose last, and whether a terminal is loaded at all. Read once per
   * report, and only when a step names a package; a host without the toolchain plugin keeps today's line, npm.
   */
  const runFactsFor = (
    steps: ReadonlyArray<OnboardingStep>,
    state: OnboardingStateValue,
    registered: ReadonlySet<string>,
  ): Effect.Effect<RunContext, never, Kernel> =>
    Effect.gen(function* () {
      const terminal = registered.has(terminalOpenId)
      const plain = {
        managers: [{ id: 'npm' as const, binDir: null, onPath: true }],
        installedBy: new Map<string, SetupManager | null>(),
        chosen: state.packageManager,
        terminal,
      }
      if (!steps.some(step => step.package !== undefined) || !registered.has(packageManagersQuery)) return plain
      const bins = [...new Set(steps.flatMap(step => (step.package?.bin === undefined ? [] : [step.package.bin])))]
      const kernel = yield* Kernel
      const answer = yield* Effect.result(kernel.invokeEncoded(packageManagersQuery, { bins }))
      const read = answer._tag === 'Failure' ? Option.none() : Schema.decodeUnknownOption(PackageManagersAnswer)(answer.success)
      if (Option.isNone(read)) return plain

      return {
        managers: read.value.managers.filter(manager => manager.version !== null),
        installedBy: new Map(Object.entries(read.value.installedBy)),
        chosen: state.packageManager,
        terminal,
      }
    })

  /** What `terminal.open` answers, as far as this page needs it: the terminal's name. */
  const TerminalStarted = Schema.Struct({ name: Schema.String })

  /** The one event of `terminal.follow` a run waits for. */
  const TerminalEnded = Schema.TaggedStruct('Ended', { exitCode: Schema.NullOr(Schema.Int) })

  /** What `toolchain.packageManagers` answers, decoded here: the two plugins speak over the kernel, not by import. */
  const PackageManagersAnswer = Schema.Struct({
    managers: Schema.Array(
      Schema.Struct({ id: SetupManager, version: Schema.NullOr(Schema.String), binDir: Schema.NullOr(Schema.String), onPath: Schema.Boolean }),
    ),
    installedBy: Schema.Record(Schema.String, Schema.NullOr(SetupManager)),
    skipped: Schema.Boolean,
  })

  const configSchemaOf = (known: Known) =>
    Effect.gen(function* () {
      if (known.builtin !== undefined) return Option.fromNullishOr(known.builtin.configSchema)
      const exportName = known.manifest.config
      if (known.lock === undefined || exportName === undefined) return Option.none<Schema.Top>()
      // The entry imports the public API through the shims beside it, and those resolve through this process's module
      // registry: registering it here is what the host does before it loads the file, and a disabled plugin was never
      // loaded. Without it a Schema read of an installed plugin this process did not load fails as an unprovided module.
      // Best effort, like the host's own preparation: a host that registered nothing still reads the entry when the
      // packages resolve beside it, and the import error names what it could not find.
      const directory = contentRoot(known.id, known.lock)
      yield* control
        .prepareSource(directory)
        .pipe(
          Effect.catchTag('PluginApiShimFailed', error =>
            Effect.logDebug(`the plugin API shims for ${known.id} were not written, so its entry must resolve the packages beside it: ${error.reason}`),
          ),
        )
      const url = yield* path.toFileUrl(path.join(directory, known.lock.entry))
      const module = yield* Effect.tryPromise({
        try: () => import(url.href),
        catch: error => Store.failed(`the entry of ${known.id} could not be imported: ${String(error)}`, `Reinstall it: notre plugins update ${known.id}.`),
      })

      // The export is external data: `Schema.isSchema` is the boundary that decides it is a schema.
      const value: Schema.Json = module[exportName]
      return Schema.isSchema(value) ? Option.some(value) : Option.none<Schema.Top>()
    })

  const effectiveConfig = (collected: Collected, known: Known): Schema.Json | null =>
    (known.kind === 'builtin' ? collected.config.plugins.builtin[known.id]?.config : collected.config.plugins.installed[known.id]?.config) ?? null

  /**
   * Why a plugin does not serve, in the words `plugins list` shows. A quarantined install says nothing here: its note and
   * the two commands answer it, and the history and revert a plugin file's failure would help nobody (`plugin-source.ts`).
   */
  const notServingNote = (input: { readonly collected: Collected; readonly known: Known; readonly status: PluginStatus }): ReadonlyArray<string> => {
    const { collected, known, status } = input
    if (collected.active.quarantined[known.id] !== undefined) return []
    if (status === 'pending') return ['this process does not load plugin files (plugins.load is off); it loads in `notre serve` and plugin commands']
    if (status !== 'failed') return []

    return [
      known.members.length === 0
        ? `${known.id} is enabled but serves nothing`
        : `${known.members.join(', ')} ${known.members.length === 1 ? 'is' : 'are'} enabled but not serving`,
      ...collected.generation.diagnostics.filter(line => known.members.some(member => line.includes(member))),
      known.kind === 'builtin'
        ? `run \`notre plugins info ${known.id}\` for its setup steps, or \`notre plugins disable ${known.id}\` to stop it loading`
        : `run \`notre plugins history\` to see why its file did not load, then \`notre plugins revert\` to serve the version that did`,
    ]
  }

  /**
   * `required`: only the steps the summary counts. An optional step never changes `onboarding`, and its check can be slow
   * (ai-accounts' `accounts.detect` runs each official CLI's status: 530–790 ms on every `notre plugins list`).
   */
  const summarize = (
    collected: Collected,
    known: Known,
    byPlugin: ReadonlyMap<string, ReadonlyArray<string>>,
    state: OnboardingStateValue,
    checked: 'all' | 'required',
  ) =>
    Effect.gen(function* () {
      const status = statusOf(collected, known)
      const served = known.members.flatMap(member => byPlugin.get(member) ?? [])
      const exposes = served.length > 0 ? served : (known.manifest.capabilities?.operations ?? [])
      const calls = Grants.callsOf({
        tier: Grants.tierOf({ kind: known.kind, granted: known.lock?.grant }),
        declared: known.manifest.capabilities?.access?.operations ?? [],
        granted: known.lock?.grant ?? [],
      })
      const versions = collected.generation.plugins.filter(plugin => known.members.includes(plugin.id)).map(plugin => plugin.version)
      const placement = known.lock?.placement ?? known.manifest.placement ?? 'local'
      // An install that arrived before the source rule and carries only its build output: nothing of it loads, and the
      // line names the way back instead of the history and revert a plugin file's failure would (`plugin-source.ts`).
      const quarantined = collected.active.quarantined[known.id]
      const loadingDiagnostics = notServingNote({ collected, known, status })
      // Only `local` has a loader today (plans/14 K6): a non-local declaration is shown, never refused.
      const revertedNote = collected.active.reverted[known.id]
      // The edited copy of a built-in's source that did not load, when the installation selected one: the built-in serves,
      // and the person reads why their change is not the one on their screen (`builtin-overrides.ts`).
      const editNote = collected.active.edits[known.id]
      const placed =
        placement === 'local' || status !== 'enabled'
          ? loadingDiagnostics
          : [...loadingDiagnostics, `declares placement ${placement}; this notrecode runs it local (no ${placement} loader yet: plans/14 K6)`]
      const fallback = known.kind === 'builtin' || status !== 'enabled' ? null : collected.active.importsFallback
      const diagnostics = [
        ...(quarantined === undefined ? [] : [`${quarantined.note} ${quarantined.hint}`]),
        ...(revertedNote === undefined ? [] : [revertedNote]),
        ...(editNote === undefined ? [] : [editNote]),
        ...placed,
        ...(fallback === null ? [] : [`${fallback.reason}. ${fallback.hint}`]),
      ]
      const wanted = checked === 'all' ? stepsOf(known) : stepsOf(known).filter(step => step.optional !== true)
      const steps =
        status === 'enabled' && !(yield* CheckingOnboarding)
          ? yield* evaluate(collected, known.id, wanted, state, yield* runFactsFor(wanted, state, collected.registered))
          : []
      const missing = known.configured ? yield* unmet(collected, known, enabledSet(collected)) : []

      const groupAliases = (known.manifest.cliGroups ?? []).flatMap(group =>
        known.kind === 'installed' && group.alias !== undefined ? [[group.path.join(' '), group.alias] as const] : [],
      )
      const summary: PluginSummary = {
        id: known.id,
        name: known.manifest.name ?? known.id,
        description: known.description,
        kind: known.kind,
        status,
        version: known.lock?.version ?? known.manifest.version ?? versions[0] ?? null,
        source: known.source,
        exposes,
        ...(groupAliases.length === 0 ? {} : { cliGroupAliases: Object.fromEntries(groupAliases) }),
        calls,
        permissions: known.manifest.capabilities?.permissions ?? [],
        missing,
        placement,
        configurable:
          known.builtin === undefined
            ? known.manifest.config !== undefined
            : known.builtin.configSchema !== undefined && !isEmptyStruct(known.builtin.configSchema),
        area: known.manifest.area ?? null,
        tags: known.manifest.tags ?? [],
        icon: known.manifest.icon ?? null,
        screenshots: known.manifest.screenshots?.length ?? 0,
        core: known.manifest.core === true,
        hosts: known.manifest.hosts ?? [],
        onboarding: steps.filter(step => step.status === 'todo' && !step.optional).length,
        diagnostics,
      }
      return { summary, steps }
    })

  const list = (input: { readonly query?: string | undefined; readonly onboarding?: boolean | undefined }) =>
    Effect.gen(function* () {
      const collected = yield* collectShared
      const byPlugin = yield* exposedBy(collected.kernel)
      const state = yield* onboardingShared
      const query = input.query?.trim().toLowerCase() ?? ''
      const known =
        query === ''
          ? collected.known
          : collected.known.filter(each => `${each.id} ${each.manifest.name ?? ''} ${each.description}`.toLowerCase().includes(query))
      // Each plugin's onboarding checks are kernel reads: four plugins at a time, the answer in `known` order.
      // `onboarding: false` reads as a check does: the steps are left out, so no plugin's check runs.
      return yield* Effect.forEach(known, each => Effect.map(summarize(collected, each, byPlugin, state, 'required'), result => result.summary), {
        concurrency: 4,
      }).pipe(Effect.provideService(CheckingOnboarding, input.onboarding === false || (yield* CheckingOnboarding)))
    })

  /** The UI every loaded plugin adds, as `ui.contributions` lists it; none when no plugin serves that operation. */
  const uiOf = (kernel: KernelShape) =>
    Effect.map(Effect.option(kernel.invoke(uiContributions, {})), contributions =>
      Option.getOrElse(contributions, (): ReadonlyArray<never> => []).map(Anatomy.uiReachOf),
    )

  /** The served operations of `known`, and who depends on it among the plugins turned on. */
  const reachOf = (collected: Collected, known: Known, byPlugin: ReadonlyMap<string, ReadonlyArray<string>>) => {
    const served = known.members.flatMap(member => byPlugin.get(member) ?? [])
    const operations = served.length > 0 ? served : (known.manifest.capabilities?.operations ?? [])
    const nodes = collected.known.map(each => ({
      id: each.id,
      configured: each.configured,
      requires: requiredPlugins(each.manifest).map(required => required.id),
      calls: [
        ...(each.manifest.capabilities?.access?.operations ?? []),
        ...(each.lock?.grant ?? []).flatMap(token => (token.startsWith('operation:') ? [token.slice(10)] : [])),
        ...(each.manifest.requires?.operations ?? []),
      ],
    }))
    return { operations, dependents: Anatomy.dependentsOf({ id: known.id, served: operations, nodes }) }
  }

  /**
   * The folder a person edits for `known` (plans/work/plugin-source.md, step 2): the content folder of the version that
   * runs, the folder of this repository a built-in comes from, the folder a release fetched a built-in's files into
   * (`release-source.ts`), or an explicit unknown with the reason. Never an empty string: an agent asked to change the
   * plugin cannot tell an empty answer from a broken one. `fetch` is the caller's: a read that a page or a list makes
   * downloads nothing and writes no folder.
   */
  const editableSourceOf = (known: Known, root: Option.Option<string>, fetch: boolean) =>
    Effect.gen(function* () {
      if (known.kind === 'installed') {
        if (known.lock === undefined)
          return {
            kind: 'unknown',
            directory: null,
            entry: null,
            note: `${known.id} is not in plugins.lock.json, so this installation does not know which folder its code came from: run \`notre plugins sync\` first.`,
          } satisfies PluginEditableSource
        return { kind: 'installed', directory: contentRoot(known.id, known.lock), entry: known.lock.entry, note: null } satisfies PluginEditableSource
      }
      if (known.kind === 'hot')
        return {
          kind: 'unknown',
          directory: null,
          entry: null,
          note: `${known.id} is a plugin file (a *.plugin.ts in a plugin folder): edit that file itself; this read does not know which folder holds it.`,
        } satisfies PluginEditableSource
      const folder = Option.map(root, each => path.join(each, 'plugins', known.id))
      if (Option.isSome(folder) && (yield* fs.exists(folder.value))) {
        const entry = 'src/plugin.ts'

        return {
          kind: 'builtin',
          directory: folder.value,
          entry: (yield* fs.exists(path.join(folder.value, entry))) ? entry : null,
          note: null,
        } satisfies PluginEditableSource
      }
      // A release carries no checkout, and carries the index of the commit it was built from: its built-ins' files are
      // fetched and checked from there, the same lookup `plugins.edit.start` drafts from (`release-source.ts`). Only a
      // caller that asked to fetch pays for it; anyone else reads the folder if it is there.
      const released = yield* releaseSourceOf({ home: control.home, id: known.id, url: options.builtinSource?.url, fetch })
      if (Option.isSome(released)) return released.value

      return {
        kind: 'unknown',
        directory: null,
        entry: null,
        note: Option.isNone(root)
          ? 'this build sits outside a NOTREcode checkout, so it carries no source of its own: the plugin author guide and the released package are what to read.'
          : `${known.id} has no folder under plugins/ in this checkout: the plugin author guide and the released package are what to read.`,
      } satisfies PluginEditableSource
    })

  const anatomy = (input: { readonly id: string; readonly fetchSource?: boolean | undefined }) =>
    Effect.gen(function* () {
      const collected = yield* collectShared
      const known = yield* find(collected, input.id)
      const registry = yield* registryOf(collected.kernel)
      const { summary } = yield* summarize(collected, known, registry.byPlugin, yield* onboardingShared, 'required')
      const reach = reachOf(collected, known, registry.byPlugin)
      const ui = (yield* uiOf(collected.kernel)).filter(each => known.members.includes(each.plugin) || each.plugin === known.id)
      const schema = yield* configSchemaOf(known)

      const properties = Option.getOrNull(Option.map(schema, jsonSchemaOf))
      const settings =
        isJsonObject(properties) && isJsonObject(properties['properties']) ? Object.keys(properties['properties']).map(key => `${known.id}.${key}`) : []
      // The checkout this build runs from, read once for both answers: a source folder and the guide inside it.
      const checkout = yield* Effect.option(Marketplace.checkoutRoot(new URL(import.meta.url)))
      const result: PluginAnatomy = {
        id: known.id,
        name: summary.name,
        area: summary.area,
        status: summary.status,
        operations: reach.operations,
        contributions: known.members.flatMap(member => registry.stepsByPlugin.get(member) ?? []),
        ui,
        cli: (known.manifest.cli ?? []).map(command => ({ command: `notre ${command.path.join(' ')}`, summary: command.summary })),
        tui: (known.manifest.tui ?? []).flatMap(row => ('screen' in row ? [{ screen: row.screen, title: row.title }] : [])),
        settings,
        requires: requiredPlugins(known.manifest).map(required => {
          const found = collected.known.find(each => each.id === required.id)
          const version =
            found === undefined
              ? undefined
              : (found.lock?.version ?? found.manifest.version ?? collected.generation.plugins.find(plugin => plugin.id === required.id)?.version)
          return { id: required.id, range: required.range ?? null, found: version ?? null, on: found?.configured ?? false }
        }),
        calls: summary.calls,
        dependents: reach.dependents,
        source: yield* editableSourceOf(known, checkout, input.fetchSource === true),
        // Absolute in a checkout, so an agent opens the file it edits without a lookup; the repository path otherwise.
        guide: Option.match(checkout, {
          onNone: () => 'docs/guide/plugin-author.md',
          onSome: root => path.join(root, 'docs', 'guide', 'plugin-author.md'),
        }),
      }

      return result
    })

  const impact = (input: { readonly id: string }) =>
    Effect.gen(function* () {
      const collected = yield* collectShared
      const known = yield* find(collected, input.id)
      const registry = yield* registryOf(collected.kernel)
      const reach = reachOf(collected, known, registry.byPlugin)
      const leaving = new Set([
        known.id,
        ...known.members,
        ...reach.dependents.turnsOff.flatMap(id => [id, ...(collected.known.find(each => each.id === id)?.members ?? [])]),
      ])
      const result: PluginImpact = {
        id: known.id,
        core: known.manifest.core === true,
        turnsOff: reach.dependents.turnsOff,
        degrades: reach.dependents.degrades,
        ui: (yield* uiOf(collected.kernel)).filter(each => leaving.has(each.plugin)),
      }

      return result
    })

  /** The largest screenshot `plugins.asset` reads: a 2000×1250 PNG is well under it. */
  const assetBytes = 2 * 1024 * 1024
  const mediaTypes = { png: 'image/png', webp: 'image/webp', jpg: 'image/jpeg', jpeg: 'image/jpeg' } as const

  /**
   * One declared screenshot of an installed plugin: the file must be listed in its manifest exactly as asked, and its
   * real path, links followed, must stay inside the plugin's content directory. A built-in's screenshots are the ones
   * its catalog line names, read from the checkout (`marketplace.ts`).
   */
  const assetPath = (known: Known, file: string) =>
    Effect.gen(function* () {
      if (known.kind === 'builtin') return yield* Marketplace.builtinScreenshot({ id: known.id, file })
      const declared = (known.manifest.screenshots ?? []).some(each => each.file === file)
      if (!declared)
        return yield* Store.failed(
          `${file} is not a screenshot ${known.id} declares`,
          `Ask for one of the files \`notre plugins info ${known.id} --json\` lists under its manifest's screenshots.`,
        )
      if (known.lock === undefined)
        return yield* Store.failed(
          `${known.id} is a plugin file: only an installed plugin's screenshots are served`,
          `Its Overview draws its generated anatomy instead: notre plugins anatomy ${known.id}.`,
        )
      const root = yield* fs.realPath(contentRoot(known.id, known.lock))
      const real = yield* fs.realPath(path.join(root, file))
      if (!real.startsWith(`${root}${path.sep}`))
        return yield* Store.failed(
          `${file} of ${known.id} leads outside its package`,
          `Reinstall the plugin from its source (notre plugins update ${known.id}); a screenshot must be a file inside the package.`,
        )

      return real
    })

  const asset = (input: { readonly id: string; readonly file: string }) =>
    Effect.gen(function* () {
      const collected = yield* collectShared
      const known = yield* find(collected, input.id)
      const real = yield* assetPath(known, input.file)
      const extension = real.slice(real.lastIndexOf('.') + 1).toLowerCase()
      const mediaType = extension === 'png' || extension === 'webp' || extension === 'jpg' || extension === 'jpeg' ? mediaTypes[extension] : undefined
      if (mediaType === undefined) return yield* Store.failed(`${input.file} of ${known.id} is not a PNG, WebP or JPEG image`, 'Declare an image file.')
      const info = yield* fs.stat(real)
      if (Number(info.size) > assetBytes)
        return yield* Store.failed(`${input.file} of ${known.id} is over 2 MB`, 'Ask its author for a smaller screenshot (2000×1250 PNG fits).')
      const bytes = yield* fs.readFile(real)

      const result: PluginAsset = { id: known.id, file: input.file, mediaType, base64: Base64.encode(bytes), size: bytes.length }
      return result
    })

  const readScopeFile = (file: string | null) => (file === null ? Effect.succeedNone : Store.readJsonObject(file))

  const info = (input: { readonly id: string }) =>
    Effect.gen(function* () {
      const collected = yield* collectShared
      const known = yield* find(collected, input.id)
      const byPlugin = yield* exposedBy(collected.kernel)
      const { summary, steps } = yield* summarize(collected, known, byPlugin, yield* onboardingShared, 'all')
      const schema = yield* configSchemaOf(known)
      const section = known.kind === 'builtin' ? 'builtin' : 'installed'
      const scopeSettings = (file: Option.Option<JsonObject>) => {
        const settings: JsonObject = Option.match(file, { onNone: () => ({}), onSome: value => Store.pluginSettings(value, section, known.id) })
        const enabled = settings['enabled']
        return { enabled: typeof enabled === 'boolean' ? enabled : null, config: settings['config'] ?? null }
      }
      const trusted = yield* control.projectTrusted
      // The build's catalog line: a build without the marketplace data still answers, with no pitch and no use cases.
      const line = (yield* Marketplace.data.pipe(Effect.orElseSucceed(() => new Map<string, never>()))).get(known.id)
      const detail: PluginDetail = {
        ...summary,
        config: effectiveConfig(collected, known),
        configSchema: Option.getOrNull(Option.map(schema, jsonSchemaOf)),
        settings: {
          installation: scopeSettings(yield* Store.readJsonObject(control.files.installation)),
          project: control.files.project === null || !trusted ? null : scopeSettings(yield* readScopeFile(control.files.project)),
        },
        requires: [
          ...requiredPlugins(known.manifest).map(each => (each.range === undefined ? each.id : `${each.id}@${each.range}`)),
          ...(known.manifest.requires?.operations ?? []),
        ],
        lock: known.lock ?? null,
        steps,
        gallery: known.manifest.screenshots ?? [],
        pitch: line?.pitch ?? null,
        useCases: line?.useCases ?? [],
      }

      return detail
    })

  const scopeFile = (scope: ConfigScope | undefined) =>
    Effect.gen(function* () {
      if (scope !== 'project') return control.files.installation
      if (control.files.project === null)
        return yield* Store.failed('this runtime has no project', 'Run the command from the project folder, or use the installation scope.')
      if (!(yield* control.projectTrusted))
        return yield* Store.failed(
          'this project is not trusted, so its .notrecode/config.json is not read',
          'Trust it first: notre trust (or the trust.grant operation).',
        )

      return control.files.project
    })

  /**
   * Where a switch is written, as the edit that writes it: a config file, or the active user profile's own file, whose
   * settings sit under `config`. A built-in profile, or none, is refused with how to make one.
   */
  const switchEdit = (scope: SwitchScope | undefined) =>
    Effect.gen(function* () {
      if (scope !== 'profile') {
        const file = yield* scopeFile(scope)
        return (edit: (file: string) => Edit) => edit(file)
      }
      const active = (yield* control.read).profile
      if (active?.source === 'builtin')
        return yield* Store.failed(
          `${active.name} is a built-in profile and cannot be edited`,
          `Create your own from it and use it (\`notre profiles create <name> --extends ${active.name}\`, then \`notre profiles use <name>\`), then retry.`,
        )
      if (active === undefined || active.source === 'missing' || active.file === null)
        return yield* Store.failed(
          'no profile is active, so there is no profile to save the switch to',
          'Create one and use it (`notre profiles create <name>`, then `notre profiles use <name>`), or save it for this machine (drop --scope).',
        )

      const file = active.file
      return (edit: (file: string) => Edit): Edit => {
        const inner = edit(file)
        return {
          file,
          change: `config.${inner.change}`,
          update: document => {
            const config = document['config']
            return { ...document, config: inner.update(isJsonObject(config) ? config : {}) }
          },
        }
      }
    })

  /**
   * A home-only field (`BuiltinPlugin.homeSettings`) belongs to the installation or a person's own profile: an edit this
   * manager writes to the project file never adds or changes one. A field already there and left as it was (or
   * removed) is allowed, as `config.*` writes do.
   */
  const admitHomeSettings = (file: string, before: JsonObject, after: JsonObject) =>
    Effect.gen(function* () {
      if (control.files.project === null || file !== control.files.project) return
      const change = HomeSettingsRules.change({ before, after, homeSettings: HomeSettingsRules.of(control.catalog) })
      if (change === undefined) return
      const id = change.key.slice(0, Math.max(change.key.lastIndexOf('.'), 0))
      return yield* new PluginConfigInvalid({
        id,
        issues: [{ path: change.path.split('.').at(-1) ?? change.key, message: `belongs to the installation or a person's own profile` }],
        message: `${change.key} cannot be set in the project: it belongs to the installation or a person's own profile`,
        hint: `Set it for the installation (drop --scope), or create and use your own profile (\`notre profiles create <name>\`, then \`notre profiles use <name>\`); a project document, a committed profile or a thread never carries it.`,
      })
    })

  /** These edits write the files themselves, so the settings only a person changes are compared here as the config store does. */
  const personRefusal = (file: string, before: JsonObject, after: JsonObject) => {
    const profile = file !== control.files.installation && file !== control.files.project

    return PersonSettings.refusalOfChanges({ catalog: control.catalog, profile, before, after })
  }

  /** The setting another plugin relies on that this edit changes: a person is asked about it first. */
  const reliedChange = (file: string, before: JsonObject, after: JsonObject) =>
    Effect.map(control.running, running => {
      const profile = file !== control.files.installation && file !== control.files.project
      return PersonSettings.changedRelied({ catalog: control.catalog, running, profile, before, after })
    })

  /** Refuses the edit, or answers the marked settings the owner's agent in full access was let change, for the notice. */
  const admitPerson = Effect.fn('plugin edit admit')(function* (file: string, before: JsonObject, after: JsonObject) {
    const { refused, passed } = yield* personRefusal(file, before, after)
    const stopped = refused ?? (yield* PersonSettings.questionBeforeStore(yield* reliedChange(file, before, after)))
    if (stopped !== undefined) return yield* Store.failed(stopped.message, stopped.hint)

    return passed
  })

  /**
   * Writes config edits, applies them as one generation, and puts every file back when the generation is rejected:
   * the files never describe plugins that are not serving. The files are read and written under the config store's lock,
   * which `config.set` takes too, or a change saved in between is lost; the generation is applied after it.
   */
  const transact = (options: {
    readonly edits: ReadonlyArray<Edit>
    readonly extra?: ReadonlyArray<{ readonly file: string; readonly previous: Option.Option<string> }>
  }) =>
    Effect.gen(function* () {
      const { previous, write } = yield* configStore.exclusive(
        Effect.gen(function* () {
          const previous = yield* Effect.forEach([...new Set(options.edits.map(edit => edit.file))], file =>
            Effect.map(Store.snapshot(file), text => ({ file, previous: text })),
          )
          const write = yield* Effect.exit(
            Effect.forEach(options.edits, edit =>
              Effect.gen(function* () {
                const current = Option.getOrElse(yield* Store.readJsonObject(edit.file), (): JsonObject => ({}))
                const next = edit.update(current)
                yield* admitHomeSettings(edit.file, current, next)
                const passed = yield* admitPerson(edit.file, current, next)
                if (edit.removeWhenEmpty === true && Object.keys(next).length === 0) yield* Store.restore(edit.file, Option.none())
                else yield* Store.writeJson(edit.file, next)

                return passed
              }),
            ),
          )

          return { previous, write }
        }).pipe(Effect.uninterruptible),
      )
      const rollback = configStore.exclusive(
        Effect.forEach([...previous, ...(options.extra ?? [])], each => Store.restore(each.file, each.previous), { discard: true }),
      )
      const applied = Effect.andThen(write, control.apply.pipe(Effect.mapError(error => Store.failed(error.message, error.hint))))
      const info = yield* withRollback(applied, rollback)
      yield* Ref.set(exposures, Option.none())
      // Once the generation serves the edit, the owner hears of each setting of theirs their agent changed in full access.
      if (write._tag === 'Success') yield* PersonSettings.tellChanged(write.value.flat())

      const files: Array<FileChange> = options.edits.map(edit => Store.describeChange(edit.file, edit.change))
      return { info, files }
    })

  const settingEdit = (options: {
    readonly file: string
    readonly known: Known
    readonly key: 'enabled' | 'config'
    readonly value: Schema.Json | undefined
    /** The value as the change line names it; default the value itself. */
    readonly shown?: Schema.Json | undefined
  }): Edit => ({
    file: options.file,
    change: `plugins.${options.known.kind === 'builtin' ? 'builtin' : 'installed'}.${options.known.id}.${options.key} ${options.value === undefined ? 'removed' : `= ${JSON.stringify(options.shown ?? options.value)}`}`,
    update: config =>
      Store.withPluginSetting({
        config,
        section: options.known.kind === 'builtin' ? 'builtin' : 'installed',
        id: options.known.id,
        key: options.key,
        value: options.value,
      }),
  })

  /**
   * A switch the person sets in the installation file on a built-in a join turned on is theirs from now on (M61): the
   * join's record lets it go in the same generation, so the way back leaves it.
   */
  const releasingJoined = (edits: ReadonlyArray<Edit>, ids: ReadonlyArray<string>) =>
    Effect.gen(function* () {
      if (!edits.some(edit => edit.file === control.files.installation)) return edits
      const joined = yield* joinedIds

      if (!ids.some(id => joined.includes(id))) return edits
      return [...edits, ...joinedEdits(joined.filter(id => !ids.includes(id)))]
    })

  const toggleable = (known: Known) =>
    known.kind === 'hot'
      ? Effect.fail(
          Store.failed(
            `${known.id} is a plugin file, not a built-in or installed plugin`,
            'Move its *.plugin.ts file out of the plugin folder to unload it, or plugins.revert to an earlier version.',
          ),
        )
      : Effect.void

  /**
   * The plugins `known` requires that are off and that enabling `known` turns on, transitively: an installed or built-in
   * plugin this installation has. A requirement the person switched off by hand stays off and is reported as missing by
   * `unmet`, with the command that fixes it; so does a requirement this installation does not have.
   */
  const requirementsToTurnOn = (collected: Collected, known: Known): ReadonlyArray<Known> => {
    const found: Array<Known> = []
    const seen = new Set([known.id])
    const pending = [known]
    while (pending.length > 0) {
      const current = pending.pop()
      if (current === undefined) break
      for (const required of requiredPlugins(current.manifest)) {
        if (seen.has(required.id)) continue
        seen.add(required.id)
        const target = collected.known.find(other => other.id === required.id)
        if (target === undefined || target.configured || target.kind === 'hot') continue
        const offByHand =
          target.kind === 'builtin'
            ? collected.config.plugins.builtin[target.id]?.enabled === false
            : collected.config.plugins.installed?.[target.id]?.enabled === false
        if (offByHand) continue
        found.push(target)
        pending.push(target)
      }
    }
    return found
  }

  /** A people built-in with no switch of its own: off only because the home is solo, and on whenever something needs it. */
  const isSoloPeople = (collected: Collected, known: Known) =>
    known.builtin?.people === true && collected.config.plugins.builtin[known.id]?.enabled === undefined

  /**
   * What turning `known` on needs before anything is written: its config is valid and, when installed, the permissions
   * it asks for are granted (`grant` adds to the ones it holds). A failure names the plugin and the command that fixes it.
   */
  const readyToEnable = (collected: Collected, known: Known, grant: ReadonlyArray<string> | undefined) =>
    Effect.gen(function* () {
      const issues = yield* configIssues(known, effectiveConfig(collected, known) ?? {})
      if (issues !== undefined && issues.length > 0)
        return yield* new PluginConfigInvalid({
          id: known.id,
          issues,
          message: `${known.id} needs a config before it can be enabled: ${describeIssues(issues)}`,
          hint: `Configure it first (notre plugins configure ${known.id} '<json>'; notre plugins info ${known.id} --json shows the Schema), then enable it.`,
        })
      const lock = known.lock
      if (lock !== undefined)
        yield* checkGrant({ id: known.id, manifest: known.manifest, granted: Grants.merge(lock.grant, grant), retry: `notre plugins enable ${known.id}` })
    })

  const setEnabled = (input: {
    readonly id: string
    readonly scope?: SwitchScope | undefined
    readonly enabled: boolean
    readonly grant?: ReadonlyArray<string> | undefined
    readonly withDependents?: boolean | undefined
  }) =>
    Effect.gen(function* () {
      const collected = yield* collect
      const known = yield* find(collected, input.id)
      yield* toggleable(known)
      // A quarantined install loads nothing however it is configured, so turning it on would change nothing a person
      // sees. The boot judges what it loads, so a plugin switched off is judged here, before its switch is written: the
      // same rule and the same words `plugins list` shows (`plugin-source.ts`).
      if (input.enabled) {
        const quarantined =
          collected.active.quarantined[known.id] ??
          (known.kind === 'installed' ? (yield* quarantinedInstalls({ home: control.home, ids: [known.id] }))[known.id] : undefined)
        if (quarantined !== undefined) return yield* Store.failed(quarantined.note, quarantined.hint)
      }
      if (!input.enabled && known.manifest.core === true)
        return yield* Store.failed(
          known.id === managerId
            ? 'the plugin manager cannot disable itself: nothing would be left to enable it again'
            : `${known.id} is a core plugin: notrecode cannot run without it`,
          `Set plugins.builtin.${known.id}.enabled to false in ${control.files.installation} by hand if you really want it off.`,
        )
      const enabled = enabledSet(collected)
      // Enabling a plugin turns on the plugins it requires, transitively, in one change (requirements first).
      const turnedOn = input.enabled ? requirementsToTurnOn(collected, known) : []
      if (input.enabled) {
        for (const each of turnedOn) enabled.add(each.id)
        enabled.add(known.id)
        const missing = yield* unmet(collected, known, enabled)
        if (missing.length > 0) return yield* requirementsRefusal(known.id, missing)
      } else {
        enabled.delete(known.id)
        const dependents = collected.known.filter(
          other => other.configured && other.id !== known.id && requiredPlugins(other.manifest).some(each => each.id === known.id),
        )
        if (dependents.length > 0 && input.withDependents !== true)
          return yield* new PluginRequirementsMissing({
            id: known.id,
            missing: dependents.map(other => ({ kind: 'plugin', id: other.id, fix: `disable it first: notre plugins disable ${other.id}` })),
            message: `${dependents.map(other => other.id).join(', ')} require ${known.id}`,
            hint: `\`notre plugins disable ${known.id} --with-dependents\` turns them off together (\`notre plugins impact ${known.id}\` lists them), or turn each off first: ${dependents.map(other => `notre plugins disable ${other.id}`).join('; ')}`,
          })
        if (dependents.length > 0) return yield* disableWithDependents(collected, known, input.scope)
      }
      // Every plugin this turns on is checked alike, before anything is written: a plugin whose defaults are not a valid
      // config (budgets needs its budgets) is configured first, and an installed one loads with what the person granted.
      const switched = [known, ...turnedOn]
      if (input.enabled) {
        for (const each of switched) yield* readyToEnable(collected, each, each.id === known.id ? input.grant : undefined)
      }
      // An installed plugin loads with what the user granted: `grant` adds to the grant it already holds.
      const lock = known.lock
      const granted = Grants.merge(lock?.grant, input.grant)
      const regrant = lock !== undefined && !sameTokens(lock.grant, granted)
      const extra = regrant ? yield* place([{ id: known.id, entry: { ...lock, grant: granted } }]) : []
      const target = yield* switchEdit(input.scope)
      // A people built-in turned on only as a requirement of a solo home stores no switch: the closure loads it.
      const written = switched.filter(each => each.id === known.id || !isSoloPeople(collected, each))
      const edits = yield* releasingJoined(
        written.map(each => target(file => settingEdit({ file, known: each, key: 'enabled', value: input.enabled }))),
        written.map(each => each.id),
      )
      const result = yield* transact({ edits, extra })

      const grantFiles = regrant ? [Store.describeChange(lockFile, `${known.id}: grant ${granted.join(', ') || '(none)'}`)] : []
      const turnedOnOrder = input.enabled
        ? Anatomy.enablingOrder({
            ids: switched.map(each => each.id),
            nodes: collected.known.map(each => ({
              id: each.id,
              configured: each.configured,
              requires: requiredPlugins(each.manifest).map(required => required.id),
              calls: [],
            })),
          }).filter(id => id !== known.id)
        : undefined
      return {
        id: known.id,
        files: [...grantFiles, ...result.files],
        generation: changeOf(result.info),
        ...(turnedOnOrder === undefined ? {} : { turnedOn: turnedOnOrder }),
      }
    })

  /**
   * Turns `known` off with every turned-on plugin that requires it, directly or transitively, as one generation: one
   * config edit per plugin, applied together, so nothing is ever left on without what it needs.
   */
  const disableWithDependents = (collected: Collected, known: Known, scope: SwitchScope | undefined) =>
    Effect.gen(function* () {
      const registry = yield* registryOf(collected.kernel)
      const reach = reachOf(collected, known, registry.byPlugin)
      const going = [known, ...reach.dependents.turnsOff.flatMap(id => collected.known.filter(each => each.id === id))]
      yield* Effect.forEach(going, toggleable, { discard: true })
      const target = yield* switchEdit(scope)
      const edits = yield* releasingJoined(
        going.map(each => target(file => settingEdit({ file, known: each, key: 'enabled', value: false }))),
        going.map(each => each.id),
      )
      const result = yield* transact({ edits })

      const nodes = collected.known.map(each => ({
        id: each.id,
        configured: each.configured,
        requires: requiredPlugins(each.manifest).map(required => required.id),
        calls: [],
      }))
      return {
        id: known.id,
        files: result.files,
        generation: changeOf(result.info),
        turnedOff: Anatomy.enablingOrder({ ids: going.map(each => each.id), nodes }),
      }
    })

  /** The issues `config` has against the plugin's Schema; `undefined` when the plugin takes no configuration. */
  const configIssues = (known: Known, config: Schema.Json) =>
    Effect.gen(function* () {
      const schema = yield* configSchemaOf(known)

      if (Option.isNone(schema) || isEmptyStruct(schema.value)) return undefined
      const codec = Schema.make<Schema.Codec<unknown, unknown>>(schema.value.ast)
      const decoded = Schema.decodeUnknownExit(codec)(config, { onExcessProperty: 'error', errors: 'all' })
      if (decoded._tag === 'Success') return []
      const error = decoded.cause.reasons.find(reason => reason._tag === 'Fail')
      return error !== undefined && Schema.isSchemaError(error.error) ? issuesOf(error.error.issue) : [{ path: '', message: 'invalid' }]
    })

  const describeIssues = (issues: ReadonlyArray<ConfigIssue>) =>
    issues.map(issue => (issue.path === '' ? issue.message : `${issue.path}: ${issue.message}`)).join('; ')

  const validateConfig = (known: Known, config: Schema.Json) =>
    Effect.gen(function* () {
      const issues = yield* configIssues(known, config)
      if (issues === undefined)
        return yield* new PluginConfigInvalid({
          id: known.id,
          issues: [],
          message: `${known.id} takes no settings`,
          hint: `Enable or disable it instead: notre plugins enable ${known.id}.`,
        })
      if (issues.length === 0) return
      return yield* new PluginConfigInvalid({
        id: known.id,
        issues,
        message: `the config of ${known.id} is invalid: ${describeIssues(issues)}`,
        hint: `\`notre plugins info ${known.id} --json\` shows its configSchema; fix the reported keys and retry.`,
      })
    })

  /**
   * A built-in's `writeProblems` (M67, D161), as `config set` checks them: this path writes the same
   * `plugins.builtin.<id>.config` without the config service, so without it `plugins configure chat-bridge` still took a
   * plain-http relay address. Only a field this write changes is refused, so a value the file already held stays
   * configurable around.
   */
  const refuseWriteProblems = (known: Known, file: string, config: Schema.Json) =>
    Effect.gen(function* () {
      const problemsOf = known.builtin?.writeProblems
      if (problemsOf === undefined) return
      const previous = Store.pluginSettings(yield* readFile(file), 'builtin', known.id)['config']
      const before = isJsonObject(previous) ? previous : {}
      const next = isJsonObject(config) ? config : {}
      const written = problemsOf(config).find(problem => JSON.stringify(before[problem.field]) !== JSON.stringify(next[problem.field]))
      if (written === undefined) return
      return yield* new PluginConfigInvalid({
        id: known.id,
        issues: [{ path: written.field, message: written.message }],
        message: `${known.id}.${written.field} ${written.message}`,
        hint: written.hint,
      })
    })

  /** What `configure` would refuse this caller or ask a person for, before it is asked for; anything else that is wrong is said by `configure`. */
  const mayConfigure = (input: { readonly id: string; readonly config: Schema.Json | null; readonly scope?: ConfigScope | undefined }) =>
    Effect.gen(function* () {
      const known = yield* find(yield* collect, input.id)
      const file = yield* scopeFile(input.scope)
      const current = yield* readFile(file)
      const next = settingEdit({ file, known, key: 'config', value: input.config ?? undefined }).update(current)

      const { refused } = yield* personRefusal(file, current, next)
      if (refused !== undefined) return PersonSettings.verdict(refused)
      const question = yield* PersonSettings.question(yield* reliedChange(file, current, next))

      return question === undefined ? Verdict.allow : Verdict.ask(question)
    }).pipe(Effect.orElseSucceed(() => Verdict.allow))

  const configure = (input: { readonly id: string; readonly config: Schema.Json | null; readonly scope?: ConfigScope | undefined }) =>
    Effect.gen(function* () {
      const collected = yield* collect
      const known = yield* find(collected, input.id)
      yield* toggleable(known)
      if (input.config !== null) yield* validateConfig(known, input.config)
      const file = yield* scopeFile(input.scope)
      if (input.config !== null) yield* refuseWriteProblems(known, file, input.config)
      const result = yield* transact({ edits: [settingEdit({ file, known, key: 'config', value: input.config ?? undefined })] })

      return { id: known.id, files: result.files, generation: changeOf(result.info), config: input.config }
    })

  /**
   * The `enabled` a person wrote for one built-in in the installation or the project file (`files`, in that order), the
   * project's winning. A switch a team join wrote in the installation file (`joined`, M61) is the join's, not theirs.
   */
  const ownSwitch = (files: ReadonlyArray<JsonObject>, id: string, joined: ReadonlyArray<string>): boolean | undefined =>
    files.reduce<boolean | undefined>((decided, file, index) => {
      const enabled = Store.pluginSettings(file, 'builtin', id)['enabled']
      return typeof enabled === 'boolean' && !(index === 0 && joined.includes(id)) ? enabled : decided
    }, undefined)

  /** The built-ins the join's record (M64, D154) lists. */
  const joinedIds = Effect.suspend(() => Effect.map(readFile(joinedFile), record => stringsOf(record['joined'])))

  /** The edit that leaves `joined` as the join's record, its file removed once nothing is left (M67). */
  const joinedEdits = (joined: ReadonlyArray<string>): ReadonlyArray<Edit> => [
    {
      file: joinedFile,
      change: joined.length === 0 ? 'removed: nothing joined is left' : `joined = ${joined.join(', ')}`,
      update: (record: JsonObject) => withJoinedRecord(record, joined),
      removeWhenEmpty: true,
    },
  ]

  /**
   * The people built-ins the person switched on themselves (D136), which `sharing.stop` leaves on: each with the file that
   * decides it, the project's winning as in the merged configuration, so a project that switches one off keeps nothing.
   */
  const keptSwitches = Effect.gen(function* () {
    const installation = yield* readFile(control.files.installation)
    const project = yield* readFile(control.files.project)
    const joined = yield* joinedIds

    return control.catalog
      .filter(entry => entry.people === true && ownSwitch([installation, project], entry.id, joined) === true)
      .map(entry => ({
        id: entry.id,
        label: `${entry.id} stays on: you enabled it in ${ownSwitch([{}, project], entry.id, joined) === true ? 'the project config' : 'config.json'}`,
      }))
  })

  /**
   * Each mode's plugin set as the runtime declares it (`profileSets`, M55): what solo leaves off and what the team profile
   * turns on, each built-in marked where the person's own switch keeps it as they set it, so the list never promises a
   * change the switch overrides (a solo home keeps what they turned on, a team home what they turned off, M44).
   */
  const sharingSets = Effect.gen(function* () {
    const files = [yield* readFile(control.files.installation), yield* readFile(control.files.project)]
    const joined = yield* joinedIds

    const sets = profileSets(control.catalog)
    const entryOf = (id: string) => control.catalog.find(entry => entry.id === id)
    const row = (id: string, yours: 'on' | 'off' | undefined) => ({ id, name: entryOf(id)?.manifest?.name ?? id, ...(yours === undefined ? {} : { yours }) })
    return [
      { profile: 'solo', plugins: sets.solo.map(id => row(id, ownSwitch(files, id, joined) === true ? 'on' : undefined)) },
      { profile: 'team', plugins: sets.team.map(id => row(id, ownSwitch(files, id, joined) === false ? 'off' : undefined)) },
    ] satisfies ReadonlyArray<SharingSet>
  })

  const readFile = (file: string | null) =>
    file === null
      ? Effect.succeed<JsonObject>({})
      : Effect.map(
          Store.readJsonObject(file),
          Option.getOrElse((): JsonObject => ({})),
        )

  /** `profile.default` of the installation file, the only profile selection `sharing.start --team` and `sharing.stop` write. */
  const defaultProfileOf = (file: JsonObject) => {
    const profile = file['profile']
    return isJsonObject(profile) && typeof profile['default'] === 'string' ? profile['default'] : null
  }

  const withDefaultProfile = (file: JsonObject, name: string | undefined): JsonObject => {
    const { profile: _profile, ...rest } = file
    const { default: _default, ...others } = isJsonObject(_profile) ? _profile : {}
    const next = name === undefined ? others : { ...others, default: name }
    return Object.keys(next).length === 0 ? rest : { ...rest, profile: next }
  }

  /**
   * What switching back to solo would strand, in words (multiplayer M42): the runtime's probe (people rows, other people's
   * tokens, an unreadable database), then each people switch a profile holds that `sharing.stop` does not own. Stop drops
   * the `team` default it selects; another profile would keep its built-ins loaded after `sharing: false`, so the way back
   * would not be solo. A switch the person wrote in a config file is theirs (D136, M55 review): stop keeps it and lists it
   * in `kept`, wherever they wrote it, so it holds nothing.
   */
  const sharingHolds = (config: Effect.Success<PluginControlShape['read']>) =>
    Effect.gen(function* () {
      const probed = yield* control.sharingHolds
      const installation = yield* readFile(control.files.installation)
      const files = [installation, yield* readFile(control.files.project)]
      const joined = yield* joinedIds

      const profile = config.profile
      const dropsProfile = profile?.name === 'team' && profile.selectedBy === 'installation' && defaultProfileOf(installation) === 'team'
      const switches = control.catalog
        .filter(entry => entry.people === true && config.plugins.builtin[entry.id]?.enabled === true)
        .flatMap((entry): ReadonlyArray<SharingHold> => {
          if (ownSwitch(files, entry.id, joined) === true) return []
          if (profile !== undefined && profile.builtinIds.includes(entry.id) && !dropsProfile)
            return [{ kind: 'switch', id: entry.id, label: `${entry.id} is enabled by the ${profile.name} profile` }]
          return []
        })
      const worded = probed.map((hold): SharingHold => {
        switch (hold.kind) {
          case 'data': {
            const [one, many] = isWordedTable(hold.id) ? peopleRows[hold.id] : ['row', 'rows']
            const open = hold.open === undefined || hold.open === 0 ? '' : ` (${hold.open} open ${hold.open === 1 ? 'discussion' : 'discussions'})`
            return { kind: 'data', id: hold.id, label: `${hold.count} ${hold.count === 1 ? one : many}${open}` }
          }
          case 'token':
            return { kind: 'token', id: hold.id, label: `${hold.id} signs in with a server token` }
          default:
            return { kind: 'unreadable', id: hold.id, label: 'the database could not be read' }
        }
      })
      return [...worded, ...switches]
    })

  /**
   * Whether the installation shares and the built-ins the first Share would load: those a solo home leaves off and its
   * own switches do not, so the preview never promises a plugin a person turned off by hand (multiplayer M34). One that
   * already serves as another plugin's requirement (members under drop) is not news. A home that shares also says what
   * keeps it shared (M42), which Settings shows before it offers the way back.
   */
  const sharingStatus = Effect.gen(function* () {
    const state = yield* control.sharing
    const config = yield* control.read
    const active = yield* control.active
    const adds = state.on
      ? []
      : control.catalog
          .filter(entry => entry.people === true && !isBuiltinEnabled(entry, config) && isBuiltinEnabled(entry, { ...config, sharing: true }))
          .filter(entry => (active.members[entry.id] ?? []).length === 0)
          .map(entry => ({ id: entry.id, name: entry.manifest?.name ?? entry.id, description: entry.description }))
    const selected = config.profile?.name ?? null
    const mode: SharingStatus['mode'] = !state.on ? 'solo' : selected === 'team' ? 'team' : 'shared'
    // The solo set has a name (M61, D148): a solo home that selected no profile is on `minimal`, which changes nothing.
    const profile = selected ?? (state.on ? null : 'minimal')
    const holds = state.on ? yield* sharingHolds(config) : []
    const sets = yield* sharingSets
    const notifier = control.catalog.find(entry => entry.id === 'notification-os')
    const optional = SharingWords.desktopNotifierAdvice({
      platform: (yield* Host).platform,
      entry: notifier === undefined ? undefined : { id: notifier.id, name: notifier.manifest?.name ?? notifier.id },
      enabled: notifier !== undefined && isBuiltinEnabled(notifier, config),
    })

    return {
      ...state,
      summary: SharingWords.summary({ ...state, mode }),
      adds,
      mode,
      profile,
      holds,
      ...(optional.length === 0 ? {} : { optional }),
      sets,
    } satisfies SharingStatus
  })

  /**
   * The first Share: `sharing: true` in the installation file, applied as one generation. An installation file that already
   * says so is left alone, so a second click (or another tab) writes nothing and reloads nothing. `team` also makes the
   * `team` profile the installation default (M42): the profile owns the plugin set, so the file gains one key, not six
   * switches, and the way back drops that key.
   *
   * `join` is a team join's Share (M61, D148): sharing, then federation and the team plugin as switches in the
   * installation file, each recorded in `sharing-joined.json` in the same write, so the way back turns them off like the team
   * profile's set. One the person already switched on, or that already runs, is left alone and not recorded.
   */
  const sharingStart = (input: { readonly team?: boolean | undefined; readonly join?: boolean | undefined }) =>
    Effect.gen(function* () {
      const installation = yield* readFile(control.files.installation)
      const team = input.team === true
      const join = input.join === true
      const previous = defaultProfileOf(installation)
      const config = yield* control.read
      const files = [installation, yield* readFile(control.files.project)]
      const joined = yield* joinedIds
      const joining = join
        ? joinBuiltins.filter(id => {
            const entry = control.catalog.find(each => each.id === id)
            return entry !== undefined && ownSwitch(files, id, joined) !== true && !isBuiltinEnabled(entry, { ...config, sharing: true })
          })
        : []
      const joinedAnswer = join ? { joined: joining } : {}
      // A default profile a person chose carries their own switches, accounts and approval mode, and the way back only
      // drops `team`: replacing it would lose it for good. `minimal` changes nothing, so the team profile may take its place.
      if (team && previous !== null && previous !== 'team' && previous !== 'minimal')
        return yield* new PluginOperationFailed({
          message: `the ${previous} profile is this installation's default, and the team profile would replace it`,
          hint: `Keep ${previous} and share without the team profile (\`notre sharing start\`), or leave ${previous} yourself with \`notre profiles use team\`, then \`notre sharing start --team\`.`,
        })
      const edits: Array<Edit> = [
        // Share always writes the decision (PR #82 review 2, point 2): a home recognised as sharing from its data, or shared
        // by another person's token, gets `sharing: true` too, so no later boot has to recognise it again.
        ...(installation['sharing'] === true
          ? []
          : [{ file: control.files.installation, change: 'sharing = true', update: (config: JsonObject) => ({ ...config, sharing: true }) }]),
        ...(!team || previous === 'team'
          ? []
          : [
              {
                file: control.files.installation,
                change: previous === null ? 'profile.default = team' : `profile.default = team (was ${previous})`,
                update: (config: JsonObject) => withDefaultProfile(config, 'team'),
              },
            ]),
        // `minimal` is the solo set's name, and `notre profiles use minimal` writes it as the way back to solo (M64, D155):
        // a Share leaves it, so a home that shares never says it runs the solo set. It selects nothing, so nothing unloads.
        ...(team || previous !== 'minimal'
          ? []
          : [
              {
                file: control.files.installation,
                change: 'profile.default removed (minimal is the solo set)',
                update: (config: JsonObject) => withDefaultProfile(config, undefined),
              },
            ]),
        ...joining.map((id): Edit => ({
          file: control.files.installation,
          change: `plugins.builtin.${id}.enabled = true (for the join)`,
          update: config => Store.withPluginSetting({ config, section: 'builtin', id, key: 'enabled', value: true }),
        })),
        ...(joining.length === 0 ? [] : joinedEdits([...new Set([...joined, ...joining])])),
      ]
      if (edits.length === 0) return { files: [], generation: null, status: yield* sharingStatus, ...joinedAnswer }
      const result = yield* transact({ edits })

      return { files: result.files, generation: changeOf(result.info), status: yield* sharingStatus, ...joinedAnswer }
    })

  /**
   * Back to solo (multiplayer M42): `sharing: false` and the `team` default removed, applied as one generation that
   * unloads what sharing and the team profile turned on; threads, runs and accounts live in tables and files no people
   * built-in owns, so they stay. Refused while anything is shared with someone, listing each: hiding it would strand the
   * people it was shared with. A solo home writes nothing.
   *
   * A people switch the person wrote in the installation file is theirs, not the profile's (M55, D136 amends D111): the
   * way back turns off exactly what the team profile turned on, so that switch stays and the answer lists it in `kept`.
   * What a team join switched on (`sharing-joined.json`, M61, M64) goes too, unless a plugin that stays on requires it.
   */
  const sharingStop = Effect.gen(function* () {
    const before = yield* sharingStatus
    if (!before.on) return { files: [], generation: null, status: before, kept: [] }
    if (before.holds.length > 0)
      return yield* new SharingStopRefused({
        holds: before.holds,
        message: `this installation still shares: ${before.holds.map(each => each.label).join(', ')}`,
        hint: stopHint(before.holds),
      })
    const installation = yield* readFile(control.files.installation)
    const file = control.files.installation
    const recorded = yield* joinedIds
    const joined = yield* joinedToRemove(installation, recorded)
    const edits: Array<Edit> = [
      ...(installation['sharing'] === false ? [] : [{ file, change: 'sharing = false', update: (config: JsonObject) => ({ ...config, sharing: false }) }]),
      ...(defaultProfileOf(installation) === 'team'
        ? [{ file, change: 'profile.default removed', update: (config: JsonObject) => withDefaultProfile(config, undefined) }]
        : []),
      ...joined.removed.map((id): Edit => ({
        file,
        change: `plugins.builtin.${id}.enabled removed (the join turned it on)`,
        update: config => Store.withPluginSetting({ config, section: 'builtin', id, key: 'enabled', value: undefined }),
      })),
      ...(joined.removed.length === 0 ? [] : joinedEdits(recorded.filter(id => !joined.removed.includes(id)))),
    ]
    const kept = [...(yield* keptSwitches), ...joined.kept]
    if (edits.length === 0) return { files: [], generation: null, status: before, kept }
    const result = yield* transact({ edits })

    return { files: result.files, generation: changeOf(result.info), status: yield* sharingStatus, kept }
  })

  /**
   * The join's switches `sharing.stop` removes (M61): each listed in `sharing-joined.json` that the file still switches on,
   * except one a plugin left on requires (a plugin the person installed that signs with federation), which stays on and
   * recorded, listed in `kept` with why.
   */
  const joinedToRemove = (installation: JsonObject, recorded: ReadonlyArray<string>) =>
    Effect.gen(function* () {
      const listed = recorded.filter(id => Store.pluginSettings(installation, 'builtin', id)['enabled'] === true)
      if (listed.length === 0) return { removed: [], kept: [] }
      const collected = yield* collect
      const files = [installation, yield* readFile(control.files.project)]

      const unloads = control.catalog.filter(entry => entry.people === true && ownSwitch(files, entry.id, recorded) !== true).map(entry => entry.id)
      const leaving = new Set([...listed, ...unloads])
      const keeperOf = (id: string) =>
        collected.known.find(other => other.configured && !leaving.has(other.id) && requiredPlugins(other.manifest).some(each => each.id === id))
      const kept = listed.flatMap(id => {
        const keeper = keeperOf(id)
        return keeper === undefined ? [] : [{ id, label: `${id} stays on: ${keeper.id} requires it` }]
      })
      return { removed: listed.filter(id => keeperOf(id) === undefined), kept }
    })

  /** Fetches a source, copies its content to its content-addressed directory and returns the lock entry and shim. */
  const parse = (request: {
    readonly source: string
    readonly path?: string | undefined
    /** `install`'s: the lockfile read that turns a bare word naming an installed plugin id into the command that acts on it. */
    readonly installedHint?: ((id: string) => Effect.Effect<boolean, PluginOperationFailed, FileSystem.FileSystem>) | undefined
  }) => Sources.parseSource({ source: request.source, path: request.path, cwd: options.cwd, installedHint: request.installedHint })

  /** Reads the lockfile only when `parse` asks, and matches the id as an own key: nothing inherited, nothing fuzzy. */
  const installedIdHint = (id: string) =>
    Store.orFail('Check the permissions of the NOTREcode home folder and that plugins.lock.json is readable.')(
      Effect.map(Store.readLock(lockFile), lock => Object.hasOwn(lock.plugins, id)),
    )

  const fetchSource = (request: { readonly source: PluginSource; readonly pin?: LockEntry | undefined }) =>
    Effect.gen(function* () {
      yield* fs.makeDirectory(stagingDirectory, { recursive: true })
      const staging = yield* fs.makeTempDirectoryScoped({ directory: stagingDirectory })
      const parsed = request.source
      const fetched = yield* Sources.fetchSource({ source: parsed, stage: staging, pin: request.pin?.resolved })
      const manifest = yield* Sources.readManifest(fetched.root)
      const integrity = yield* Store.contentHash(fetched.root)
      if (request.pin !== undefined && request.pin.integrity !== integrity)
        return yield* Store.failed(
          `${manifest.id} fetched from ${Sources.describeSource(parsed)} has ${integrity}, but plugins.lock.json says ${request.pin.integrity}`,
          'The source changed under the same commit or version (a force-push, a republished package or an edited folder): review it, then `notre plugins update` to accept the new content.',
        )
      const foreign = manifest.kind === undefined || manifest.kind === 'typescript' ? undefined : manifest.kind
      const declared: LockEntryFields = {
        source: parsed,
        resolved: fetched.resolved,
        integrity,
        version: manifest.version ?? '0.0.0',
        entry: manifest.entry,
      }
      if (foreign !== undefined) declared.kind = foreign
      if (foreign === 'stdio') declared.command = manifest.command ?? [manifest.entry]
      // Kinds as data reach the shim this way; a module path is the entry's own export, which a trusted shim hands through.
      if (Array.isArray(manifest.notifications) && manifest.notifications.length > 0) declared.notifications = manifest.notifications
      // Only a non-local placement is recorded: `local` is the default everywhere and the lockfile stays byte-stable.
      const placement = manifest.placement
      const entry: LockEntry = placement === undefined || placement === 'local' ? declared : { ...declared, placement }
      const ready = path.join(staging, 'verified')
      yield* Store.copyTree({ from: fetched.root, to: ready })
      if ((yield* Store.contentHash(ready)) !== integrity)
        return yield* Store.failed('The plugin changed while copying.', 'Finish editing the source and retry.')

      return { manifest, entry, tag: fetched.tag, ready }
    }).pipe(
      Store.orFail('Check the source and the permissions of the NOTREcode home folder.'),
      Effect.mapError(error => Store.failed(`Installed files are unchanged. ${error.message}`, error.hint)),
      Effect.withSpan('plugin source fetch', { attributes: { source: request.source._tag } }),
    )

  /** The files the source check only flagged, named beside what an install wrote, so a person can look at them. */
  const flaggedChanges = (notes: ReadonlyArray<AdmissionNote>) =>
    notes.map(note => Store.describeChange(note.path, `${note.reason}; look at it before you rely on it`))

  /** The paths a refused tree is missing: what its imports asked for, or else every path the check refused. */
  const missingPathsOf = (report: AdmissionReport) => {
    const paths = report.unresolved.length > 0 ? report.unresolved : report.refusals.map(refusal => refusal.path)
    return paths.length === 0 ? 'the source a person edits' : paths.join(', ')
  }

  /**
   * The tree install, update, sync, a restore and a pack member put live: a plugin that does not carry the source a
   * person edits is refused here, before anything is written (plans/work/plugin-source.md, step 5). A flag never refuses.
   */
  const stage = (request: {
    readonly source: PluginSource
    readonly pin?: LockEntry | undefined
    /** What a person runs to try again; `plugins.sync` refetches every locked plugin, so it retries any of them. */
    readonly retry?: string | undefined
    /** The pack whose member this tree is: a refusal then names the pack, the member and the files it is missing. */
    readonly pack?: string | undefined
  }) =>
    Effect.gen(function* () {
      const staged = yield* fetchSource(request)
      const report = yield* admitSource({ root: staged.ready, manifest: staged.manifest })
      if (!report.admitted)
        return yield* Store.failed(
          request.pack === undefined
            ? report.message
            : `the pack ${request.pack} was not installed: its member ${staged.manifest.id} is missing ${missingPathsOf(report)}`,
          request.pack === undefined
            ? `${report.hint} Retry with \`${request.retry ?? 'notre plugins sync'}\`.`
            : `${report.hint} Nothing from ${request.pack} was written, so fix that member, then retry with \`${request.retry ?? 'notre plugins sync'}\`.`,
        )

      return { ...staged, flagged: report.flagged }
    }).pipe(Effect.withSpan('plugin stage', { attributes: { source: request.source._tag } }))

  const shimFile = (id: string) => path.join(pluginsDirectory, id, `${id}.plugin.ts`)

  const entriesFile = (id: string) => path.join(pluginsDirectory, id, 'lock-entries.json')

  /** What this installation changed in one plugin: `plugins.edit.apply` appends to it, `plugins.edit.undo` reads it. */
  const editsFile = (id: string) => path.join(pluginsDirectory, id, 'edits.json')

  const keptEdit = (file: string) => Store.describeChange(file, `Kept your edits in ${file} — compare them with the source before applying them.`)

  // Outside both discovery and the directories removed by plugin and pack cleanup.
  const keepAt = Effect.fn('plugin edits keep')(function* (name: string, from: string) {
    const directory = path.join(control.home, 'plugin-edits')
    yield* fs.makeDirectory(directory, { recursive: true })
    const file = path.join(yield* fs.makeTempDirectory({ directory }), name)
    yield* fs.makeDirectory(path.dirname(file), { recursive: true })
    yield* fs.rename(from, file)

    return file
  })

  const keep = (id: string, root: string) => Effect.map(keepAt(id, root), keptEdit)

  const matches = (root: string, integrity: string) =>
    Effect.gen(function* () {
      return (yield* fs.exists(root)) && (yield* Store.contentHash(root)) === integrity
    })

  type StagedContent = { readonly id: string; readonly entry: LockEntry; readonly ready: string | undefined }
  type Displaced = { readonly target: string; readonly saved: string; readonly candidate: StagedContent }

  // Roll back before the caller's staging scope closes. Never discard edits made to the candidate either.
  const restoreContent = Effect.fn('plugin content restore')(function* ({ target, saved, candidate }: Displaced) {
    if (yield* fs.exists(target)) {
      if (candidate.ready !== undefined && (yield* matches(target, candidate.entry.integrity))) yield* fs.rename(target, candidate.ready)
      else yield* keep(candidate.id, target)
    }
    yield* fs.rename(saved, target)
  })

  const put = Effect.fn('plugin content place')(function* (
    candidate: StagedContent,
    previous: LockEntry | undefined,
    displaced: Array<Displaced>,
    syncOnly: boolean,
  ) {
    const { id, entry, ready } = candidate
    const target = contentRoot(id, entry)
    const kept: Array<FileChange> = []
    if (ready !== undefined && !(yield* matches(target, entry.integrity))) {
      yield* fs.makeDirectory(path.dirname(target), { recursive: true })
      if (yield* fs.exists(target)) {
        if (syncOnly) return yield* Store.failed(`${id} changed during sync. Its files are unchanged.`, 'Run notre plugins sync again to compare the versions.')
        const saved = yield* keep(id, target)
        displaced.push({ target, saved: saved.file, candidate })
        kept.push(saved)
      }
      yield* fs.rename(ready, target)
    }
    // A previous generation can still read this tree, including after a revert.
    if (previous !== undefined) {
      const old = contentRoot(id, previous)
      if (old !== target && (yield* fs.exists(old)) && !(yield* matches(old, previous.integrity))) kept.push(keptEdit(old))
    }

    return kept
  })

  const cleanup = Effect.fn('plugin content cleanup')(function* (id: string, current: LockEntry | undefined) {
    const directory = path.join(pluginsDirectory, id)
    const content = path.join(directory, 'content')
    const kept: Array<FileChange> = []
    // A version this installation changed is not the author's to discard: its folder and its record are kept, so the
    // change can be read (and applied again) after the plugin is gone.
    const record = yield* readEdits(editsFile(id))
    const edited = new Set((record?.versions ?? []).map(version => path.basename(Store.contentDirectory(version.integrity))))
    if (yield* fs.exists(content)) {
      const entries = Object.values(yield* Store.readEntries(entriesFile(id)))
      if (current !== undefined) entries.unshift(current)
      for (const name of yield* fs.readDirectory(content)) {
        const root = path.join(content, name)
        const entry = entries.find(each => contentRoot(id, each) === root)
        if (edited.has(name) || entry === undefined || !(yield* matches(root, entry.integrity))) kept.push(yield* keep(id, root))
      }
    }
    if (record !== undefined)
      kept.push(
        Store.describeChange(
          yield* keepAt(path.join(id, 'edits.json'), editsFile(id)),
          `Kept the record of your changes to ${id} with the version above; \`notre plugins install\` and a new change make it live again.`,
        ),
      )
    yield* fs.remove(directory, { recursive: true, force: true })

    return kept
  })

  const dataDirectory = (id: string) => path.join(pluginsDirectory, id, 'data')

  /** A trusted plugin's shim imports it in-process; any other runs isolated with exactly what `entry.grant` lists. */
  const writeShim = (id: string, entry: LockEntry) =>
    Effect.gen(function* () {
      const granted = entry.grant ?? []
      if (Grants.usesData(granted)) yield* fs.makeDirectory(dataDirectory(id), { recursive: true })
      const source = Sources.describeSource(entry.source)
      const text = Grants.isTrusted(granted)
        ? Store.shimText({ id, entry, source })
        : Store.shimText({ id, entry, source, isolation: Grants.isolationGrantOf({ granted, dataDirectory: dataDirectory(id) }) })
      yield* fs.writeFileString(shimFile(id), text)
      yield* Store.rememberEntry({ file: entriesFile(id), entry })
    })

  const servedIntegrity = (id: string) =>
    Effect.gen(function* () {
      const file = shimFile(id)
      if (!(yield* fs.exists(file))) return undefined

      return /^\/\/ integrity (sha256-[0-9a-f]+)$/mu.exec(yield* fs.readFileString(file))?.[1]
    })

  /**
   * After `plugins.revert` served an older shim again, the lock entry (source, resolved commit, integrity) of that version
   * goes back too, so the pinned commit and hash match the files that serve. The shim names its integrity; the entries a
   * plugin ever had are recorded beside it. A version with no recorded entry leaves the lock alone.
   */
  const followRevert = (result: { readonly _tag: string; readonly plugins?: ReadonlyArray<string> | undefined }) =>
    Effect.gen(function* () {
      if (result._tag !== 'Reverted') return
      const lock = yield* Store.readLock(lockFile)
      let plugins = lock.plugins
      for (const id of result.plugins ?? []) {
        const current = plugins[id]
        if (current === undefined) continue
        const served = yield* servedIntegrity(id)
        if (served === undefined || served === current.integrity) continue
        const target = (yield* Store.readEntries(entriesFile(id)))[served]
        if (target === undefined || !(yield* fs.exists(contentRoot(id, target)))) continue
        plugins = { ...plugins, [id]: target }
      }
      if (plugins !== lock.plugins) yield* Store.writeLock(lockFile, { lockfileVersion: 1, plugins })
    }).pipe(Store.orFail('Run `notre plugins sync` to make plugins.lock.json match the plugin files.'))

  /** The answer `workspace.root` gives: the folder a thread's file tools resolve against. */
  const WorkspaceAnswer = Schema.Struct({ root: Schema.String })

  /**
   * The workspace of the calling thread, or `undefined` when this call cannot name one: `root` as `workspace.root`
   * answered it, and `real`, where that folder really is. Read through the kernel by id: this plugin must not import the
   * tools plugin that serves it, and a workspace plugin replaces that implementation.
   */
  const workspaceOf = Effect.gen(function* () {
    const kernel = yield* Kernel
    const answer = yield* kernel.invokeEncoded('workspace.root', {}).pipe(Effect.exit)
    if (Exit.isFailure(answer)) return undefined
    const decoded = Schema.decodeUnknownOption(WorkspaceAnswer)(answer.value)
    if (Option.isNone(decoded)) return undefined
    const real = yield* fs.realPath(decoded.value.root).pipe(Effect.option, Effect.map(Option.getOrUndefined))
    if (real === undefined) return undefined

    return { root: decoded.value.root, real }
  })

  /** `candidate` is `root` itself or lies inside it: where a draft folder belongs, and nowhere else. */
  const insideOf = (options: { readonly root: string; readonly candidate: string }) =>
    options.candidate === options.root || options.candidate.startsWith(`${options.root}${path.sep}`)

  const unreadableFolder = (folder: string) =>
    Store.failed(
      `${folder} is not a folder this installation can read`,
      'Give the folder that holds the draft, the one with its notrecode.plugin.json (or its package.json "notrecode" field).',
    )

  /**
   * The draft folder a conformance run may load (the landing lead's review of the plugin-source work line): a person may
   * name any folder; a caller that is not a person only one inside its own thread's workspace, where
   * `.notrecode/plugin-drafts/<id>` is where a draft belongs. Anything else is refused before the folder is read, its
   * manifest decoded or its code loaded, so a prompt cannot aim the suite at the files of its choosing. A relative
   * folder is read inside that workspace, never beside the server's own folder.
   */
  const draftDirectoryOf = (asked: string) =>
    Effect.gen(function* () {
      const outside = () =>
        Store.failed(
          `${asked} is not inside the workspace of this thread, so only a person may check it`,
          `Put the draft in .notrecode/plugin-drafts/<id> inside this thread's workspace, and check that folder; a person can name any folder.`,
        )
      if (yield* callerIsPerson) return yield* fs.realPath(asked).pipe(Effect.mapError(() => unreadableFolder(asked)))
      const workspace = yield* workspaceOf
      if (workspace === undefined) return yield* outside()
      // A relative folder names one inside the workspace, never one beside the server's own folder, and an absolute one
      // is compared as given: a caller names the path `workspace.root` answered, which is the workspace even when the
      // folder is reached through a link. Refused before it is touched, so a folder outside it is never read.
      const named = path.resolve(workspace.root, asked)
      if (!insideOf({ root: workspace.root, candidate: named })) return yield* outside()
      const directory = yield* fs.realPath(named).pipe(Effect.mapError(() => unreadableFolder(named)))
      // Then where it really is, so a link out of the workspace is refused like a folder named there.
      if (!insideOf({ root: workspace.real, candidate: directory })) return yield* outside()

      return directory
    })

  /** `plugins.conformance`: the suite's code loads only when someone asks for a run. */
  const conformance = (input: { readonly plugin?: string | undefined; readonly directory?: string | undefined }) =>
    Effect.gen(function* () {
      const { ConformanceRuns } = yield* Effect.promise(() => import('./conformance.ts'))
      const passed = (reports: ReadonlyArray<ConformanceReport>) => reports.every(report => report.checks.every(check => check.status !== 'fail'))
      // A draft folder (plans/work/plugin-source.md, step 2): checked exactly as an installed plugin is, and never
      // installed. Its own manifest names it, so no id is asked for.
      if (input.directory !== undefined) {
        if (input.plugin !== undefined)
          return yield* Store.failed(
            'name a plugin id or a draft folder, not both',
            'Check an installed plugin with its id (`notre plugins conformance <id>`), or a draft with `--directory <folder>`.',
          )
        const directory = yield* draftDirectoryOf(input.directory)
        const manifest = yield* Sources.readManifest(directory)
        const person = yield* callerIsPerson
        // A draft a caller that is not a person checks holds plain files, and the source check a change goes through when
        // it is applied runs first here: a link, or anything else the apply step would refuse, is refused before the
        // draft's code loads, with the hint that says what to do about it.
        if (!person) {
          const admission = yield* admitSource({ root: directory, manifest })
          if (!admission.admitted)
            return yield* Store.failed(
              admission.message,
              admission.refusals.some(refusal => refusal.reason === 'is a symbolic link')
                ? `${admission.hint} A draft holds plain files: plugins.edit.start copies the files of the version that runs, so replace a link with the file it points at, and leave a folder such as node_modules out of the draft.`
                : admission.hint,
            )
        }
        // A draft is a folder: its manifest names a module inside it, never one beside it, and never one a link reaches
        // outside it — the entry is compared where it really is as well as where it is written.
        const written = path.resolve(directory, manifest.entry)
        const real = Option.getOrUndefined(yield* fs.realPath(written).pipe(Effect.option))
        if (!insideOf({ root: directory, candidate: written }) || (real !== undefined && !insideOf({ root: directory, candidate: real })))
          return yield* Store.failed(
            `the entry ${manifest.entry} of ${manifest.id} leaves the draft folder`,
            'Set "entry" in the manifest to a file the draft folder holds — plain files, not a symbolic link to one beside it: a check reads what the folder holds, and nothing beside it.',
          )
        const reports = yield* ConformanceRuns.draft({
          id: manifest.id,
          version: manifest.version ?? '0.0.0',
          entry: manifest.entry,
          directory,
          requested: Grants.requestedOf(manifest),
          operations: manifest.capabilities?.operations ?? [],
          network: (yield* control.read).plugins.isolationNetwork,
        })
        return {
          plugin: manifest.id,
          kind: 'installed',
          passed: passed(reports),
          reports,
          method: person
            ? 'Loaded isolated with exactly the permissions its manifest requests, on a temporary home, as an installed plugin is; nothing was installed and nothing this installation runs changed.'
            : 'Loaded isolated with the draft folder it names and a temporary home of its own, as an installed plugin is: a check by an agent reads the draft, writes only inside that home, and reports each right its manifest requests as requested, not tried. Nothing was installed and nothing this installation runs changed.',
        } satisfies ConformanceResult
      }
      if (input.plugin === undefined)
        return yield* Store.failed(
          'no plugin named for the conformance run',
          'Check an installed plugin with its id (`notre plugins conformance <id>`), or a draft folder with `--directory <folder>`.',
        )
      const collected = yield* collect
      const known = yield* find(collected, input.plugin)
      const result = (reports: ReadonlyArray<ConformanceReport>, method: string): ConformanceResult => ({
        plugin: known.id,
        kind: known.kind,
        passed: passed(reports),
        reports,
        method,
      })
      if (known.builtin !== undefined) {
        const reports = yield* ConformanceRuns.builtin({ catalog: control.catalog, entry: known.builtin, config: effectiveConfig(collected, known) })
        return result(reports, 'Loaded in a scratch runtime on a temporary home, beside the plugins of its entry and the entries it requires.')
      }
      const byPlugin = yield* exposedBy(collected.kernel)
      const served = new Set(known.members.flatMap(member => byPlugin.get(member) ?? []))
      if (served.size === 0)
        return yield* new PluginOperationFailed({
          message: `${known.id} serves no operation in this generation, so there is nothing to check`,
          hint: `Enable it first (notre plugins enable ${known.id}); notre plugins info ${known.id} shows why it is not serving.`,
        })
      const operations = (yield* collected.kernel.operations).filter(operation => served.has(operation.id))
      const version = collected.generation.plugins.find(plugin => plugin.id === known.id)?.version ?? known.lock?.version ?? '0.0.0'
      const isolation =
        known.lock === undefined
          ? undefined
          : {
              directory: contentRoot(known.id, known.lock),
              entry: known.lock.entry,
              grant: Grants.isolationGrantOf({ granted: Grants.requestedOf(known.manifest), dataDirectory: dataDirectory(known.id) }),
            }
      const reports = yield* ConformanceRuns.served({ id: known.id, version, operations, kernel: collected.kernel, isolation })

      return result(
        reports,
        isolation === undefined
          ? 'Checked from the operations it serves now; setup and hot reload are not re-run in this process.'
          : 'Checked from the operations it serves now and loaded once more isolated with exactly the permissions its manifest requests; setup and hot reload are not re-run in this process.',
      )
    })

  /** Fails with what to grant when `granted` does not cover what the manifest requests. */
  const checkGrant = (request: { readonly id: string; readonly manifest: Manifest; readonly granted: ReadonlyArray<string>; readonly retry: string }) => {
    const requested = Grants.requestedOf(request.manifest)
    const missing = Grants.missingOf(requested, request.granted)
    if (missing.length === 0) return Effect.void
    return Effect.fail(
      new PluginPermissionsMissing({
        id: request.id,
        requested,
        missing,
        message: `${request.id} asks for permissions that are not granted: ${missing.join(', ')}`,
        hint: `Review them (notre plugins permissions ${request.id}), then grant them: ${request.retry} ${missing.map(token => `--grant '${token}'`).join(' ')}; the CLI asks for them, --yes accepts them, and every channel takes "grant": [...].`,
      }),
    )
  }

  /** Puts staged plugins in place (shim + lock) and returns what to put back on failure. */
  const place = (staged: ReadonlyArray<{ readonly id: string; readonly entry: LockEntry }>, syncOnly = false) =>
    Effect.gen(function* () {
      const previous = yield* Effect.forEach(staged, each =>
        Effect.map(Store.snapshot(shimFile(each.id)), text => ({ file: shimFile(each.id), previous: text })),
      )
      if (!syncOnly) {
        previous.unshift({ file: lockFile, previous: yield* Store.snapshot(lockFile) })
        const lock: Lockfile = yield* Store.readLock(lockFile)
        yield* Store.writeLock(lockFile, { lockfileVersion: 1, plugins: { ...lock.plugins, ...Object.fromEntries(staged.map(each => [each.id, each.entry])) } })
      }
      for (const each of staged) yield* writeShim(each.id, each.entry)

      return previous
    })

  /** All replacements in a batch share the lock and shim transaction's success boundary. */
  const applyContent = (staged: ReadonlyArray<StagedContent>, edits: ReadonlyArray<Edit>, syncOnly = false) =>
    Effect.gen(function* () {
      const displaced: Array<Displaced> = []
      const apply = Effect.gen(function* () {
        const lock = yield* Store.readLock(lockFile)
        const kept = new Map<string, ReadonlyArray<FileChange>>()
        yield* Effect.forEach(
          staged,
          each =>
            put(each, lock.plugins[each.id], displaced, syncOnly).pipe(
              Effect.uninterruptible,
              Effect.map(files => kept.set(each.id, files)),
            ),
          { discard: true },
        )
        const extra = staged.length === 0 ? [] : yield* place(staged, syncOnly)
        const result = yield* transact({ edits, extra })

        return { ...result, kept }
      })
      const rollback = Effect.suspend(() => Effect.forEach(displaced.toReversed(), restoreContent, { discard: true })).pipe(Effect.uninterruptible)

      return yield* withRollback(apply, rollback)
    })

  const builtinIds = new Set(control.catalog.map(entry => entry.id))

  const installEdits = (staged: ReadonlyArray<{ readonly id: string }>, enable: boolean) =>
    staged.map((each): Edit => ({
      file: control.files.installation,
      change: `plugins.installed.${each.id}.enabled = ${enable}`,
      update: config => Store.withPluginSetting({ config, section: 'installed', id: each.id, key: 'enabled', value: enable }),
    }))

  const install = (input: {
    readonly source: string
    readonly path?: string | undefined
    readonly enable?: boolean | undefined
    readonly grant?: ReadonlyArray<string> | undefined
    readonly expectedIntegrity?: string | undefined
  }) =>
    Effect.gen(function* () {
      const staged = yield* stage({
        source: yield* parse({ source: input.source, path: input.path, installedHint: installedIdHint }),
        retry: `notre plugins install ${input.source}`,
      })
      const id = staged.manifest.id
      // The hash a registry published binds the install (registries.md R5): a tree that hashes differently is not what
      // the person read in Discover, and nothing below this line runs when it does not match.
      if (input.expectedIntegrity !== undefined && staged.entry.integrity !== input.expectedIntegrity)
        return yield* Store.failed(
          `${id} fetched from ${input.source} has ${staged.entry.integrity}, but the registry published ${input.expectedIntegrity}`,
          'The source changed since it was indexed (a republished package, a moved tag): review it, then install it without the registry entry (`notre plugins install <source>`), or wait for the registry to publish the new hash.',
        )
      if (builtinIds.has(id))
        return yield* Store.failed(
          `${id} is a built-in plugin id`,
          `Rename the plugin (the "id" of its manifest), or enable the built-in: notre plugins enable ${id}.`,
        )
      const collected = yield* collect
      const clash = collected.known.find(each => each.id === id && each.kind === 'hot')
      if (clash !== undefined) return yield* Store.failed(`a plugin file already defines ${id}`, 'Remove that *.plugin.ts file first, or rename the plugin.')
      const enable = input.enable ?? true
      // A reinstall brings the grant it already had, so `notre plugins install <dir>` never silently drops `trusted`.
      const previous = collected.known.find(each => each.id === id && each.kind === 'installed')?.lock
      const granted = Grants.merge(previous?.grant, input.grant)
      if (enable) yield* checkGrant({ id, manifest: staged.manifest, granted, retry: `notre plugins install ${input.source}` })
      const entry: LockEntry = { ...staged.entry, grant: granted }
      if (enable) {
        const missing = yield* unmet(
          collected,
          {
            id,
            kind: 'installed',
            manifest: staged.manifest,
            description: '',
            source: '',
            builtin: undefined,
            lock: staged.entry,
            configured: true,
            members: [id],
          },
          new Set([...enabledSet(collected), id]),
        )
        if (missing.length > 0) return yield* requirementsRefusal(id, missing, '; or install it disabled (enable: false) and enable it once they are there')
      }
      const result = yield* applyContent([{ id, entry, ready: staged.ready }], installEdits([{ id }], enable))
      const kept = result.kept.get(id) ?? []
      const after = yield* collect
      const installedSteps = staged.manifest.onboarding ?? []
      const installedState = yield* onboardingState
      const onboarding = enable
        ? yield* evaluate(after, id, installedSteps, installedState, yield* runFactsFor(installedSteps, installedState, after.registered))
        : []

      // A reinstall whose grant moved says so: the receipt otherwise reads the same as a first install.
      const regrant =
        previous !== undefined && !sameTokens(previous.grant, granted)
          ? [Store.describeChange(lockFile, `${id}: grant ${Grants.merge(previous.grant).join(', ') || '(none)'} → ${granted.join(', ') || '(none)'}`)]
          : []
      return {
        id,
        version: entry.version,
        lock: entry,
        files: [
          Store.describeChange(lockFile, `${id}: ${entry.integrity}`),
          ...regrant,
          ...kept,
          Store.describeChange(shimFile(id), 'written'),
          ...result.files,
          ...flaggedChanges(staged.flagged),
        ],
        generation: changeOf(result.info),
        onboarding,
      }
    }).pipe(Effect.scoped)

  const installedEntries = (id: string | undefined) =>
    Effect.gen(function* () {
      const lock = yield* Store.readLock(lockFile)
      if (id === undefined) return Object.entries(lock.plugins)
      const entry = lock.plugins[id]
      if (entry === undefined)
        return yield* new PluginNotFound({
          id,
          message: `${id} is not an installed plugin`,
          hint: '`notre plugins list` shows the installed plugins (kind: installed).',
        })

      return [[id, entry] as const]
    })

  const update = (input: {
    readonly id?: string | undefined
    readonly grant?: ReadonlyArray<string> | undefined
    readonly acceptMovedTag?: boolean | undefined
  }) =>
    Effect.gen(function* () {
      const entries = yield* installedEntries(input.id)
      const collected = yield* collect
      // An edited plugin is never updated in passing: it runs the version this installation changed, and bringing an
      // update into it needs the person's yes first (plans/work/plugin-source.md, step 4). "Update all" updates the others.
      const results = yield* Effect.forEach(
        entries.filter(([, entry]) => entry.edited === undefined),
        ([id, entry]) =>
          Effect.gen(function* () {
            const staged = yield* stage({ source: entry.source, retry: `notre plugins update ${id}` })
            if (staged.manifest.id !== id) return yield* Store.failed(`Expected ${id}, found ${staged.manifest.id}.`, 'Check the plugin source and retry.')
            const before = entry.resolved.commit
            const after = staged.entry.resolved.commit
            if (staged.tag && before !== undefined && after !== undefined && before !== after && input.acceptMovedTag !== true)
              return yield* Store.failed(
                `${id}: the tag ${entry.source._tag === 'Git' ? (entry.source.ref ?? '') : ''} moved from ${before} -> ${after} since it was installed`,
                `Review the new commit, then accept it with \`notre plugins update ${id} --accept-moved-tag\` (every channel takes "acceptMovedTag": true).`,
              )
            const granted = Grants.merge(entry.grant, input.grant)
            // A new version that asks for more is not loaded until the user grants it again.
            if (collected.known.some(each => each.id === id && each.configured))
              yield* checkGrant({ id, manifest: staged.manifest, granted, retry: `notre plugins update ${id}` })

            return {
              id,
              from: entry.integrity,
              to: staged.entry.integrity,
              changed:
                staged.entry.integrity !== entry.integrity || !sameTokens(entry.grant, granted) || !(yield* matches(contentRoot(id, entry), entry.integrity)),
              ready: staged.ready,
              entry: { ...staged.entry, grant: granted },
              manifest: staged.manifest,
              previousVersion: entry.version,
              flagged: flaggedChanges(staged.flagged),
            }
          }),
        { concurrency: 4 },
      )
      const changed = results.filter(each => each.changed)
      if (changed.length > 0) {
        // A new version is refused when its own requirements are unmet or it leaves a dependent behind, before anything is written.
        const enabled = enabledSet(collected)
        for (const each of changed) {
          const known = collected.known.find(other => other.id === each.id)
          if (known === undefined || !known.configured) continue
          const unmetAfter = yield* unmet(collected, { ...known, manifest: each.manifest, lock: each.entry }, enabled)
          if (unmetAfter.length > 0) return yield* requirementsRefusal(each.id, unmetAfter, `; plugins.lock.json still has ${each.previousVersion}`)
          const broken = brokenDependents(collected, each.id, each.previousVersion, each.entry.version)
          if (broken.length > 0) return yield* requirementsRefusal(each.id, broken)
        }
      }
      const kept = changed.length > 0 ? (yield* applyContent(changed, [])).kept : undefined
      const rows = new Map(
        results.map(
          each =>
            [
              each.id,
              {
                id: each.id,
                from: each.from,
                to: each.to,
                changed: each.changed,
                ...keptResult(kept?.get(each.id)),
                ...flaggedResult(each.flagged),
              },
            ] as const,
        ),
      )

      return entries.map(
        ([id, entry]) =>
          rows.get(id) ?? {
            id,
            from: entry.integrity,
            to: entry.integrity,
            changed: false,
            kept: [
              Store.describeChange(
                contentRoot(id, entry),
                `${id} runs the version you changed, so nothing was fetched: an update for an edited plugin comes later.`,
              ),
            ],
          },
      )
    }).pipe(Effect.scoped)

  const keptResult = (kept: ReadonlyArray<FileChange> | undefined) => (kept?.length ? { kept } : {})

  /** A flagged file is a change to look at, never a refusal: it goes out the way `plugins.install` names it, and only when there is one. */
  const flaggedResult = (flagged: ReadonlyArray<FileChange> | undefined) => (flagged?.length ? { flagged } : {})

  // The incoming lock may have changed or dropped the entry. The shim still names the local tree.
  const editedRoot = (id: string, integrity: string) =>
    Effect.gen(function* () {
      const root = path.join(pluginsDirectory, id, Store.contentDirectory(integrity))
      if (!(yield* fs.exists(root))) return undefined

      return (yield* Store.contentHash(root)) === integrity ? undefined : root
    })

  const sync = Effect.gen(function* () {
    const lock = yield* Store.readLock(lockFile)
    const directories = (yield* fs.exists(pluginsDirectory)) ? yield* fs.readDirectoryEntries(pluginsDirectory) : []
    const removed = directories.filter(each => each.type === 'Directory' && !Object.hasOwn(lock.plugins, each.name))
    const notices = yield* Effect.forEach(removed, ({ name: id }) =>
      Effect.gen(function* () {
        const integrity = yield* servedIntegrity(id)
        if (integrity === undefined) return []
        const root = yield* editedRoot(id, integrity)
        if (root === undefined) return []

        const message = `${id} was removed from the lock. Sync left your edits in place at ${root}. Review them before removing the plugin.`
        const kept = [Store.describeChange(root, message)]

        return [{ id, integrity, fetched: false, kept }]
      }),
    )
    // Fetch and verify the whole batch before touching even the first installed tree.
    const pending = yield* Effect.forEach(Object.entries(lock.plugins), ([id, entry]) =>
      Effect.gen(function* () {
        // A version this installation changed is never replaced by the author's: its copy is here, or it is not.
        if (entry.edited !== undefined) {
          if (!(yield* matches(contentRoot(id, entry), entry.integrity)))
            return yield* Store.failed(
              `${id} runs a version this installation changed, and its edited copy is not on this machine`,
              `Copy \`plugins/${id}\` and \`plugins.lock.json\` over from the machine that changed it, or go back to the author's version with \`notre plugins edit undo ${id} --to original\` (or \`notre plugins remove ${id}\`), then \`notre plugins sync\`.`,
            )

          return { id, entry, ready: undefined, edited: undefined, settled: true, flagged: [] }
        }
        const served = yield* servedIntegrity(id)
        const old = served !== undefined && served !== entry.integrity ? yield* editedRoot(id, served) : undefined
        const target = contentRoot(id, entry)
        const present = yield* matches(target, entry.integrity)
        const edited = old ?? (!present && (yield* fs.exists(target)) ? target : undefined)
        const staged = present ? undefined : yield* stage({ source: entry.source, pin: entry, retry: 'notre plugins sync' })

        return { id, entry, ready: staged?.ready, edited, settled: false, flagged: flaggedChanges(staged?.flagged ?? []) }
      }),
    )
    const applicable = pending.filter(each => each.edited === undefined && !each.settled)
    const results = yield* Effect.forEach(pending, ({ id, entry, ready, edited, flagged }) =>
      Effect.gen(function* () {
        const row = { id, integrity: entry.integrity, fetched: ready !== undefined, ...flaggedResult(flagged) }
        if (edited === undefined) return row
        let file = contentRoot(id, entry)
        if (ready !== undefined) {
          // Keep the offer outside discovery. Never replace a previous offer someone has edited.
          const directory = path.join(control.home, 'plugin-updates', id)
          yield* fs.makeDirectory(directory, { recursive: true })
          file = path.join(directory, entry.integrity)
          if (!(yield* matches(file, entry.integrity))) {
            if (yield* fs.exists(file)) file = path.join(yield* fs.makeTempDirectory({ directory }), entry.integrity)
            yield* fs.rename(ready, file)
          }
        }

        const message = `Sync left your edits in place at ${edited}. Compare the locked version at ${file} before updating.`
        return { id, integrity: entry.integrity, fetched: ready !== undefined, kept: [Store.describeChange(file, message)], ...flaggedResult(flagged) }
      }),
    )
    if (applicable.length > 0) {
      const config = Option.getOrElse(yield* Store.readJsonObject(control.files.installation), (): JsonObject => ({}))
      const unknown = applicable.filter(({ id }) => Object.keys(Store.pluginSettings(config, 'installed', id)).length === 0)
      yield* applyContent(applicable, installEdits(unknown, true), true)
    }

    return [...results, ...notices.flat()]
  }).pipe(Effect.scoped)

  /**
   * A plugin whose version a person's request may change, undo or bring an update in for: an installed one, with the
   * lock entry that names what runs. A built-in is refused with what a person can do instead (its change does not go
   * live yet), and a plugin this installation does not have with the list that shows the ones it has.
   */
  const installedEntry = (known: Known) =>
    Effect.gen(function* () {
      if (known.kind !== 'installed' || known.lock === undefined)
        return yield* Store.failed(
          `${known.id} is not an installed plugin, so it has no version to change`,
          '`notre plugins list` shows the plugins you installed; install one with `notre plugins install <directory | git URL | npm:package>`.',
        )

      return known.lock
    })

  /** `installedEntry` for a plugin named by id. */
  const draftable = (id: string, collected: Collected) =>
    Effect.flatMap(find(collected, id), known => Effect.map(installedEntry(known), entry => ({ known, entry })))

  /**
   * What a draft of `id` starts from: the version of an installed plugin that runs, or a built-in's source — the package
   * folder this checkout holds when this build runs from one, else the files of the release's own index. Each refuses
   * with what a person can do instead.
   */
  const draftSource = (id: string, collected: Collected) =>
    Effect.gen(function* () {
      const known = yield* find(collected, id)
      if (known.kind !== 'builtin') return { kind: 'installed', entry: yield* installedEntry(known) } as const
      const source = Option.getOrUndefined(yield* builtinPackage(id))
      if (source !== undefined) return { kind: 'folder', folder: source.directory, version: source.version ?? '0.0.0' } as const

      // A release ships a built-in's code and none of its files: what the draft starts from is the release's own index,
      // fetched at the commit this build came from, so a fetch reads that commit and never a branch that moved on.
      return { kind: 'release', entry: yield* builtinSource(id) } as const
    })

  /**
   * A built-in package as the draft of it starts: the files of the release's own index, fetched at the commit this build
   * came from, because a release ships a built-in's code and none of its files. Nothing is written here; the caller
   * fetches into the draft once it knows the draft folder, so a refused fetch keeps nothing.
   */
  const builtinSource = (id: string) => releaseBuiltinSource({ plugin: id }).pipe(Effect.mapError(error => Store.failed(error.message, error.hint)))

  /** Where a draft lives: the folder the caller named, else `<root>/.notrecode/plugin-drafts/<id>`. */
  const draftRoot = (id: string, directory: string | undefined) =>
    directory === undefined || directory === '' ? path.join(options.cwd, '.notrecode', 'plugin-drafts', id) : path.resolve(directory)

  /** `workspace.root`'s answer: the folder the calling thread's own file tools resolve against. */
  const ThreadRoot = Schema.Struct({ root: Schema.String })

  /**
   * The folder the calling thread works in (`workspace.root`, which a per-thread workspace replaces), or nothing when the
   * kernel cannot say: a thread without a folder has no workspace, and the server's own folder is the fallback then.
   */
  const threadRoot = Effect.gen(function* () {
    const kernel = yield* Kernel
    if (Option.isNone(yield* Effect.option(kernel.operation('workspace.root')))) return undefined
    const answer = yield* Effect.exit(kernel.invokeEncoded('workspace.root', {}))
    if (answer._tag === 'Failure') return undefined

    return Option.getOrUndefined(Schema.decodeUnknownOption(ThreadRoot)(answer.value))?.root
  }).pipe(Effect.orElseSucceed(() => undefined))

  /** Whether one resolved folder is the other or sits inside it. */
  const within = (candidate: string, root: string) => candidate === root || candidate.startsWith(root.endsWith(path.sep) ? root : `${root}${path.sep}`)

  /**
   * Where `plugins.edit.start` may put a draft. A person keeps it where they like; an agent only where its own tools may
   * write, which is the folder its thread works in (or the default folder under it), so a call cannot copy the plugin, or
   * reach outside the workspace it was given, by naming a folder.
   */
  const startRoot = (id: string, directory: string | undefined) =>
    Effect.gen(function* () {
      const root = yield* threadRoot
      const folder = root ?? options.cwd
      const fallback = path.join(folder, '.notrecode', 'plugin-drafts', id)
      if (directory === undefined || directory === '') return fallback
      const asked = path.resolve(directory)
      if (yield* callerIsPerson) return asked
      if (asked === fallback || (root !== undefined && within(asked, path.resolve(root)))) return asked

      return yield* Store.failed(
        `${asked} is outside the folder this thread works in (${folder}), so an agent may not keep a draft there`,
        `Call it without \`directory\`: the draft goes to ${fallback}, which is inside ${folder}. A person may name any folder.`,
      )
    })

  /**
   * The folder a draft's own edits move to when another version runs: beside it, `<draft>.<base>`, and never over one that
   * is already there. What start wrote is moved, never deleted.
   */
  const asideFolder = (directory: string, base: string) =>
    Effect.gen(function* () {
      const parent = path.dirname(directory)
      const named = `${path.basename(directory)}.${base.replace(/^[^:]*:/u, '').slice(0, 12)}`
      let folder = path.join(parent, named)
      let turn = 2
      while (yield* fs.exists(folder)) {
        folder = path.join(parent, `${named}-${turn}`)
        turn += 1
      }

      return folder
    })

  /** The `draft.json` of a folder, when it holds one this plugin's draft can be read from. */
  const draftIn = (directory: string) =>
    Effect.gen(function* () {
      const file = path.join(directory, 'draft.json')
      if (!(yield* fs.exists(file))) return Option.none<DraftFile>()

      return Option.flatMap(yield* Store.readJsonObject(file), read => Schema.decodeUnknownOption(DraftFile)(read))
    })

  /**
   * What a draft folder answers: the files to edit, the base it started from, the author's guide when it has one, and the
   * folder a previous draft's edits were moved to, when starting again found another version running.
   */
  const draftAnswer = (id: string, directory: string, base: string, version: string, kept?: string | undefined) =>
    Effect.gen(function* () {
      const files = path.join(directory, 'files')
      const guide = path.join(files, 'README.md')

      return {
        plugin: id,
        directory: files,
        base,
        version,
        guide: (yield* fs.exists(guide)) ? guide : null,
        ...(kept === undefined ? {} : { kept }),
      } satisfies EditDraft
    })

  /**
   * `plugins.edit.start`: a copy of the version that runs, in a folder an agent edits with its ordinary file tools;
   * for a built-in, the package folder this checkout holds when this build runs from one, else the files of its package
   * at the commit this release was built from, fetched and checked against the release's own index. The running files
   * are never written: only `plugins.edit.apply` puts a draft live. The draft lies on disk with the base it started
   * from, so it outlives the process and applies into the version it was made from.
   */
  const editStart = (input: { readonly plugin: string; readonly directory?: string | undefined }) =>
    Effect.gen(function* () {
      const collected = yield* collect
      const source = yield* draftSource(input.plugin, collected)
      // What the draft starts from: the integrity of the version that runs, the hash of the files a built-in's package
      // folder holds now — the same number before and after the copy, so a start that changes nothing copies nothing —
      // or the commit the release records.
      const base =
        source.kind === 'installed'
          ? source.entry.integrity
          : source.kind === 'folder'
            ? yield* Store.contentHash(source.folder, draftSourceSkip)
            : `builtin:${source.entry.sourceCommit}`
      const version = source.kind === 'release' ? source.entry.version : source.kind === 'folder' ? source.version : source.entry.version
      const directory = yield* startRoot(input.plugin, input.directory)
      const files = path.join(directory, 'files')
      const existing = (yield* fs.exists(directory)) ? yield* fs.readDirectory(directory) : []
      const draft = Option.getOrUndefined(yield* draftIn(directory))
      if (existing.length > 0 && (draft === undefined || draft.plugin !== input.plugin))
        return yield* Store.failed(
          `${directory} is not empty and holds no draft of ${input.plugin}`,
          `Pass an empty \`directory\`, or remove ${directory} if it is a draft nobody needs any more.`,
        )
      // Started again on the same version: the draft is the one that survives a restart, never a second copy of it.
      if (draft !== undefined && draft.base === base) return yield* draftAnswer(input.plugin, directory, draft.base, version)
      // What the draft starts from is read before the draft is touched: a fetch that fails, a file that does not match
      // the index or an address that does not answer leaves the draft exactly as it was, and a first try leaves no
      // folder behind at all.
      const kept = yield* Effect.scoped(
        Effect.gen(function* () {
          const from =
            source.kind === 'installed'
              ? contentRoot(input.plugin, source.entry)
              : source.kind === 'folder'
                ? source.folder
                : yield* Effect.gen(function* () {
                    const staging = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-builtin-source-' })
                    yield* fetchBuiltinSource({
                      plugin: input.plugin,
                      entry: source.entry,
                      url: options.builtinSource?.url ?? sourceRawUrlPattern,
                      into: staging,
                    }).pipe(
                      Effect.provide(FetchHttpClient.layer),
                      Effect.mapError(error => Store.failed(error.message, error.hint)),
                    )

                    return staging
                  })
          // Another version runs: what was changed in the draft moves beside it, so nobody's edits are thrown away.
          const aside = draft !== undefined && (yield* fs.exists(files)) ? yield* asideFolder(directory, draft.base) : undefined
          if (aside !== undefined) yield* fs.rename(files, aside)
          yield* fs.makeDirectory(files, { recursive: true })
          yield* Store.copyTree({
            from,
            to: files,
            // A built-in's folder holds a build and its dependencies: a draft starts from the source a person edits.
            skip: source.kind === 'folder' ? draftSourceSkip : undefined,
          })
          yield* Store.writeJson(path.join(directory, 'draft.json'), { plugin: input.plugin, base, createdAt: yield* Clock.currentTimeMillis })

          return aside
        }),
      )

      return yield* draftAnswer(input.plugin, directory, base, version, kept)
    }).pipe(Store.orFail('Check that the draft folder is writable, and that the files of the plugin can be read.'))

  /** The end of a test run's output, which is what says why a draft's tests are red. */
  const testTail = 1200

  /**
   * Why a draft's tests are red: each test vitest says failed, by name, and then the end of the run. The names come first
   * because a test that fails inside an effect prints a stack longer than any tail, so its name would otherwise be the
   * part the refusal leaves out.
   */
  const testFailure = (run: TestRun) => {
    const named = run.failed.map(name => `failed: ${name}\n`).join('')
    const tail = run.result.output.length > testTail ? `…${run.result.output.slice(-testTail)}` : run.result.output

    return `${named}${tail}`
  }

  /**
   * The package a built-in's draft holds, read the way the boot reads the copy its record names (`builtin-overrides.ts`
   * `copyIn`): the manifest it declares, which says what its rights and its dependencies add to the built-in's own, and
   * the entry file the boot imports in place of the built-in's package. A folder that is not that built-in's package is
   * answered with the refusal the apply gives, so a draft nobody can run never becomes the copy that runs.
   */
  const builtinDraftPackage = (id: string, files: string) =>
    Effect.gen(function* () {
      const read = yield* PluginSources.packageDirectory(files)
      if (Option.isNone(read))
        return {
          problem: {
            reason: `the draft of ${id} in ${files} holds no plugin package (no package.json, no notrecode.plugin.json), so nothing changed`,
            hint: `Start the draft again (\`notre plugins edit start ${id}\`) and leave its package.json in place: the boot reads the copy's package to find the entry it loads.`,
          },
        }
      if ('problem' in read.value)
        return { problem: { reason: `the draft of ${id} in ${files} could not be read: ${read.value.problem}`, hint: read.value.hint } }
      if (read.value.id !== id)
        return {
          problem: {
            reason: `the draft is ${read.value.id}, not ${id}`,
            hint: `Set the copy's package back to ${id} (its package.json's "notrecode.id"), or start a draft of the plugin you meant to change.`,
          },
        }
      if (read.value.entryPath === undefined)
        return {
          problem: {
            reason: `the draft of ${id} in ${files} declares no builtin entry for its package.json exports to name, so the boot could not load it`,
            hint: `Keep the "exports" of ${id}'s package.json (it names the ./builtin entry), or start the draft again (\`notre plugins edit start ${id}\`).`,
          },
        }

      return { package: read.value }
    })

  /**
   * What a draft of a built-in asks for that the built-in itself does not have: the rights its manifest declares and the
   * plugin dependencies it adds, in the words a person reads on the card. Empty when it adds nothing, and when the folder
   * holds no copy of that built-in's package (the apply refuses that, in its own words).
   */
  const builtinDraftAdditions = (known: Known, files: string) =>
    Effect.gen(function* () {
      const copy = yield* builtinDraftPackage(known.id, files)
      if ('problem' in copy) return []
      const rights = Grants.missingOf(Grants.requestedOf(copy.package.manifest), Grants.merge(Grants.requestedOf(known.manifest)))
      const carried = new Set(requiredPlugins(known.manifest).map(each => each.id))

      return [
        ...rights,
        ...requiredPlugins(copy.package.manifest)
          .map(each => each.id)
          .filter(id => !carried.has(id))
          .map(id => `the plugin ${id}`),
      ]
    })

  /**
   * What a person does to run what an apply or an undo of a built-in left: a built-in cannot be swapped while it serves
   * (the boot composes the catalog once), so the record is read by the next start. `notre serve --restart` takes the port
   * over, and the Update NOTREcode panel's Restart server does the same from a page.
   */
  const restartFor = (id: string, what: string) =>
    `${id} ${what} from the next start: restart NOTREcode (\`notre serve --restart\`, or Restart server in Update NOTREcode).`

  /**
   * The copy of a built-in's draft that runs, kept in the installation's own data beside `plugin-edits/`: every file of
   * the draft is written into a temporary folder, whose own hash must be the one the apply checked before that folder is
   * renamed to the name that hash gives, so a start reads a whole copy and exactly the tree that was tested. The draft
   * itself is left alone — it is what a person goes on editing — and a later edit of it changes nothing this installation
   * runs until an apply records another copy. A folder of that name that already holds exactly this content is that same
   * copy, and is not written again. Nothing is renamed over the copy that runs now until this one is proven to be it, and
   * the temporary folder goes away however this ends.
   */
  /**
   * The tree a copy holds has to be the one it was named by — the tree an apply hashed and tested, or the merge a person
   * read — so a folder that changed while it was copied is refused before anything is recorded or put live.
   */
  const sameTree = (input: {
    readonly copied: string
    readonly expected: string
    readonly problem: (copied: string) => { readonly message: string; readonly hint: string }
  }) =>
    Effect.gen(function* () {
      if (input.copied === input.expected) return
      const { message, hint } = input.problem(input.copied)
      return yield* Store.failed(message, hint)
    })

  const keepBuiltinCopy = (options: { readonly id: string; readonly files: string; readonly integrity: string }) =>
    Effect.gen(function* () {
      const target = path.join(control.home, 'plugin-builtins', options.id, Store.contentDirectory(options.integrity))
      if (yield* matches(target, options.integrity)) return target
      const directory = path.dirname(target)
      yield* fs.makeDirectory(directory, { recursive: true })
      const staged = yield* fs.makeTempDirectory({ directory })
      const kept = Effect.gen(function* () {
        yield* Store.copyTree({ from: options.files, to: staged, skip: draftSourceSkip })
        // What the copy holds is what runs, so it has to be the tree the apply hashed and tested: a draft that changed
        // while it was being copied records nothing, and the folder the record names now is left as it is.
        yield* sameTree({
          copied: yield* Store.contentHash(staged, draftSourceSkip),
          expected: options.integrity,
          problem: () => ({
            message: `the files of the draft of ${options.id} changed while they were being copied, so nothing was recorded and ${options.id} runs what it did`,
            hint: `Apply the change again once ${options.files} stops changing: an apply keeps the tree it hashed and tested, and the draft stays yours to edit.`,
          }),
        })
        // A folder of that name that is not this content cannot be what a record should name: this copy replaces it whole.
        yield* fs.remove(target, { recursive: true, force: true })
        yield* fs.rename(staged, target)

        return target
      })

      return yield* kept.pipe(
        Effect.onExit(exit => (Exit.isSuccess(exit) ? Effect.void : fs.remove(staged, { recursive: true, force: true }).pipe(Effect.ignore))),
      )
    })

  /**
   * `plugins.edit.apply` for a built-in plugin: a copy of the draft becomes the one this installation runs from its next
   * start, kept under `<home>/plugin-builtins/<id>/` and written into the record the boot reads (`writeBuiltinEdit`). A
   * person must have asked, the draft must be that built-in's own package and start from the files this installation
   * carries now, and its own tests must pass. The files are hashed before those tests run and again when the copy is
   * kept, so a draft that changed meanwhile records nothing. What the copy adds in rights or dependencies is what the
   * person was asked about (`mayEditApply`): the entry keeps the built-in's own manifest, so a change to one grants no
   * right the built-in does not have.
   */
  const applyBuiltinEdit = (input: {
    readonly known: Known
    readonly request: EditRequest
    readonly directory?: string | undefined
    readonly summary: string
    readonly grant?: ReadonlyArray<string> | undefined
  }) =>
    Effect.gen(function* () {
      const id = input.known.id
      const directory = draftRoot(id, input.directory)
      const files = path.join(directory, 'files')
      // A built-in runs with its own manifest and rights, so nothing a caller names is granted: saying so beats a grant
      // that quietly adds nothing, and nobody is asked for a right this installation cannot give.
      const granted = Grants.merge(input.grant)
      if (granted.length > 0)
        return yield* Store.failed(
          `${id} is a built-in: its copy runs with the built-in's own rights, so a grant adds nothing`,
          `Leave \`grant\` out. Rights of its own need a plugin of your own: \`notre plugins install <its source>\`, and change that instead.`,
        )
      // A person asked: an agent's word for it is not enough, so the request is read from the thread itself.
      yield* personRequest(input.request)
      const draft = Option.getOrUndefined(yield* draftIn(directory))
      if (draft === undefined || draft.plugin !== id)
        return yield* Store.failed(
          `${directory} holds no draft of ${id}`,
          `Start one first: \`notre plugins edit start ${id}\`, then edit the files under ${files}.`,
        )
      // The copy would run over files nobody looked at: the draft starts again from what this installation carries now.
      const source = Option.getOrUndefined(yield* builtinPackage(id))
      const base = source === undefined ? draft.base : yield* Store.contentHash(source.directory, draftSourceSkip)
      if (base !== draft.base)
        return yield* Store.failed(
          `the files this installation carries of ${id} changed since this draft started: run plugins.edit.start again`,
          `\`notre plugins edit start ${id}\` copies them into ${directory} and moves the files you changed beside it (named in \`kept\`), so nothing is lost: apply the change again against what it carries now.`,
        )
      const copy = yield* builtinDraftPackage(id, files)
      if ('problem' in copy) return yield* Store.failed(copy.problem.reason, copy.problem.hint)
      // What the draft held when its tests started: the copy this installation keeps is exactly the tree that passed.
      const tested = yield* Store.contentHash(files, draftSourceSkip)
      if (yield* fs.exists(path.join(files, 'test'))) {
        // A draft's own tests decide, as they do for an installed plugin: red never goes live.
        const tests = Option.getOrNull(yield* runTests({ directory: files, timeout: '4 minutes' }))
        if (tests !== null && !tests.result.passed)
          return yield* Store.failed(
            `the draft of ${id} fails its own tests (exit ${tests.result.exitCode}), so nothing changed and ${id} runs what it did`,
            `${testFailure(tests)}\nFix the draft under ${files} and apply it again.`,
          )
      }
      const applied = yield* Store.contentHash(files, draftSourceSkip)
      if (applied !== tested)
        return yield* Store.failed(
          `the files of the draft of ${id} changed while its tests ran, so nothing was recorded and ${id} runs what it did`,
          `Apply it again once ${files} stops changing: \`notre plugins edit apply ${id}\` keeps a copy of the files it checked, and the draft stays yours to edit.`,
        )
      const kept = yield* keepBuiltinCopy({ id, files, integrity: applied })
      const written = yield* writeBuiltinEdit({ home: control.home, plugin: id, directory: kept, base: draft.base })
      if (written.problem !== null) return yield* Store.failed(written.problem.reason, written.problem.hint)

      return {
        plugin: id,
        from: base,
        to: applied,
        summary: input.summary,
        next: restartFor(id, 'runs the copy'),
      }
    })

  /**
   * The step's version still runs: read again right before the write, because a change another call made while this one
   * ran is not this step's to overwrite. A plugin whose entry is gone counts as moved, and nothing is written back.
   */
  const stillRunning = (input: { readonly plugin: string; readonly entry: LockEntry; readonly message: string; readonly hint: string }) =>
    Effect.gen(function* () {
      const now = (yield* Store.readLock(lockFile)).plugins[input.plugin]
      if (now !== undefined && Store.entryText(now) === Store.entryText(input.entry)) return
      return yield* Store.failed(input.message, input.hint)
    })

  /**
   * `plugins.edit.apply`: the draft becomes the version that runs. The request must be a message a person wrote in that
   * thread, the draft must start from the version that runs, its manifest must be the same plugin, its permissions and its
   * own tests must hold; then it goes live make before break, so a failed load leaves the previous version serving. The
   * change is recorded with the person's words, which an update reads to know what they wanted. A built-in plugin's draft
   * is written into the installation's record instead: it runs from the next start, and the answer names that restart.
   */
  const editApply = (input: {
    readonly plugin: string
    readonly directory?: string | undefined
    readonly request: EditRequest
    readonly summary: string
    readonly grant?: ReadonlyArray<string> | undefined
  }) =>
    Effect.gen(function* () {
      const collected = yield* collect
      const known = yield* find(collected, input.plugin)
      if (known.kind === 'builtin')
        return yield* applyBuiltinEdit({ known, request: input.request, directory: input.directory, summary: input.summary, grant: input.grant })
      const directory = draftRoot(input.plugin, input.directory)
      const files = path.join(directory, 'files')
      const entry = yield* installedEntry(known)
      // A person asked: an agent's word for it is not enough, so the request is read from the thread itself.
      const request = yield* personRequest(input.request)
      // Wider rights are a person's to give, never a field an agent fills in: a call that adds one is refused whatever
      // channel it came through, so nothing is ever granted from the input an agent wrote.
      const added = Grants.missingOf(Grants.merge(input.grant), Grants.merge(entry.grant))
      if (added.length > 0 && !(yield* callerIsPerson)) return yield* Store.widerGrant(input.plugin, added)
      const draft = Option.getOrUndefined(yield* draftIn(directory))
      if (draft === undefined || draft.plugin !== input.plugin)
        return yield* Store.failed(
          `${directory} holds no draft of ${input.plugin}`,
          `Start one first: \`notre plugins edit start ${input.plugin}\`, then edit the files under ${files}.`,
        )
      // The draft would go live over a version nobody looked at: it starts again from what runs now.
      const stale = {
        message: 'another change went live since this draft started: run plugins.edit.start again',
        hint: `\`notre plugins edit start ${input.plugin}\` copies the version that runs into ${directory} and moves the files you changed beside it (\`${path.basename(directory)}.<old base>\`, named in \`kept\`), so nothing is lost: apply the change again against what runs now.`,
      }
      if (draft.base !== entry.integrity) return yield* Store.failed(stale.message, stale.hint)
      const record = yield* readEdits(editsFile(input.plugin))
      const staged = yield* stage({ source: { _tag: 'Local', path: files }, retry: `notre plugins edit apply ${input.plugin}` })
      if (staged.manifest.id !== input.plugin)
        return yield* Store.failed(
          `the draft is ${staged.manifest.id}, not ${input.plugin}`,
          `Set the "id" in ${path.join(files, 'notrecode.plugin.json')} back to ${input.plugin}, or start a draft of the plugin you meant to change.`,
        )
      // The person asked once: a permission the draft adds is shown here, and nothing is loaded until they grant it.
      const granted = Grants.merge(entry.grant, input.grant)
      yield* checkGrant({ id: input.plugin, manifest: staged.manifest, granted, retry: `notre plugins edit apply ${input.plugin}` })
      if (yield* fs.exists(path.join(files, 'test'))) {
        // A draft's own tests decide, as `plugins.create` runs them: red never goes live.
        const tests = Option.getOrNull(yield* runTests({ directory: files, timeout: '4 minutes' }))
        if (tests !== null && !tests.result.passed)
          return yield* Store.failed(
            `the draft of ${input.plugin} fails its own tests (exit ${tests.result.exitCode}), so nothing changed and the version that runs is untouched`,
            `${testFailure(tests)}\nFix the draft under ${files} and apply it again.`,
          )
      }
      // Nothing else went live while this step ran: the entry it writes must not be built from one that no longer runs.
      yield* stillRunning({ plugin: input.plugin, entry, ...stale })
      const next: LockEntry = {
        ...entry,
        integrity: staged.entry.integrity,
        version: staged.manifest.version ?? entry.version,
        grant: granted,
        // The author's tree the change started from: the first edit records it, a later one keeps it.
        edited: { original: entry.edited?.original ?? entry.integrity },
      }
      const result = yield* applyContent([{ id: input.plugin, entry: next, ready: staged.ready }], [])
      // The author's entry as it was before the first change: undo to the original writes it back, without `edited`. A
      // plugin that runs the author's version again (an undo, then an update or a sync) records the version that runs now,
      // so `original` is never a version nobody has run since.
      const { edited: _dropped, ...author } = entry
      const kept = yield* appendEdit({
        file: editsFile(input.plugin),
        id: input.plugin,
        original: entry.edited === undefined ? author : (record?.original ?? { ...author, integrity: entry.edited.original }),
        version: { integrity: next.integrity, words: request.words, summary: input.summary, previous: entry.integrity },
      })

      return {
        plugin: input.plugin,
        from: entry.integrity,
        to: next.integrity,
        version: kept.versions.length,
        generation: changeOf(result.info),
        summary: input.summary,
      }
    }).pipe(Effect.scoped)

  /**
   * The question an agent's change is put to a person for when the request cannot be read: the same card as a readable
   * one, saying that the words could not be read instead of quoting them.
   */
  const unreadRequest = (input: { readonly plugin: string; readonly request: EditRequest }) =>
    Verdict.ask(
      `An agent applies a change to the plugin ${input.plugin}, from a message it says a person wrote in thread ${input.request.thread} (#${input.request.seq}), but what that message says could not be read here. Read thread ${input.request.thread} yourself: if that is not what you asked for, answer no and nothing changes.`,
    )

  /**
   * What `plugins.edit.apply` would ask a person for, before it is asked: an agent's change is that person's to allow, so
   * the card quotes what they wrote and names the plugin, and their no leaves everything as it was. A person's own call
   * runs; a wider `grant` is refused by the apply itself (nobody is asked a yes for a change that cannot happen); and an
   * installation in full access asks nobody, as it asks nobody for any other write.
   *
   * A built-in plugin takes the same order as an installed one: the person's own call runs, full access asks nobody, and
   * anything else is put to them, the card quoting their words and naming what the copy adds when it adds a right or a
   * plugin dependency the built-in does not have. A grant is refused by the apply itself, whoever calls, so it reaches
   * that refusal instead of a question.
   *
   * A request that cannot be read is put to the person all the same (`unreadRequest`), and so is a read that fails before
   * it: the apply reads the thread again a moment later, so a read that failed once — older messages still being added,
   * the person's message arriving in between — would otherwise run the change with nobody asked.
   */
  const mayEditApply = (input: {
    readonly plugin: string
    readonly directory?: string | undefined
    readonly request: EditRequest
    readonly grant?: ReadonlyArray<string> | undefined
  }) =>
    Effect.gen(function* () {
      if (yield* callerIsPerson) return Verdict.allow
      const { participant } = yield* CurrentInvocation
      const known = yield* find(yield* collect, input.plugin)
      if (known.kind === 'builtin') {
        // A grant is no right to hand over: it is refused by the apply itself, whoever calls, so nothing is asked about it.
        if (Grants.merge(input.grant).length > 0) return Verdict.allow
        const additions = yield* builtinDraftAdditions(known, path.join(draftRoot(input.plugin, input.directory), 'files'))
        if (!fromOutside(participant) && ApprovalModes.isFullAccess(yield* effectiveMode('approvals.getMode'))) return Verdict.allow
        const asked = Option.getOrUndefined(yield* personRequest(input.request).pipe(Effect.option))
        if (asked === undefined) return unreadRequest(input)
        const quoted = asked.words === null ? 'a message with no words in it' : `“${asked.words}”`
        const adds =
          additions.length === 0 ? '' : ` Its copy adds ${additions.join(', ')}, which ${input.plugin} does not have, and a built-in keeps its own rights.`

        return Verdict.ask(
          `An agent applies a change to the built-in plugin ${input.plugin}, from what a person wrote in thread ${asked.thread} (#${asked.seq}): ${quoted}.${adds} If that is not what you asked for, answer no and nothing changes.`,
        )
      }
      const entry = yield* installedEntry(known)
      if (Grants.missingOf(Grants.merge(input.grant), Grants.merge(entry.grant)).length > 0) return Verdict.allow
      if (!fromOutside(participant) && ApprovalModes.isFullAccess(yield* effectiveMode('approvals.getMode'))) return Verdict.allow
      // The words are the person's, read from the thread: a request that cannot be read is put to them, never allowed.
      const asked = Option.getOrUndefined(yield* personRequest(input.request).pipe(Effect.option))
      if (asked === undefined) return unreadRequest(input)
      const quoted = asked.words === null ? 'a message with no words in it' : `“${asked.words}”`

      return Verdict.ask(
        `An agent applies a change to the plugin ${input.plugin}, from what a person wrote in thread ${asked.thread} (#${asked.seq}): ${quoted}. If that is not what you asked for, answer no and nothing changes.`,
      )
    }).pipe(Effect.catch(() => Effect.succeed(unreadRequest(input))))

  /** The `LockEntry` of a version the record names: the author's from the record, an edited one from the entries beside the shim. */
  const versionEntry = (id: string, integrity: string, original: LockEntry) =>
    Effect.gen(function* () {
      if (integrity === original.integrity) return original
      const recorded = (yield* Store.readEntries(entriesFile(id)))[integrity]
      if (recorded === undefined || !(yield* fs.exists(contentRoot(id, recorded))))
        return yield* Store.failed(
          `${id} has no copy of the version ${integrity} to put back`,
          `Its folder is gone; go back further with \`notre plugins edit undo ${id} --to original\`, or change the plugin again (\`notre plugins edit start ${id}\`).`,
        )

      return recorded
    })

  /**
   * `plugins.edit.undo`: put back a version this installation changed, from the copy the manager keeps, without a fetch.
   * One plugin moves: the lock entry and the shim it writes are that plugin's, one generation, so a second plugin changed
   * in between keeps its change. The undo is recorded as a change of its own, so it can be undone too.
   *
   * A built-in plugin's record holds one copy and numbers nothing, so an undo drops that entry: the built-in runs the
   * version this build ships from the next start, and the answer names that restart.
   */
  const editUndo = (input: { readonly plugin: string; readonly to?: 'previous' | 'original' | number | undefined }) =>
    Effect.gen(function* () {
      const collected = yield* collect
      const known = yield* find(collected, input.plugin)
      if (known.kind === 'builtin') {
        if (typeof input.to === 'number')
          return yield* Store.failed(
            `${input.plugin} keeps no numbered changes to go back to: a built-in's record holds one copy`,
            `Undo drops it: \`notre plugins edit undo ${input.plugin}\`, and ${input.plugin} runs the version notrecode ships from the next start.`,
          )
        const dropped = yield* dropBuiltinEdit({ home: control.home, plugin: input.plugin })
        if (dropped.problem !== null) return yield* Store.failed(dropped.problem.reason, dropped.problem.hint)
        const copy = dropped.entry
        if (copy === null)
          return yield* Store.failed(
            `${input.plugin} runs the version notrecode ships: nothing to undo`,
            `A built-in's copy is dropped after it went live: \`notre plugins edit apply ${input.plugin}\` records the draft's copy, and this undo drops it.`,
          )
        const source = Option.getOrUndefined(yield* builtinPackage(input.plugin))

        return {
          plugin: input.plugin,
          from: yield* Store.contentHash(copy.directory, draftSourceSkip).pipe(Effect.orElseSucceed(() => copy.base)),
          // What the built-in itself holds now, else the files the copy started from: its package may not be on this machine.
          to: source === undefined ? copy.base : yield* Store.contentHash(source.directory, draftSourceSkip),
          next: restartFor(input.plugin, 'runs the version notrecode ships'),
        }
      }
      const { entry } = yield* draftable(input.plugin, collected)
      const record = yield* readEdits(editsFile(input.plugin))
      if (record === undefined || record.versions.length === 0)
        return yield* Store.failed(
          `${input.plugin} runs the version you installed: nothing to undo`,
          `A change is undone after it went live (\`notre plugins edit apply\`); \`notre plugins revert\` puts back an earlier plugin file instead.`,
        )
      // The change being undone is the one that runs, else the newest: `findLast`, so a version that came back twice is read
      // at the last time it went live.
      const undone = record.versions.findLast(version => version.integrity === entry.integrity) ?? record.versions.at(-1)
      const asked = input.to ?? 'previous'
      // The change before the one that runs is the version that change was made from (`versions[].previous`), which is the
      // author's new version when an update came between: never the one an earlier change started from.
      const before = undone === undefined ? undefined : ({ integrity: undone.previous } as const)
      const numbered = typeof asked === 'number' ? record.versions[asked - 1] : asked === 'previous' ? before : undefined
      if (typeof asked === 'number' && numbered === undefined)
        return yield* Store.failed(
          `${input.plugin} has no change ${asked}`,
          `It has ${record.versions.length === 1 ? '1 change' : `${record.versions.length} changes`}: pass a number from 1 to ${record.versions.length}, \`previous\` or \`original\`.`,
        )
      const integrity = asked === 'original' || numbered === undefined ? record.original.integrity : numbered.integrity
      if (integrity === entry.integrity)
        return yield* Store.failed(
          `${input.plugin} already runs the version you asked for`,
          'Ask for another version, or change the plugin again with `notre plugins edit start` and `notre plugins edit apply`.',
        )
      const target = yield* versionEntry(input.plugin, integrity, record.original)
      const result = yield* applyContent([{ id: input.plugin, entry: target, ready: undefined }], [])
      const after = yield* appendEdit({
        file: editsFile(input.plugin),
        id: input.plugin,
        original: record.original,
        version: { integrity: target.integrity, words: null, summary: `Undo: ${undone?.summary ?? 'the previous version'}`, previous: entry.integrity },
      })

      return {
        plugin: input.plugin,
        from: entry.integrity,
        to: target.integrity,
        version: after.versions.length,
        generation: changeOf(result.info),
      }
    }).pipe(Effect.scoped)

  /**
   * The author's entry whose tree the change started from (`edited.original`): the entry that version had when it was
   * placed here, else the record's own, so its source can fetch it again on a machine that lost the copy.
   */
  const originalEntry = (id: string, integrity: string) =>
    Effect.gen(function* () {
      const recorded = (yield* Store.readEntries(entriesFile(id)))[integrity]
      if (recorded !== undefined) return recorded
      const record = yield* readEdits(editsFile(id))
      if (record !== undefined && record.original.integrity === integrity) return record.original

      return undefined
    })

  /**
   * Where a merge of one author's version is kept, keyed by that version's hash: beside the versions `plugins.sync`
   * offers, never inside `plugins/<id>/`, and outside discovery and every cleanup.
   */
  const incomingFolder = (id: string) => path.join(control.home, 'plugin-updates', id, 'incoming')

  /**
   * What the read recorded about the merge it stored: beside the tree, never in it, because that folder is what goes live
   * and a file nobody wrote has no business among the plugin's own.
   */
  const storedUpdateFile = (id: string, integrity: string) => path.join(incomingFolder(id), `${integrity}.json`)

  /** The record as this installation writes it: one line, beside the merge, never inside it. */
  const storedUpdateText = Schema.encodeSync(Schema.fromJsonString(StoredUpdate))

  /** Writes one merge's record, creating the folder that holds it (`plugin-updates/<id>/incoming/`). */
  const writeStoredUpdate = (input: { readonly file: string; readonly record: StoredUpdate }) =>
    Effect.gen(function* () {
      yield* fs.makeDirectory(path.dirname(input.file), { recursive: true })
      yield* fs.writeFileString(input.file, `${storedUpdateText(input.record)}\n`)
    })

  /** The record of one stored merge, when this installation read that version: `undefined` when it did not. */
  const readStoredUpdate = (file: string) =>
    Effect.gen(function* () {
      if (!(yield* fs.exists(file))) return undefined

      return Option.getOrUndefined(Option.flatMap(yield* Store.readJsonObject(file), read => Schema.decodeUnknownOption(StoredUpdate)(read)))
    })

  /**
   * One folder or record file moved from the name it was built under to the one it is read by. A sibling read may have
   * moved its own in between, so the move is tried again rather than failing the answer.
   */
  const moveIntoPlace = (input: { readonly from: string; readonly to: string }) =>
    Effect.gen(function* () {
      let settled = false
      for (let attempt = 0; attempt < 3 && !settled; attempt += 1) {
        yield* fs.remove(input.to, { recursive: true, force: true })
        settled = Option.isSome(yield* fs.rename(input.from, input.to).pipe(Effect.option))
      }

      return settled
    })

  /**
   * A merge this installation stored, with the folder its tree is in: what a later step binds to, and the record of what
   * the read agreed to.
   */
  interface StoredMerge {
    readonly root: string
    readonly stored: StoredUpdate
  }

  /**
   * The merge one hash names, when this installation stored it for that plugin: the name is looked up in the listing of
   * what is kept under `plugin-updates/<id>/incoming/`, so the tree and its record are always the ones written there, and
   * the record has to be this plugin's for this version. A hash that names a path, a version nothing was kept under, the
   * record of another plugin, or the record of a version other than the one its folder is named by has no answer here.
   */
  const storedMerge = (input: { readonly plugin: string; readonly integrity: string }) =>
    Effect.gen(function* () {
      const folder = incomingFolder(input.plugin)
      const listed = yield* fs.readDirectory(folder).pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))
      // The record sits beside its tree, both named by the version's hash: only a name that is there answers.
      const record = listed.find(name => name === `${input.integrity}.json`)
      if (record === undefined) return Option.none<StoredMerge>()
      const stored = yield* readStoredUpdate(path.join(folder, record))
      if (stored === undefined || stored.plugin !== input.plugin || stored.original.integrity !== input.integrity) return Option.none<StoredMerge>()
      const root = path.join(folder, record.slice(0, -'.json'.length))
      if (!(yield* fs.exists(root))) return Option.none<StoredMerge>()

      return Option.some<StoredMerge>({ root, stored })
    })

  /**
   * `plugins.edit.incoming`: the author's update for a plugin this installation changed, read without running any of it.
   * The newer version comes from the source `plugins.lock.json` records, never from the caller; the merge is kept keyed by
   * its hash so a later step binds to exactly that version; and nothing that runs is touched.
   */
  const editIncoming = (input: { readonly plugin: string }) =>
    Effect.gen(function* () {
      const collected = yield* collect
      const { entry } = yield* draftable(input.plugin, collected)
      const id = input.plugin
      if (entry.edited === undefined)
        return {
          plugin: id,
          status: 'not-edited',
          message: `${id} runs the version you installed: an update is \`notre plugins update ${id}\`, and there is nothing of yours to carry over.`,
          update: null,
        } satisfies PluginIncoming
      const original = yield* originalEntry(id, entry.edited.original)
      if (original === undefined)
        return yield* Store.failed(
          `${id} runs a version you changed, and the author's version it started from is not recorded here`,
          `Go back to the author's version first (\`notre plugins edit undo ${id} --to original\`) and change it again, or install it again from its source.`,
        )
      // The version the change started from: the copy this installation keeps, else the author's source at the pinned
      // commit, verified against the hash the lock recorded.
      const basePresent = yield* matches(contentRoot(id, original), original.integrity)
      const baseRoot = basePresent
        ? contentRoot(id, original)
        : (yield* stage({ source: original.source, pin: original, retry: `notre plugins edit incoming ${id}` })).ready
      const staged = yield* stage({ source: entry.source, retry: `notre plugins edit incoming ${id}` })
      if (staged.manifest.id !== id)
        return yield* Store.failed(
          `Expected ${id}, found ${staged.manifest.id}.`,
          `Check that the source plugins.lock.json records for ${id} still holds ${id}, then \`notre plugins sync\` it.`,
        )
      const version = staged.manifest.version ?? staged.entry.version
      const upToDate = (why: string) => ({ plugin: id, status: 'up-to-date', message: why, update: null }) satisfies PluginIncoming
      if (staged.entry.integrity === entry.integrity)
        return upToDate(`The author published nothing newer: ${id} still runs the newest version, which you changed.`)
      if (staged.entry.integrity === original.integrity)
        return upToDate(`The author published nothing since you changed ${id}: version ${version} is still the newest.`)
      const runningManifest = yield* installedManifest(id, entry)
      const base = yield* Incoming.readTree(baseRoot)
      const edited = yield* Incoming.readTree(contentRoot(id, entry))
      const author = yield* Incoming.readTree(staged.ready)
      const merged = Incoming.mergeTrees({ base, edited, author })
      // The merge nobody has agreed to yet: kept where discovery and every cleanup leave it, keyed by the exact version.
      const kept = path.join(incomingFolder(id), staged.entry.integrity)
      const record = storedUpdateFile(id, staged.entry.integrity)
      // Two reads can answer the same version at once: each builds its merge and its record under names of its own and
      // moves them into place, so no reader finds half of one, and the read that finishes last leaves a whole pair.
      // Whatever way this read leaves before the move, what it built is removed with it, a write that stopped halfway
      // included.
      const pending = `${kept}.${WallClock.randomId()}`
      const pendingRecord = `${record}.${WallClock.randomId()}`
      yield* Effect.gen(function* () {
        yield* Incoming.writeTree({ tree: merged.files, root: pending })
        // What a later step binds to, recorded beside the tree: the version, the author's own entry, the author's version
        // the change started from, the hash of what was written, and each disagreement left. The hash is what tells a
        // merge whose files changed since it was read from the one a person agreed to.
        yield* writeStoredUpdate({
          file: pendingRecord,
          record: {
            plugin: id,
            version,
            base: original.integrity,
            edit: entry.integrity,
            merged: yield* Store.contentHash(pending),
            original: staged.entry,
            conflicts: merged.conflicts,
          },
        })
        const settled = (yield* moveIntoPlace({ from: pending, to: kept })) && (yield* moveIntoPlace({ from: pendingRecord, to: record }))
        if (settled) return
        return yield* Store.failed(
          `another read wrote the author's update ${version} of ${id} at the same moment, so nothing was stored`,
          `Read it again (\`notre plugins edit incoming ${id}\`), which merges the author's version with the one that runs now.`,
        )
      }).pipe(
        Effect.onError(() =>
          fs.remove(pending, { recursive: true, force: true }).pipe(Effect.andThen(fs.remove(pendingRecord, { recursive: true, force: true })), Effect.ignore),
        ),
      )
      const running = requiredPlugins(runningManifest)
      const dependencies = requiredPlugins(staged.manifest).filter(each => !running.some(other => other.id === each.id))
      const coming = merged.rows.filter(row => row.status !== 'kept-as-edited').length

      return {
        plugin: id,
        status: 'available',
        message:
          merged.conflicts.length === 0
            ? `The author published version ${version} of ${id}: ${coming} file${coming === 1 ? '' : 's'} come in and nothing disagrees.`
            : `The author published version ${version} of ${id}: ${merged.conflicts.length} disagreement${merged.conflicts.length === 1 ? '' : 's'} wait for you, and nothing has changed yet.`,
        update: {
          version,
          integrity: staged.entry.integrity,
          base: original.integrity,
          notes: Incoming.notesOf(author),
          // The same tokens `checkGrant` would refuse when the update goes live, so the answer never disagrees with it.
          rights: Grants.missingOf(Grants.requestedOf(staged.manifest), Grants.merge(entry.grant)),
          dependencies: dependencies.map(each => ({ id: each.id, version: each.range ?? null })),
          size: Incoming.sizeOf({ base, author }),
          files: merged.rows,
          conflicts: merged.conflicts,
          flagged: staged.flagged,
          kept,
        },
      } satisfies PluginIncoming
    }).pipe(Effect.scoped)

  /**
   * The version and each permission, in the words the card and the notice both use: one place, so the two never disagree
   * about what a yes covers.
   */
  const integrateWords = (input: { readonly plugin: string; readonly version: string | null; readonly rights: ReadonlyArray<string> }) => ({
    named: input.version === null ? `the author's update for ${input.plugin}` : `version ${input.version} of ${input.plugin}`,
    asking: input.rights.length === 0 ? 'no permission beyond what this installation grants' : input.rights.join(', '),
  })

  /**
   * One step belongs to a person: the author's update goes live, with the permissions it asks for. A fixed sentence cannot
   * name the version or those permissions, so the card that asks and the notice an agent's own step sends the owner both
   * quote this.
   */
  const integrateStep = (input: { readonly plugin: string; readonly version: string | null; readonly rights: ReadonlyArray<string> }) => {
    const { named, asking } = integrateWords(input)

    return {
      operation: 'plugins.edit.integrate',
      step: `bring ${named} in, which asks for ${asking}`,
      undo: `notre plugins edit undo ${input.plugin}`,
    }
  }

  /**
   * The merge a hash names, as a card and a notice word it: the step, the version and each permission it asks for beyond
   * what this installation grants, and the hash of the tree that would go live. None when no read of this plugin stored
   * that merge, or when the manifest it holds cannot be read: a card that cannot name what it covers asks nobody.
   */
  interface StoredStep {
    readonly step: ReturnType<typeof integrateStep>
    readonly version: string | null
    readonly rights: ReadonlyArray<string>
    readonly merged: string
  }

  const storedStep = (input: { readonly plugin: string; readonly integrity: string }) =>
    Effect.gen(function* () {
      const { entry } = yield* draftable(input.plugin, yield* collect)
      const found = yield* storedMerge(input)
      if (Option.isNone(found)) return Option.none<StoredStep>()
      const manifest = yield* Sources.readManifest(found.value.root).pipe(Effect.option)
      if (Option.isNone(manifest)) return Option.none<StoredStep>()
      // The permissions are read off the manifest the merge holds, the same tokens `checkGrant` refuses when it goes live.
      const rights = Grants.missingOf(Grants.requestedOf(manifest.value), Grants.merge(entry.grant))
      const version = found.value.stored.version

      return Option.some({ step: integrateStep({ plugin: input.plugin, version, rights }), version, rights, merged: found.value.stored.merged })
    })

  /** What a take with nothing stored is answered with: the read that stores the merge a yes could cover. */
  const readTheUpdate = (plugin: string) =>
    `Read the author's update first (\`notre plugins edit incoming ${plugin}\`), then take the hash it answers: a take puts live only a merge that read stored, and nothing was changed.`

  /**
   * What `plugins.edit.integrate` puts to a person, before it is asked: an agent may bring the author's update in only
   * when it is the owner's own agent in full access, which `PersonGate` decides. Everyone else's call is that person's to
   * answer, on a card naming the version and each permission the update asks for; a person's own call runs.
   *
   * The card carries the merge, its version and its permissions as the change, so a yes covers exactly those: another
   * merge, or another set of permissions, is another question. With nothing stored to take — no merge for that hash, or a
   * manifest that cannot be read — nobody is asked, because the guard cannot name what a yes would cover: the answer is
   * the read to run instead.
   */
  const mayIntegrate = (input: { readonly plugin: string; readonly integrity: string }) =>
    Effect.gen(function* () {
      const stored = yield* Effect.orElseSucceed(storedStep(input), () => Option.none<StoredStep>())
      // Nothing stored, so a card could not name what a yes covers: a person's own call runs (the take refuses a hash
      // nobody read in its own words) and an agent's call is answered with the read instead of a card.
      if (Option.isNone(stored)) return (yield* PersonGate.decides) === 'person' ? Verdict.allow : Verdict.deny(readTheUpdate(input.plugin))
      if (yield* PersonGate.allows(stored.value.step)) return Verdict.allow
      const { version, rights, merged } = stored.value
      const { named, asking } = integrateWords({ plugin: input.plugin, version, rights })

      return Verdict.ask(`An agent wants to ${stored.value.step.step}. If that is not what you asked for, answer no and nothing changes.`, {
        title: `Bring ${named} in`,
        target: `plugins:${input.plugin}:author-update`,
        // What the yes covers: this merge, its version and its permissions. Anything else is asked again.
        stamp: JSON.stringify([merged, version, rights]),
        rows: [
          { label: 'version', now: 'the version you changed', after: version ?? 'the author’s update' },
          { label: 'permissions', now: 'what this installation grants', after: asking },
        ],
        notes: [`It keeps your change, and one command puts the version before it back: \`notre plugins edit undo ${input.plugin}\`.`],
      })
    }).pipe(Effect.catch(() => Effect.succeed(Verdict.deny(readTheUpdate(input.plugin)))))

  /**
   * `plugins.edit.integrate`: the author's update a person agreed to, live. The merge `plugins.edit.incoming` stored is the
   * only version that goes live here — nothing is fetched, and no other version can be named — and every condition that
   * would put something nobody agreed to live is refused with the one step that follows.
   */
  const editIntegrate = (input: { readonly plugin: string; readonly integrity: string }) =>
    Effect.gen(function* () {
      const id = input.plugin
      const collected = yield* collect
      const { entry } = yield* draftable(id, collected)
      if (entry.edited === undefined)
        return yield* Store.failed(
          `${id} runs the version you installed, so there is no author's update of yours to bring in`,
          `An update of a plugin nobody changed is \`notre plugins update ${id}\`.`,
        )
      const found = yield* storedMerge({ plugin: id, integrity: input.integrity })
      if (Option.isNone(found))
        return yield* Store.failed(
          `no read of ${id} kept an author's update with the hash ${input.integrity}`,
          `Read it again (\`notre plugins edit incoming ${id}\`) and pass the hash it answers: a version the author published since that read has another one, and nothing is put live from a hash nobody read.`,
        )
      const kept = found.value.root
      const stored = found.value.stored
      // The files a person agreed to, not the ones that happen to be in that folder now.
      yield* sameTree({
        copied: yield* Store.contentHash(kept),
        expected: stored.merged,
        problem: written => ({
          message: `the merge of the author's update read for ${id} changed since that read (${stored.merged}, now ${written}), so it is not what you read and nothing went live`,
          hint: `Read the author's update again (\`notre plugins edit incoming ${id}\`), then pass the hash it answers.`,
        }),
      })
      const record = yield* readEdits(editsFile(id))
      if (record === undefined)
        return yield* Store.failed(
          `${id} runs a version you changed, and the record of its changes is not here`,
          `Go back to the author's version (\`notre plugins edit undo ${id} --to original\`) and change it again, or install it again from its source.`,
        )
      const answered = { plugin: id, from: entry.integrity, to: entry.integrity, version: stored.version, change: record.versions.length }
      // The same hash again: the merge already runs, so the answer is the same and nothing is written a second time.
      if (entry.integrity === stored.merged) {
        const kernel = yield* Kernel

        return { ...answered, generation: changeOf(yield* kernel.generation) }
      }
      // Another change went live since the read: this merge carries that change across the author's version, not this one.
      const stale = {
        message: `another change to ${id} went live since its author's update was read, so that merge carries a version nobody runs now`,
        hint: `Read the author's update again (\`notre plugins edit incoming ${id}\`), then pass the hash it answers.`,
      }
      if (stored.edit !== entry.integrity) return yield* Store.failed(stale.message, stale.hint)
      if (stored.conflicts.length > 0) {
        const files = [...new Set(stored.conflicts.flatMap(conflict => conflict.paths))]
        return yield* Store.failed(
          `the author's update for ${id} leaves ${stored.conflicts.length === 1 ? 'a disagreement' : `${stored.conflicts.length} disagreements`} (${files.join(', ')}), so nothing went live`,
          `Decide them yourself: \`notre plugins edit start ${id}\` copies the version that runs, put the author's change for ${files.join(', ')} in that draft, then \`notre plugins edit apply ${id}\`. Taking the author's version whole is \`notre plugins edit undo ${id} --to original\`.`,
        )
      }
      const staged = yield* stage({ source: { _tag: 'Local', path: kept }, retry: `notre plugins edit integrate ${id} ${input.integrity}` })
      if (staged.manifest.id !== id)
        return yield* Store.failed(
          `the author's update read for ${id} holds ${staged.manifest.id} instead`,
          `Set the "id" in ${path.join(kept, 'notrecode.plugin.json')} back to ${id}, or read the author's update again (\`notre plugins edit incoming ${id}\`).`,
        )
      // What is copied has to be the merge that was agreed: a folder that changed between the read above and this copy is
      // not the version the person read, whatever the folder holds by the time it is put live.
      yield* sameTree({
        copied: staged.entry.integrity,
        expected: stored.merged,
        problem: copied => ({
          message: `the merge of the author's update read for ${id} changed while it was copied (${stored.merged}, now ${copied}), so it is not what you read and nothing went live`,
          hint: stale.hint,
        }),
      })
      const version = staged.manifest.version ?? stored.version
      // The permissions the update asks for are the step's: a person answering this takes them, and nothing else changes.
      const rights = Grants.missingOf(Grants.requestedOf(staged.manifest), Grants.merge(entry.grant))
      const granted = Grants.merge(entry.grant, rights)
      yield* checkGrant({ id, manifest: staged.manifest, granted, retry: `notre plugins edit integrate ${id} ${input.integrity}` })
      // Nothing else went live while this step ran: the entry it writes must not be built from one that no longer runs.
      yield* stillRunning({ plugin: id, entry, ...stale })
      const next: LockEntry = {
        ...entry,
        integrity: staged.entry.integrity,
        version,
        grant: granted,
        // The author's version this merge was built on is what the change now sits on, so a later read starts there.
        edited: { original: stored.original.integrity },
      }
      // Recorded before it runs: a read after this one fetches the version this change sits on, not the one before it.
      yield* Store.rememberEntry({ file: entriesFile(id), entry: stored.original })
      const result = yield* applyContent([{ id, entry: next, ready: staged.ready }], [])
      const after = yield* appendEdit({
        file: editsFile(id),
        id,
        original: record.original,
        version: { integrity: next.integrity, words: null, summary: `the author's update: version ${version}`, previous: entry.integrity },
      })
      yield* PersonGate.tell(integrateStep({ plugin: id, version, rights }))

      return { ...answered, to: next.integrity, version, change: after.versions.length, generation: changeOf(result.info) }
    }).pipe(Effect.scoped)

  const remove = (input: { readonly id: string }) =>
    Effect.gen(function* () {
      const lock = yield* Store.readLock(lockFile)
      const collected = yield* collect
      const known = collected.known.find(each => each.id === input.id && each.kind === 'installed')
      if (known === undefined || (lock.plugins[input.id] === undefined && collected.config.plugins.installed[input.id] === undefined))
        return yield* new PluginNotFound({
          id: input.id,
          // A built-in answers with what it is and what to do instead: `tracing is not an installed plugin` beside a hint
          // about built-ins read like two different refusals (QA 2026-11-28, 17).
          message: builtinIds.has(input.id) ? `${input.id} is a built-in plugin, so it cannot be removed` : `${input.id} is not an installed plugin`,
          hint: builtinIds.has(input.id)
            ? `Disable it instead: notre plugins disable ${input.id}; \`notre plugins list\` shows it as a builtin.`
            : '`notre plugins list` shows the installed plugins.',
        })
      const dependents = collected.known.filter(other => other.configured && requiredPlugins(other.manifest).some(each => each.id === input.id))
      if (dependents.length > 0)
        return yield* new PluginRequirementsMissing({
          id: input.id,
          missing: dependents.map(other => ({ kind: 'plugin', id: other.id, fix: `disable it first: notre plugins disable ${other.id}` })),
          message: `${dependents.map(other => other.id).join(', ')} require ${input.id}`,
          hint: dependents.map(other => `notre plugins disable ${other.id}`).join('; '),
        })
      const { [input.id]: _removed, ...rest } = lock.plugins
      const extra = [{ file: lockFile, previous: yield* Store.snapshot(lockFile) }]
      yield* Store.writeLock(lockFile, { lockfileVersion: 1, plugins: rest })
      const edits: Array<Edit> = [
        { file: control.files.installation, change: `plugins.installed.${input.id} removed`, update: config => Store.withoutInstalled(config, input.id) },
      ]
      const projectFile = control.files.project
      if (projectFile !== null && (yield* control.projectTrusted) && (yield* fs.exists(projectFile)))
        edits.push({ file: projectFile, change: `plugins.installed.${input.id} removed`, update: config => Store.withoutInstalled(config, input.id) })
      const result = yield* transact({ edits, extra })
      const kept = yield* cleanup(input.id, lock.plugins[input.id])

      return {
        id: input.id,
        files: [
          Store.describeChange(lockFile, `${input.id} removed`),
          Store.describeChange(path.join(pluginsDirectory, input.id), 'deleted'),
          ...kept,
          ...result.files,
        ],
        generation: changeOf(result.info),
      }
    })

  const onboarding = (input: { readonly plugin?: string | undefined; readonly required?: boolean | undefined; readonly own?: boolean | undefined }) =>
    Effect.gen(function* () {
      const collected = yield* collectShared
      const groups: Array<{ readonly plugin: string; readonly steps: ReadonlyArray<OnboardingStep> }> = [
        { plugin: 'harness', steps: harnessSteps.lead },
        ...collected.known.filter(each => statusOf(collected, each) === 'enabled').map(each => ({ plugin: each.id, steps: stepsOf(each) })),
        { plugin: 'harness', steps: harnessSteps.tail },
      ]
      if (input.plugin !== undefined && input.plugin !== 'harness') yield* find(collected, input.plugin)
      // The first run asks only what a new installation can answer; a plugin's own setup asks all of its steps.
      const selected =
        input.plugin === undefined
          ? groups.map(group => ({ ...group, steps: group.steps.filter(step => input.own === true || step.firstRun !== false) }))
          : groups.filter(group => group.plugin === input.plugin)
      const checked = input.required === true ? selected.map(group => ({ ...group, steps: group.steps.filter(step => step.optional !== true) })) : selected
      const state = yield* onboardingShared
      const facts = yield* runFactsFor(
        checked.flatMap(group => group.steps),
        state,
        collected.registered,
      )
      const steps: ReadonlyArray<OnboardingStepStatus> = Onboarding.essentialFirst(
        (yield* Effect.forEach(checked, group => evaluate(collected, group.plugin, group.steps, state, facts), { concurrency: 4 })).flat(),
      )

      const place = input.plugin === undefined ? state.place : null
      const report = { complete: steps.every(step => step.optional || step.status !== 'todo'), steps }
      return place === null ? report : { ...report, resume: place }
    })

  const skipStep = (input: { readonly plugin: string; readonly id: string; readonly skipped?: boolean | undefined }) =>
    Effect.gen(function* () {
      const known = (yield* onboarding({ plugin: input.plugin })).steps.some(step => step.plugin === input.plugin && step.id === input.id)
      if (!known)
        return yield* Store.failed(
          `there is no setup step ${input.plugin}/${input.id}`,
          'List the steps with `notre setup --json` (or onboarding.status) and pass a plugin and id from it.',
        )
      const skipped = input.skipped ?? true
      const key = Onboarding.stepKey(input.plugin, input.id)
      const current = yield* onboardingState
      const next = skipped ? new Set([...current.skipped, key]) : new Set([...current.skipped].filter(each => each !== key))
      yield* writeOnboardingState({ ...current, skipped: next })

      return { plugin: input.plugin, id: input.id, skipped }
    })

  /**
   * Presses Run on one setup step: starts its command as the own process of a new terminal that belongs to no thread, where
   * the person sees it and can answer what it asks (Browse's own install waits for a key press). The command is read here, from the loaded
   * manifest at that step, never from the caller; the manager the person picked is remembered, so the next card opens on
   * it. A person at this installation presses it: an agent, a guest or a remote caller is refused by the exposure, and
   * the operation itself refuses one that reaches it another way.
   */
  const runStep = (input: { readonly plugin: string; readonly step: string; readonly manager?: SetupManager | undefined }) =>
    Effect.gen(function* () {
      const report = yield* onboarding({ plugin: input.plugin })
      const step = report.steps.find(each => each.plugin === input.plugin && each.id === input.step)
      if (step === undefined)
        return yield* Store.failed(
          `there is no setup step ${input.plugin}/${input.step}`,
          'List the steps with `notre setup --json` (or onboarding.status) and pass a plugin and id from it.',
        )
      if (step.status === 'done')
        return yield* Store.failed(
          `${input.plugin}/${input.step} is already done`,
          'Nothing is left to run there: the card names the next step, or says there is nothing left to do.',
        )
      const run = step.run
      if (run === undefined)
        return yield* Store.failed(
          `${input.plugin}/${input.step} prints no command`,
          'Do that step by hand, then press Check again: the card says what it needs.',
        )
      if (run.blocked !== undefined)
        return yield* Store.failed(
          `${input.plugin}/${input.step} cannot run here. ${run.blocked}`,
          'Copy the command and run it in your own terminal, then press Check again.',
        )
      const picked = input.manager ?? run.manager
      const offered = picked === null ? undefined : run.managers.find(each => each.id === picked)
      if (run.managers.length > 0 && offered === undefined)
        return yield* Store.failed(
          `${input.manager ?? 'that manager'} cannot install ${input.plugin}/${input.step} on this computer`,
          run.managers.length === 0 ? 'No package manager here can install it.' : `Pick one the card offers: ${run.managers.map(each => each.id).join(', ')}.`,
        )
      // Installed here, yet this server's PATH does not reach its programs: the install would land where nothing finds it.
      if (offered !== undefined && !offered.usable)
        return yield* Store.failed(
          `${offered.id} is installed, yet its programs are not on this server’s PATH (${offered.binDir ?? 'it named no folder'})`,
          'Start notrecode from a shell whose PATH has that folder, or pick another manager on the card, then press Run again.',
        )
      const command = offered?.command ?? step.command
      if (command === null || command === undefined)
        return yield* Store.failed(
          `${input.plugin}/${input.step} has no command this computer can run`,
          'Copy the command from the card, or do the step by hand, then press Check again.',
        )
      const current = yield* onboardingState
      if (offered !== undefined && offered.id !== current.packageManager) yield* writeOnboardingState({ ...current, packageManager: offered.id })
      const kernel = yield* Kernel
      // A key of its own per press: a second try never writes over what the first one printed.
      const key = `setup-${(yield* Clock.currentTimeMillis).toString(36)}`
      const started = yield* kernel.invokeEncoded(terminalOpenId, { key, command, size: { cols: 80, rows: 24 } })
      const read = Schema.decodeUnknownOption(TerminalStarted)(started)
      if (Option.isNone(read))
        return yield* Store.failed('the terminal started the command yet answered no terminal', 'Open a terminal yourself and paste the command from the card.')

      return { name: read.value.name, key, command }
    })

  /**
   * The other half of Run: waits until the terminal ends, which is when the command does, since it is the terminal's own
   * process. Exit code 0 looks at the step's own check; any other code, or none, is a run that did not work.
   */
  const runEnd = (input: { readonly plugin: string; readonly step: string; readonly name: string }) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const kernel = yield* Kernel
        const passed = Effect.map(onboarding({ plugin: input.plugin }), report =>
          report.steps.some(step => step.plugin === input.plugin && step.id === input.step && step.status === 'done'),
        )

        return kernel.streamEncoded(terminalFollowId, { name: input.name }).pipe(
          Stream.map(event => Schema.decodeUnknownOption(TerminalEnded)(event)),
          Stream.filter(Option.isSome),
          Stream.take(1),
          Stream.mapError(error =>
            Store.failed(`the terminal could not be followed: ${error.message}`, 'Look at the terminal; press Check again once the command is done.'),
          ),
          Stream.mapEffect(({ value: { exitCode } }) =>
            exitCode === 0 ? Effect.map(passed, done => ({ done, exitCode })) : Effect.succeed({ done: false, exitCode }),
          ),
        )
      }),
    )

  /** Where the person is in setup; an empty screen means finished, which forgets the place. */
  const placeSetup = (input: { readonly screen: string }) =>
    Effect.gen(function* () {
      const current = yield* onboardingState
      const savedAt = input.screen === '' ? null : yield* Clock.currentTimeMillis
      yield* writeOnboardingState({ ...current, place: savedAt === null ? null : { screen: input.screen, savedAt } })

      return { screen: input.screen, savedAt }
    })

  /** Whether the person answered a setup question (`<plugin>/<step>`), whatever they picked. */
  const decided = (key: string) => Effect.map(onboardingShared, state => state.decided.has(key))

  /** Records that the person answered a setup question, so its step is done even when they picked nothing. */
  const decide = (key: string) => Effect.flatMap(onboardingState, state => writeOnboardingState({ ...state, decided: new Set([...state.decided, key]) }))

  /** Is the network-deny wrapper there, and which isolated plugins without `net` does its absence refuse? */
  const isolation = Effect.gen(function* () {
    const collected = yield* collectShared
    const network = collected.config.plugins.isolationNetwork
    const host = yield* Host
    const resolved = network.denyWrapper === null ? yield* resolveNetworkWrapper(host.platform) : { _tag: 'Wrapped' as const, prefix: network.denyWrapper }
    const wrapper = resolved._tag === 'Wrapped' ? Option.some(resolved.prefix) : Option.none<ReadonlyArray<string>>()
    const program = Option.getOrElse(wrapper, (): ReadonlyArray<string> => [])[0]
    const present = program !== undefined && (!path.isAbsolute(program) || (yield* fs.exists(program).pipe(Effect.orElseSucceed(() => false))))

    const lacking = collected.known.filter(known => {
      if (known.kind !== 'installed' || !known.configured) return false
      const granted = Grants.merge(known.lock?.grant)
      return !Grants.isTrusted(granted) && !granted.includes('net')
    })
    const refused = present || network.allowUnenforced ? [] : lacking.map(known => known.id)
    const ok = refused.length === 0
    const isolationHint = () => {
      if (present) return 'Plugins not granted net run without the network.'
      if (network.allowUnenforced) return 'No sandbox: plugins not granted net still have the network (plugins.isolationNetwork.allowUnenforced is set).'
      if (refused.length === 0)
        return 'No sandbox, but no installed plugin needs one yet; a plugin installed without net will be refused until you grant it or set allowUnenforced.'
      return `No sandbox: ${refused.join(', ')} ${refused.length === 1 ? 'is' : 'are'} refused. Grant net (notre plugins enable <id> --grant net) or set plugins.isolationNetwork.allowUnenforced.`
    }
    return {
      sandbox: present ? 'available' : 'unavailable',
      detail: present
        ? wrapper.pipe(Option.getOrElse((): ReadonlyArray<string> => [])).join(' ')
        : resolved._tag === 'Refused' && !network.allowUnenforced
          ? resolved.refusal.reason
          : `no network sandbox was found for ${host.platform}`,
      allowUnenforced: network.allowUnenforced,
      refused,
      ok,
      choices: ok ? [] : [...refused, 'allowUnenforced'],
      hint: resolved._tag === 'Refused' && !network.allowUnenforced ? `${resolved.refusal.hint} ${isolationHint()}` : isolationHint(),
    } satisfies IsolationStatus
  })

  const allowNetwork = (input: { readonly target: string }) =>
    Effect.gen(function* () {
      if (input.target === 'allowUnenforced') {
        const file = control.files.installation
        const result = yield* transact({
          edits: [
            {
              file,
              change: 'plugins.isolationNetwork.allowUnenforced = true',
              update: config => {
                const plugins = isJsonObject(config['plugins']) ? config['plugins'] : {}
                const network = isJsonObject(plugins['isolationNetwork']) ? plugins['isolationNetwork'] : {}
                return { ...config, plugins: { ...plugins, isolationNetwork: { ...network, allowUnenforced: true } } }
              },
            },
          ],
        })
        return { target: input.target, files: result.files, restartRequired: true }
      }
      const result = yield* setEnabled({ id: input.target, enabled: true, grant: ['net'] })

      return { target: input.target, files: result.files, restartRequired: false }
    })

  /** Each plugin's trust tier and its requested, granted and missing permissions. */
  const permissions = (input: { readonly id?: string | undefined }) =>
    Effect.gen(function* () {
      const collected = yield* collectShared
      const selected = input.id === undefined ? collected.known : [yield* find(collected, input.id)]

      return selected.map((known): PluginPermissions => {
        const requested = Grants.requestedOf(known.manifest)
        if (known.kind !== 'installed')
          return {
            id: known.id,
            kind: known.kind,
            tier: 'in-process',
            requested,
            granted: [],
            missing: [],
            note:
              known.kind === 'builtin'
                ? 'a built-in: part of NOTREcode, runs in-process'
                : 'a plugin file in a trusted source: runs in-process like code you wrote; install it as a plugin to isolate it',
          }
        const granted = Grants.merge(known.lock?.grant)
        return {
          id: known.id,
          kind: known.kind,
          tier: Grants.tierOf({ kind: known.kind, granted }),
          requested,
          granted,
          missing: Grants.missingOf(requested, granted),
          note: Grants.isTrusted(granted)
            ? `granted trusted: runs in-process with full access; to isolate it, reinstall it without --grant trusted`
            : `runs in its own process with only what is granted; to run it in-process: notre plugins enable ${known.id} --grant trusted`,
        }
      })
    })

  const packs = makePacks({
    control,
    cwd: options.cwd,
    packsDirectory,
    lockFile,
    cleanup,
    applyContent,
    stagingDirectory,
    collect,
    effectiveConfig,
    settingEdit,
    transact,
    stage,
    parse,
    validateConfig,
    scopeFile,
    changeOf,
    checkGrant,
  })

  const presets = makePresets({
    preview: packs.packsPreview,
    previewDocument: packs.packsPreview,
    install: packs.packsInstall,
    remove: input => packs.packsRemove(input),
    previewRemove: input => packs.packsRemovePreview(input),
    installed: () => packs.packsInstalled,
    applied: name => Effect.map(packs.packsList, listed => listed.find(pack => pack.name === name)?.applied ?? false),
    recorded: name => packs.packsRecorded(name),
  })

  return {
    list,
    info,
    anatomy,
    impact,
    asset,
    install,
    update,
    followRevert,
    sync,
    editStart,
    editApply,
    editUndo,
    editIncoming,
    editIntegrate,
    remove,
    permissions,
    enable: (input: { readonly id: string; readonly scope?: SwitchScope | undefined; readonly grant?: ReadonlyArray<string> | undefined }) =>
      setEnabled({ ...input, enabled: true }),
    disable: (input: { readonly id: string; readonly scope?: SwitchScope | undefined; readonly withDependents?: boolean | undefined }) =>
      setEnabled({ ...input, enabled: false }),
    configure,
    mayConfigure,
    mayEditApply,
    mayIntegrate,
    sharingStatus,
    sharingStart,
    sharingStop,
    ...packs,
    presetsList: presets.list,
    presetsPreview: presets.preview,
    presetsApply: presets.apply,
    presetsLeave: presets.leave,
    presetsActive: presets.active,
    presetsInstallPreview: presets.installPreview,
    presetsRefresh: presets.refresh,
    presetsInstall: presets.install,
    onboarding,
    runStep,
    runEnd,
    skipStep,
    placeSetup,
    decided,
    decide,
    isolation,
    allowNetwork,
    conformance,
  }
})

const sameTokens = (left: ReadonlyArray<string> | undefined, right: ReadonlyArray<string> | undefined) =>
  Grants.merge(left).join('\n') === Grants.merge(right).join('\n')

const isEmptyStruct = (schema: Schema.Top) =>
  schema.ast._tag === 'Objects' && schema.ast.propertySignatures.length === 0 && schema.ast.indexSignatures.length === 0
