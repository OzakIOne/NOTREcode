import type { Plugin } from '@maocode/kernel'
import { Effect, Option, Schema } from 'effect'
import type { BuiltinManifest, BuiltinPlugin, RuntimeServices } from './builtins.ts'
import { missingPackageOf } from './not-installed.ts'

type BuiltinOptions<A> = {
  readonly id: string
  readonly description: string
  readonly enabledByDefault: boolean
  readonly enabledWhen?: (config: Schema.Json) => boolean
  readonly config: Schema.Codec<A, unknown>
  readonly manifest?: BuiltinManifest
  readonly threadSettings?: ReadonlyArray<string>
  readonly machineSettings?: ReadonlyArray<string>
} & (
  | { readonly plugins: (config: A) => ReadonlyArray<Plugin<RuntimeServices>> }
  /** Imported only when the entry is enabled, so a boot that leaves it off never evaluates its module. */
  | { readonly load: (config: A) => Promise<ReadonlyArray<Plugin<RuntimeServices>>> }
)

/**
 * The plugin package a built-in loads is not installed beside this build (plans/work/cli-core-split.md C1): the boot leaves
 * the entry out, with every entry that requires it, instead of failing on "Cannot find package".
 */
export class BuiltinNotInstalled extends Schema.TaggedError<BuiltinNotInstalled>()('BuiltinNotInstalled', {
  id: Schema.String,
  packageName: Schema.String,
  hint: Schema.String.pipe(
    Schema.withConstructorDefault(
      Effect.succeed('Install the full maocode build (`mao upgrade` names the command), or turn this plugin off with `mao plugins disable <id>`.'),
    ),
  ),
}) {}

type BuiltinLoad = (config: never) => Promise<ReadonlyArray<Plugin<RuntimeServices>>>

/** The entries `mao serve --hot` imported afresh since their package's source changed (`hot-plugins.ts`), by built-in id. */
const reloadedLoads = new Map<string, BuiltinLoad>()

/**
 * `mao serve --hot`: the built-in `id` loads its plugins with `load` from now on (its package's `./builtin` entry imported
 * afresh), or with its own again when `load` is undefined. Answers the load it replaced, so a rejected edit puts it back.
 */
export const reloadBuiltinLoad = (id: string, load: BuiltinLoad | undefined): BuiltinLoad | undefined => {
  const previous = reloadedLoads.get(id)
  if (load === undefined) reloadedLoads.delete(id)
  else reloadedLoads.set(id, load)
  return previous
}

/** The load a built-in calls now: the one `--hot` installed for its id, else its own. */
const loadOf = <A>(options: { readonly id: string; readonly load: (config: A) => Promise<ReadonlyArray<Plugin<RuntimeServices>>> }) => {
  const reloaded: ((config: A) => Promise<ReadonlyArray<Plugin<RuntimeServices>>>) | undefined =
    // SAFETY: a reloaded load is the same package's entry for the same id, so it decodes the same config Schema.
    reloadedLoads.get(options.id) as ((config: A) => Promise<ReadonlyArray<Plugin<RuntimeServices>>>) | undefined
  return reloaded ?? options.load
}

type BuiltinLoad = (config: never) => Promise<ReadonlyArray<Plugin<RuntimeServices>>>

/** The entries `mao serve --hot` imported afresh since their package's source changed (`hot-plugins.ts`), by built-in id. */
const reloadedLoads = new Map<string, BuiltinLoad>()

/**
 * `mao serve --hot`: the built-in `id` loads its plugins with `load` from now on (its package's `./builtin` entry imported
 * afresh), or with its own again when `load` is undefined. Answers the load it replaced, so a rejected edit puts it back.
 */
export const reloadBuiltinLoad = (id: string, load: BuiltinLoad | undefined): BuiltinLoad | undefined => {
  const previous = reloadedLoads.get(id)
  if (load === undefined) reloadedLoads.delete(id)
  else reloadedLoads.set(id, load)
  return previous
}

/** The load a built-in calls now: the one `--hot` installed for its id, else its own. */
const loadOf = <A>(options: { readonly id: string; readonly load: (config: A) => Promise<ReadonlyArray<Plugin<RuntimeServices>>> }) => {
  const reloaded: ((config: A) => Promise<ReadonlyArray<Plugin<RuntimeServices>>>) | undefined =
    // SAFETY: a reloaded load is the same package's entry for the same id, so it decodes the same config Schema.
    reloadedLoads.get(options.id) as ((config: A) => Promise<ReadonlyArray<Plugin<RuntimeServices>>>) | undefined
  return reloaded ?? options.load
}

export const builtin = <A>(options: BuiltinOptions<A>): BuiltinPlugin => ({
  id: options.id,
  description: options.description,
  enabledByDefault: options.enabledByDefault,
  configSchema: options.config,
  ...(options.manifest === undefined ? {} : { manifest: options.manifest }),
  ...(options.enabledWhen === undefined ? {} : { enabledWhen: options.enabledWhen }),
  ...(options.threadSettings === undefined ? {} : { threadSettings: options.threadSettings }),
  ...(options.machineSettings === undefined ? {} : { machineSettings: options.machineSettings }),
  resolve: config =>
    Effect.flatMap(Schema.decodeUnknownEffect(options.config)(config, { onExcessProperty: 'error', errors: 'all' }), decoded =>
      'load' in options
        ? // A rejection stays a defect, as before, unless it names a package this build does not ship.
          Effect.promise(() =>
            loadOf(options)(decoded).then(
              plugins => ({ plugins, missing: Option.none<string>() }),
              (error: unknown) => {
                const missing = missingPackageOf(error)
                if (Option.isNone(missing)) throw error
                return { plugins: [], missing }
              },
            ),
          ).pipe(
            Effect.flatMap(loaded =>
              Option.match(loaded.missing, {
                onNone: () => Effect.succeed(loaded.plugins),
                onSome: packageName => Effect.fail(new BuiltinNotInstalled({ id: options.id, packageName })),
              }),
            ),
          )
        : Effect.succeed(options.plugins(decoded)),
    ),
})
