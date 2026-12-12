import type { KernelShape, PlanExplanation } from '@maocode/kernel'
import { CliNaming } from '@maocode/runtime-contracts/cli-naming'
import { RenderSpec } from '@maocode/runtime-contracts/render'
import { Config, Effect, FileSystem, Option, Path, Schema, Stream } from 'effect'
import type { Caller } from '../caller.ts'
import { buildKey } from '../shared-server/build-id.ts'
import { configNamesPlugins, locate, offOwnerOf, pluginState } from './plugin-state.ts'

/**
 * The exposed operations `mao` turns into commands, cached per project under the installation home so `--help` and
 * completion never boot plugins. The cache is keyed by a stat signature of everything that decides what is exposed
 * (config files, trust, the plugin lock, plugin directories, the CLI build); a mismatch means stale.
 */
export const ExposedOperation = Schema.Struct({
  operation: Schema.String,
  kind: Schema.Literals(['query', 'mutation']),
  title: Schema.optionalKey(Schema.String),
  description: Schema.String,
  readOnly: Schema.Boolean,
  destructive: Schema.Boolean,
  inputSchema: Schema.Json,
  /** The exposure's text rendering (`@maocode/runtime-contracts/render`); omitted prints pretty JSON. */
  render: Schema.optionalKey(RenderSpec),
  /** The exposure's command-line spelling: path, aliases, flag names, positional arguments. */
  cli: Schema.optionalKey(CliNaming),
  /** Input field → the exposed list (and rows path) that completes it. */
  complete: Schema.optionalKey(Schema.Record(Schema.String, Schema.Struct({ list: Schema.String, rows: Schema.optionalKey(Schema.String) }))),
  /** The plugin that serves it (`plugins.list`); only built-in plugins may name commands outside their own group. */
  origin: Schema.optionalKey(Schema.Struct({ plugin: Schema.String, kind: Schema.Literals(['builtin', 'installed', 'hot']) })),
  /**
   * The built-in entries a one-shot query boots (`./narrow.ts`): those of every plugin in its plan and its formatter's,
   * and the core. Absent: every enabled entry. Only a current manifest's list carries it (`load`).
   */
  builtins: Schema.optionalKey(Schema.Array(Schema.String)),
})
export type ExposedOperation = typeof ExposedOperation.Type

const Manifest = Schema.Struct({
  /**
   * Bumped when a built-in's exposure changes shape in a dev checkout (its own source is not in the signature): every
   * cached manifest then reads as stale once. 5: `agentPresets.set` takes `preset` as a positional string. 6: the
   * built-in entries a query boots. 7: the web-app access-request family. 8: an exposure claims one-letter aliases
   * (`cli.aliases` strings) and `inbox.list` claims `i`.
   */
  format: Schema.Literal(8),
  key: Schema.String,
  /** The kernel generation identity the list was read from. */
  generation: Schema.String,
  operations: Schema.Array(ExposedOperation),
})
type Manifest = typeof Manifest.Type

const ManifestJson = Schema.fromJsonString(Manifest)

/** The two fields a refresh compares, decoded without the 271 operations' `Schema.Json` inputs. */
const ManifestStamp = Schema.fromJsonString(Schema.Struct({ format: Schema.Literal(8), key: Schema.String, generation: Schema.String }))

/**
 * What decides the exposed set, as `path:mtime:size` entries plus the build that wrote it: a changed config, trust
 * decision, lockfile or plugin file changes the key, and so does a different build (`buildKey`: the injected
 * `MAO_BUILD_ID`, else `source-<hash of the checkout root>`, so two checkouts never share a cached manifest). Only stats
 * and directory listings, never a parse.
 *
 * The catalog's own source is not read. `RenderSpec` travels in the manifest as data, so a shape change fails its decode
 * and writes a new manifest, and a built-in's exposure changing in a dev checkout bumps `format` (see its comment). Both
 * used to be stat-ed — this module itself and every sibling of `@maocode/runtime-contracts/render` — which put 41 stats
 * and 41 probes on every boot, in front of the 168 and 167 unit files that boot a CLI (`test-select --advise`).
 */
const signature = (where: { readonly home: string; readonly project: string }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const stamp = (file: string) =>
      fs.stat(file).pipe(
        Effect.map(
          info =>
            `${file}:${Option.getOrElse(
              Option.map(info.mtime, date => date.getTime()),
              () => 0,
            )}:${String(info.size)}`,
        ),
        Effect.orElseSucceed(() => `${file}:-`),
      )
    const listing = (directory: string) =>
      fs.readDirectory(directory).pipe(
        Effect.flatMap(names =>
          Effect.forEach(names.filter(name => !name.startsWith('.')).sort(), name => stamp(path.join(directory, name)), { concurrency: 16 }),
        ),
        Effect.orElseSucceed((): ReadonlyArray<string> => []),
      )
    const files = yield* Effect.forEach(
      [
        path.join(where.home, 'config.json'),
        path.join(where.home, 'trust.json'),
        path.join(where.home, 'plugins.lock.json'),
        path.join(where.project, '.maocode', 'config.json'),
      ],
      stamp,
      { concurrency: 'unbounded' },
    )
    // A user profile switches built-ins on or off, so the profiles and the one this invocation asks for change the set too.
    const directories = yield* Effect.forEach(
      [
        path.join(where.home, 'plugins'),
        path.join(where.project, '.maocode', 'plugins'),
        path.join(where.home, 'profiles'),
        path.join(where.project, '.maocode', 'profiles'),
      ],
      listing,
      { concurrency: 'unbounded' },
    )
    const profile = Option.getOrElse(yield* Config.option(Config.String('NOTRECODE_PROFILE')).pipe(Effect.orElseSucceed(() => Option.none())), () => '')
    return [...files, ...directories.flat(), `build:${yield* buildKey}`, `profile:${profile}`].join('\n')
  })

const read = (file: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const text = yield* fs.readFileString(file)
    return yield* Schema.decodeUnknownEffect(ManifestJson)(text)
  }).pipe(Effect.option)

type Origin = { readonly plugin: string; readonly kind: 'builtin' | 'installed' | 'hot' }

const pluginOf = (contribution: string) => contribution.slice(0, contribution.lastIndexOf('/'))

/**
 * Operation id → the plugin it belongs to, for the clash policy. An operation any built-in plugin implements is built
 * in, even while a plugin file replaces its implementation (a hot `threads.list` override keeps `mao threads list`);
 * otherwise it belongs to the plugin whose implementation wins. Without the plugin manager (`plugins.list`), or for an
 * operation `explain` cannot plan without an input, nothing is recorded and it counts as built in.
 */
const originsOf = (options: {
  readonly kernel: KernelShape
  readonly operations: ReadonlyArray<string>
  readonly explained: ReadonlyMap<string, PlanExplanation>
}) =>
  Effect.gen(function* () {
    // Lazily: `--help` and completion read a cached manifest and must not load the plugin manager's contract.
    const { pluginsList } = yield* Effect.promise(() => import('@maocode/plugin-manager/contracts'))
    const kinds = new Map((yield* options.kernel.invoke(pluginsList, {})).map(plugin => [plugin.id, plugin.kind] as const))
    const origins = new Map<string, Origin>()
    for (const id of options.operations) {
      const plan = options.explained.get(id)
      if (plan === undefined) continue
      const plugins = [plan.impl.winner, ...plan.impl.shadowed.map(each => each.contribution)].map(pluginOf)
      const builtIn = plugins.find(plugin => kinds.get(plugin) === 'builtin')
      const winner = plugins[0] ?? ''
      origins.set(id, { plugin: builtIn ?? winner, kind: builtIn === undefined ? (kinds.get(winner) ?? 'builtin') : 'builtin' })
    }
    return origins
  }).pipe(Effect.orElseSucceed(() => new Map<string, Origin>()))

/** Booted by every narrowed boot: `runs` recovers stranded runs at boot, `plugin-manager` answers what is loaded. */
const alwaysBooted = ['runs', 'plugin-manager']

/**
 * Entries whose queries describe the generation itself: what is loaded (`plugins.*`, onboarding), the exposure catalog
 * (`tools.*`) and the operation options compositions read from the registry. Narrowed, they would describe the narrowed
 * set. The registry's own queries (`operations.*`, `runtime.info`) belong to no entry and never narrow either.
 */
const describesRuntime = ['plugin-manager', 'mcp', 'compositions']

/**
 * Each operation's built-in entries: the entry of every plugin in its plan (impl winner, shadowed, wrappers, guards,
 * observers, skipped), read from the runtime's entry → plugins map. An entry defining an operation `explain` cannot plan
 * without an input (`leftovers.scan`, `activity.scan`: keyed by kind) is open: who contributes to it is unknown, and a
 * fan-out over it reports a missing contributor as unavailable instead of failing. `bootOf` is `undefined` for an
 * operation that never narrows; all of it is `undefined` without the map (a runtime the CLI did not compose).
 */
const bootPlansOf = (explained: ReadonlyMap<string, PlanExplanation>, unplanned: ReadonlySet<string>) =>
  Effect.gen(function* () {
    const { PluginControl } = yield* Effect.promise(() => import('@maocode/runtime'))
    const control = yield* Effect.serviceOption(PluginControl)
    if (Option.isNone(control)) return undefined
    const active = yield* control.value.active
    const entryOf = new Map(Object.entries(active.members).flatMap(([entry, plugins]) => plugins.map(plugin => [plugin, entry] as const)))
    const plans = new Map<string, Set<string>>()
    for (const [id, plan] of explained) {
      const contributions = [
        plan.impl.winner,
        ...plan.impl.shadowed.map(shadowed => shadowed.contribution),
        ...plan.steps.map(step => step.contribution),
        ...plan.skipped.map(skipped => skipped.contribution),
      ]
      plans.set(id, new Set(contributions.flatMap(contribution => entryOf.get(pluginOf(contribution)) ?? [])))
    }
    const open = new Set(
      Object.entries(active.definitions())
        .filter(([, operations]) => operations.some(id => unplanned.has(id)))
        .map(([id]) => id),
    )
    return {
      bootOf: (operation: string, formatter: string | undefined) => {
        const own = [operation, ...(formatter === undefined ? [] : [formatter])].map(id => plans.get(id))
        const entries = new Set(own.flatMap(each => [...(each ?? [])]))
        if (own.includes(undefined) || entries.size === 0) return undefined
        if ([...entries].some(entry => open.has(entry) || describesRuntime.includes(entry))) return undefined
        return [...new Set([...entries, ...alwaysBooted])].sort()
      },
    }
  })

/**
 * The operation ids `tools.list` answers for `operations` (or every exposed id when it is omitted), read through a caller
 * so a `--remote` run asks the server. It lives here because this module is the CLI's reader of that catalog, and because
 * a command module that imports one plugin's operations belongs in that plugin (`tooling/plugin-boundaries`): `mao tool`
 * stays a command and still reads the contract.
 */
const listedToolIds = Effect.fn('exposed tools list')(function* (caller: Caller, operations?: ReadonlyArray<string>) {
  const { toolsList } = yield* Effect.promise(() => import('@maocode/mcp/contracts'))
  const catalog = yield* caller.invoke(toolsList, operations === undefined ? {} : { operations })
  return catalog.tools.map(tool => tool.operation)
})

/** `tools.list` in this kernel, written as the manifest for the signature computed now. */
const write = (kernel: KernelShape) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const { toolsList } = yield* Effect.promise(() => import('@maocode/mcp/contracts'))
    const where = yield* locate
    const key = yield* signature(where)
    const generation = yield* kernel.generation
    const catalog = yield* kernel.invoke(toolsList, {})
    const explained = new Map<string, PlanExplanation>()
    const unplanned = new Set<string>()
    yield* Effect.forEach(
      yield* kernel.operations,
      operation =>
        Effect.map(Effect.option(kernel.explain(operation)), plan => {
          if (Option.isSome(plan)) explained.set(operation.id, plan.value)
          if (Option.isNone(plan)) unplanned.add(operation.id)
        }),
      { discard: true },
    )
    const origins = yield* originsOf({ kernel, operations: catalog.tools.map(tool => tool.operation), explained })
    const plans = yield* bootPlansOf(explained, unplanned)
    const builtinsOf = (tool: (typeof catalog.tools)[number]) => {
      const builtins = tool.kind === 'query' ? plans?.bootOf(tool.operation, tool.render?._tag === 'Formatter' ? tool.render.operation : undefined) : undefined
      return builtins === undefined ? {} : { builtins }
    }
    const manifest: Manifest = {
      format: 8,
      key,
      generation: generation.identity,
      operations: catalog.tools.map(tool => {
        const origin = origins.get(tool.operation)
        return {
          operation: tool.operation,
          kind: tool.kind,
          ...(tool.title === undefined ? {} : { title: tool.title }),
          description: tool.description,
          readOnly: tool.readOnly,
          destructive: tool.destructive,
          inputSchema: tool.inputSchema,
          ...(tool.render === undefined ? {} : { render: tool.render }),
          ...(tool.cli === undefined ? {} : { cli: tool.cli }),
          ...(tool.complete === undefined ? {} : { complete: tool.complete }),
          ...(origin === undefined ? {} : { origin }),
          ...builtinsOf(tool),
        }
      }),
    }
    yield* fs.makeDirectory(path.dirname(where.file), { recursive: true })
    // Write then rename: a concurrent `mao --help` reads the old manifest or the new one, never half of one.
    const temporary = `${where.file}.${generation.id}-${Math.random().toString(36).slice(2)}.tmp`
    yield* fs.writeFileString(temporary, yield* Schema.encodeEffect(ManifestJson)(manifest))
    yield* fs.rename(temporary, where.file)
    return manifest.operations
  }).pipe(Effect.withSpan('cli manifest write'))

/**
 * What a project with no manifest of its own lists: the operations a default installation exposes, from the generated
 * snapshot (`builtin-operations.gen.ts`). Read on demand, so an invocation that never needs the generated table never
 * loads it, and `--help` lists the generated commands without booting a runtime to discover them.
 */
const builtinSnapshot: Effect.Effect<ReadonlyArray<ExposedOperation>> = Effect.promise(() => import('./builtin-operations.gen.ts')).pipe(
  Effect.map(module => module.builtinOperations),
  Effect.orElseSucceed((): ReadonlyArray<ExposedOperation> => []),
)

/** The cached manifest's operations, or the built-in snapshot when this project has none yet. */
const cachedOperations = (cached: Option.Option<Manifest>): Effect.Effect<ReadonlyArray<ExposedOperation>> =>
  Option.match(cached, { onNone: () => builtinSnapshot, onSome: manifest => Effect.succeed(manifest.operations) })

/** The manifest as it is on disk, and whether it is current: `mao ops exposed` and the pre-parse typo check. */
const inspect = Effect.gen(function* () {
  const where = yield* locate
  const cached = yield* read(where.file)
  const key = yield* signature(where)
  return {
    file: where.file,
    fresh: Option.isSome(cached) && cached.value.key === key,
    fromSnapshot: Option.isNone(cached),
    operations: yield* cachedOperations(cached),
  }
})

export interface ManifestInspection {
  readonly fresh: boolean
  /**
   * The list came from the built-in snapshot, not from this project's own manifest: it says what a default installation
   * exposes, so it may name a command this project lacks and lack one this project's config enables. Readers that list
   * commands use it; a reader that decides whether a typed word is a command must not (`./load.ts`, `cli.ts`).
   */
  readonly fromSnapshot: boolean
  readonly operations: ReadonlyArray<ExposedOperation>
}

/** A list not known to be current names no boot set: its plans may have changed since, so the call boots everything. */
const unnarrowed = (operations: ReadonlyArray<ExposedOperation>) => operations.map(({ builtins: _, ...operation }): ExposedOperation => operation)

/**
 * Whether the shipped snapshot *is* this project's command table, boot sets included, so a command can dispatch on it
 * instead of booting every built-in to write the manifest it needs to read one. Three conditions, all read (no boot):
 * this build generated the snapshot (a source checkout's is the last build's, and a plugin's own edit does not change
 * it), this installation's config names no plugin of its own, and neither plugin directory holds a file (a plugin that
 * is loaded may expose a command the snapshot does not list).
 */
const snapshotIsTheTable: Effect.Effect<boolean, never, FileSystem.FileSystem | Path.Path> = Effect.gen(function* () {
  if (globalThis.MAO_BUILD_ID === undefined) return false
  if (yield* configNamesPlugins) return false
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const where = yield* locate
  const holdings = yield* Effect.forEach(
    [path.join(where.home, 'plugins'), path.join(where.project, '.maocode', 'plugins')],
    directory =>
      fs.readDirectory(directory).pipe(
        Effect.map(names => names.some(name => !name.startsWith('.'))),
        Effect.orElseSucceed(() => false),
      ),
    { concurrency: 'unbounded' },
  )
  return !holdings.some(Boolean)
}).pipe(Effect.orElseSucceed(() => false))

/**
 * `cached`: whatever the manifest holds, stale or not (commands that do not need the generated table to be current).
 * `fresh`: a stale or missing manifest is rebuilt by booting the runtime (`boot`), then used. A boot that fails leaves
 * the stale list, so `--help` still works on a broken installation. A project with no manifest of its own, on an
 * installation that names no plugin of its own, already has the table the boot would write (`snapshotIsTheTable`): it
 * answers from the snapshot, so a read on a fresh installation boots only what its own plan needs.
 */
const load = <E, R>(options: {
  readonly mode: 'cached' | 'fresh'
  readonly boot: (refresh: typeof write) => Effect.Effect<ReadonlyArray<ExposedOperation>, E, R>
  readonly inspected?: ManifestInspection | undefined
}) =>
  Effect.gen(function* () {
    if (options.mode === 'cached') {
      if (options.inspected !== undefined) return unnarrowed(options.inspected.operations)
      const where = yield* locate
      return unnarrowed(yield* cachedOperations(yield* read(where.file)))
    }
    const manifest = options.inspected ?? (yield* inspect)
    if (manifest.fresh) return manifest.operations
    if (manifest.fromSnapshot && (yield* snapshotIsTheTable)) return manifest.operations
    return yield* options.boot(write).pipe(Effect.orElseSucceed(() => unnarrowed(manifest.operations)))
  }).pipe(Effect.orElseSucceed((): ReadonlyArray<ExposedOperation> => []))

/**
 * `write` unless the manifest on disk was written for this signature and this generation: a REPL boot then builds
 * nothing, and a hot reload only pays for the new list.
 */
const refresh = (kernel: KernelShape) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const where = yield* locate
    const generation = yield* kernel.generation
    const stamp = yield* Effect.option(Effect.flatMap(fs.readFileString(where.file), Schema.decodeUnknownEffect(ManifestStamp)))
    if (Option.isSome(stamp) && stamp.value.generation === generation.identity && stamp.value.key === (yield* signature(where))) return
    yield* write(kernel)
  }).pipe(Effect.withSpan('cli manifest refresh'))

/**
 * Long-running runtimes (`mao serve`, the REPL) refresh the manifest on every generation, so a hot reload that adds or
 * removes an exposed operation shows up in the next `mao --help` without a second boot.
 */
const follow = (kernel: KernelShape) =>
  kernel.generations.pipe(
    Stream.runForEach(() =>
      refresh(kernel).pipe(Effect.catchCause(cause => Effect.logDebug('the CLI command manifest was not rewritten; the next `mao --help` rebuilds it', cause))),
    ),
  )

export const exposedManifest = { load, write, refresh, follow, inspect, listedToolIds, offOwnerOf, pluginState, configNamesPlugins }
