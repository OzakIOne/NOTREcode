import type { Plugin } from '@notrecode/kernel/plugin'
import type { PersonOnlyStays } from '@notrecode/kernel/operation'
import { Cause, Effect, Exit, Fiber, Option, Schema, Struct, type Layer, type Types } from 'effect'
import type {
  AsksWhile,
  BuiltinEdit,
  BuiltinEditProblem,
  BuiltinEditTrying,
  BuiltinManifest,
  BuiltinPlugin,
  BuiltinProfile,
  BuiltinServe,
  BuiltinServerStart,
  BuiltinWriteProblem,
  Loosens,
  RuntimeServices,
} from './builtins.ts'
import { missingPackageOf } from '@notrecode/runtime-contracts/not-installed'
import type { MentionObserver, ProducedNotificationKind } from '@notrecode/runtime-contracts/notifications'
import type { ContributionOffer } from '@notrecode/runtime-contracts/contributions'

/* oxlint-disable antislop/no-export-bag -- this module is the one place a built-in declaration becomes an entry: creating
   one, reloading one (`notre serve --hot`) and loading one from an edited copy of its source are that same concern, and a
   namespace class would only rename `builtin`. */

type BuiltinOptions<A, Live extends keyof A & string = never> = {
  readonly id: string
  readonly description: string
  readonly enabledByDefault: boolean
  readonly enabledWhen?: (config: Schema.Json) => boolean
  readonly people?: true
  readonly config: Schema.Codec<A, unknown>
  readonly manifest?: BuiltinManifest
  readonly threadSettings?: ReadonlyArray<string>
  readonly threadOnlySettings?: ReadonlyArray<string>
  /** See `BuiltinPlugin.liveSettings`. `load` and `plugins` never receive these fields. */
  readonly liveSettings?: ReadonlyArray<Live>
  readonly machineSettings?: ReadonlyArray<string>
  readonly pageSettings?: ReadonlyArray<string>
  /** See `BuiltinPlugin.homeSettings`: fields only the installation or a person's own profile holds. */
  readonly homeSettings?: ReadonlyArray<string>
  readonly personSettings?: ReadonlyArray<string>
  readonly personAsks?: Readonly<Record<string, string>>
  readonly personStays?: Readonly<Record<string, PersonOnlyStays>>
  readonly personLoosens?: Readonly<Record<string, Loosens>>
  readonly asksWhile?: AsksWhile
  readonly profiles?: ReadonlyArray<BuiltinProfile>
  readonly startsOnServer?: BuiltinServerStart
  readonly serves?: ReadonlyArray<BuiltinServe>
  readonly exposes?: ReadonlyArray<string>
  readonly notificationKinds?: () => Promise<ReadonlyArray<ProducedNotificationKind>>
  readonly mentionWriter?: () => Promise<MentionObserver>
  readonly writeProblems?: (config: Schema.Json) => ReadonlyArray<BuiltinWriteProblem>
  readonly offers?: Readonly<Record<string, () => Promise<ReadonlyArray<ContributionOffer>>>>
  /** Root service layer the entry provides (its SQL store/ring), loaded lazily through the entry's own package. */
  readonly provides?: () => Promise<Layer.Layer<never, unknown, never>>
} & (
  | { readonly plugins: (config: Omit<A, Live>) => ReadonlyArray<Plugin<RuntimeServices>> }
  /** Imported only when the entry is enabled, so a boot that leaves it off never evaluates its module. */
  | { readonly load: (config: Omit<A, Live>) => Promise<ReadonlyArray<Plugin<RuntimeServices>>> }
)

/**
 * The plugin package a built-in loads is not installed beside this build (tooling/composition/README.md, the CLI core split): the boot leaves
 * the entry out, with every entry that requires it, instead of failing on "Cannot find package".
 */
export class BuiltinNotInstalled extends Schema.TaggedError<BuiltinNotInstalled>()('BuiltinNotInstalled', {
  id: Schema.String,
  packageName: Schema.String,
  hint: Schema.String.pipe(
    Schema.withConstructorDefault(
      Effect.succeed('Install the full notrecode build (`notre update` names the command), or turn this plugin off with `notre plugins disable <id>`.'),
    ),
  ),
}) {}

type BuiltinLoad = (config: never) => Promise<ReadonlyArray<Plugin<RuntimeServices>>>

/** The entries `notre serve --hot` imported afresh since their package's source changed (`hot-plugins.ts`), by built-in id. */
const reloadedLoads = new Map<string, BuiltinLoad>()

/**
 * `notre serve --hot`: the built-in `id` loads its plugins with `load` from now on (its package's `./builtin` entry imported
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

/**
 * The decoded config a built-in is loaded with, without its `liveSettings`: a copy taken at load would go stale at the
 * next change, which builds no generation. They are absent, not guarded: a plugin falls back to its own default when nobody
 * ever set one, and that read must answer.
 */
const loadedConfig = <A extends object, Live extends keyof A & string>(live: ReadonlyArray<Live>, config: A): Omit<A, Live> =>
  live.length === 0 ? config : Struct.omit(config, live)

/**
 * `loadedConfig` for the config an entry's own Schema already decoded, as a copy of its source receives it: the values
 * that Schema read, without the fields the entry reads in each call.
 */
// oxlint-disable-next-line antislop/no-broad-object-parameters -- the config its own entry Schema decoded; an edited copy loads it by file URL, so its type is not known here
const withoutLive = (live: ReadonlyArray<string>, config: object): object => {
  if (live.length === 0) return config
  // SAFETY: the names are this entry's own `liveSettings`, which are fields of the config its Schema decoded, so the key
  // type is narrower than `string` only to the compiler.
  const dropped: ReadonlyArray<never> = live as ReadonlyArray<never>

  return Struct.omit(config, dropped)
}

/** What a rejection from a module that did not run says, as the one line a person reads in `plugins.list`. */
const messageOf = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause))

export const builtin = <A extends object, const Live extends keyof A & string = never>(options: BuiltinOptions<A, Live>): BuiltinPlugin => {
  const loaded = (config: A) => loadedConfig(options.liveSettings ?? [], config)
  const entry: Types.Mutable<BuiltinPlugin> = {
    id: options.id,
    description: options.description,
    enabledByDefault: options.enabledByDefault,
    configSchema: options.config,
    resolve: config =>
      Effect.flatMap(Schema.decodeUnknownEffect(options.config)(config, { onExcessProperty: 'error', errors: 'all' }), decoded =>
        'load' in options
          ? // A rejection stays a defect, as before, unless it names a package this build does not ship.
            Effect.promise(() =>
              loadOf(options)(loaded(decoded)).then(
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
          : Effect.succeed(options.plugins(loaded(decoded))),
      ),
  }
  if (options.manifest !== undefined) entry.manifest = options.manifest
  if (options.enabledWhen !== undefined) entry.enabledWhen = options.enabledWhen
  if (options.people === true) entry.people = true
  if (options.threadSettings !== undefined) entry.threadSettings = options.threadSettings
  if (options.threadOnlySettings !== undefined) entry.threadOnlySettings = options.threadOnlySettings
  if (options.liveSettings !== undefined) entry.liveSettings = options.liveSettings
  if (options.machineSettings !== undefined) entry.machineSettings = options.machineSettings
  if (options.pageSettings !== undefined) entry.pageSettings = options.pageSettings
  if (options.homeSettings !== undefined) entry.homeSettings = options.homeSettings
  if (options.personSettings !== undefined) entry.personSettings = options.personSettings
  if (options.personAsks !== undefined) entry.personAsks = options.personAsks
  if (options.personStays !== undefined) entry.personStays = options.personStays
  if (options.personLoosens !== undefined) entry.personLoosens = options.personLoosens
  if (options.asksWhile !== undefined) entry.asksWhile = options.asksWhile
  if (options.profiles !== undefined) entry.profiles = options.profiles
  if (options.startsOnServer !== undefined) entry.startsOnServer = options.startsOnServer
  if (options.serves !== undefined) entry.serves = options.serves
  if (options.exposes !== undefined) entry.exposes = options.exposes
  if (options.notificationKinds !== undefined) entry.notificationKinds = options.notificationKinds
  if (options.mentionWriter !== undefined) entry.mentionWriter = options.mentionWriter
  if (options.writeProblems !== undefined) entry.writeProblems = options.writeProblems
  if (options.offers !== undefined) entry.offers = options.offers
  if (options.provides !== undefined) entry.provides = options.provides

  return entry
}

/**
 * The copy's plugins with every setup watched: the installation's trying mark is written before the first one runs
 * (`loadingFrom`), its lease is kept ahead of the clock while they are still answering, and it is cleared once every one of
 * them succeeded. One entry can return several plugins (`plugins/acp`), and the kernel sets them up side by side, so the
 * count is what decides: a setup that fails ends the mark whatever a later one does, and a start that is interrupted
 * before any failure clears it — nothing of that copy answered wrongly, so the next boot tries again.
 */
const watchSetups = Effect.fn('builtin copy setups watch')(function* (plugins: ReadonlyArray<Plugin<RuntimeServices>>, tried: BuiltinEditTrying) {
  if (plugins.length === 0) return yield* tried.clear.pipe(Effect.as(plugins))
  /** The fiber that keeps the mark's lease ahead, `undefined` until a setup of the copy is running. */
  let keeping: Fiber.Fiber<void> | undefined
  let renewing = false
  // The lease is renewed for the whole start, not for one setup: a copy whose third plugin takes a minute to answer is a
  // start still going, and a boot that read the mark then leaves the copy alone. It starts with the first setup to run,
  // and not when the entry resolved, because a resolved copy can still never be set up — another entry's config fails the
  // boot, or something this one requires is not installed — and a mark nobody is starting must lapse: a timer left behind
  // would hold it for the life of the process, and keep a one-shot command from ending. The lease `mark` wrote already
  // covers the load, and once a setup runs every way the start can end interrupts this fiber.
  const startRenewing = Effect.uninterruptible(
    Effect.suspend(() => {
      if (renewing) return Effect.void
      renewing = true

      return Effect.map(Effect.forkDetach(tried.renewing), fiber => {
        keeping = fiber
      })
    }),
  )
  const state = { done: 0, failed: false }
  /** Stops the lease, then says how the start ended: once, whatever the setups after it do. */
  const stopped = (ended: Effect.Effect<void>) =>
    Effect.suspend(() => (keeping === undefined ? Effect.void : Fiber.interrupt(keeping))).pipe(Effect.andThen(ended))
  const watched = plugins.map(plugin => ({
    ...plugin,
    setup: startRenewing.pipe(
      Effect.andThen(plugin.setup),
      Effect.onExit(exit =>
        Exit.isSuccess(exit)
          ? Effect.suspend(() => {
              state.done += 1

              return state.done === plugins.length && !state.failed ? stopped(tried.clear) : Effect.void
            })
          : Cause.hasInterruptsOnly(exit.cause)
            ? Effect.suspend(() => (state.failed ? Effect.void : stopped(tried.clear)))
            : Effect.suspend(() => {
                state.failed = true

                return stopped(tried.end)
              }),
      ),
    ),
  }))

  return watched
})

/**
 * The same built-in, loading its plugins through an edited copy of its source instead of its own package: what an
 * installation's record of edited built-ins selects before the catalog is composed (`builtin-overrides.ts`).
 *
 * The entry keeps everything the built-in declares — its config Schema, its manifest and so its rights — and only the
 * module that produces the plugins comes from the copy. A copy that cannot load is skipped: the built-in runs, and
 * `plugins.list` reads the reason from `edit.skipped()`. A start of the copy is marked before it loads, with a lease
 * `watchSetups` keeps ahead of the clock until the copy's setups answered: the built-in keeps serving, a boot that reads
 * the mark meanwhile leaves the copy alone, and the next boot after a start that failed — or stopped renewing — runs the
 * built-in that ships.
 */
export const loadingFrom = (entry: BuiltinPlugin, edit: Omit<BuiltinEdit, 'skipped'>, tried: BuiltinEditTrying): BuiltinPlugin => {
  let skipped: BuiltinEditProblem | null = null
  const live = entry.liveSettings ?? []
  const configSchema = entry.configSchema

  return {
    ...entry,
    edit: { ...edit, skipped: () => skipped },
    resolve: config =>
      Effect.flatMap(
        configSchema === undefined ? Effect.succeed(config) : Schema.decodeUnknownEffect(configSchema)(config, { onExcessProperty: 'error', errors: 'all' }),
        decoded =>
          // Each resolve answers for itself: a copy that loads after one that did not is not reported as skipped.
          Effect.suspend(() => {
            skipped = null

            return tried.mark.pipe(
              Effect.andThen(Effect.tryPromise({ try: () => edit.load(withoutLive(live, decoded as never)), catch: (cause: unknown) => messageOf(cause) })),
              Effect.flatMap(plugins => watchSetups(plugins, tried)),
              Effect.catch(reason =>
                // Nothing of a copy that does not load ever ran, so the mark is forgotten and the next start tries it
                // again: the built-in they changed still runs, and the reason says which copy did not load and what to
                // do about it.
                tried.clear.pipe(
                  Effect.andThen(
                    Effect.sync(() => {
                      skipped = {
                        reason: `the edited copy of ${entry.id} in ${edit.directory} could not load: ${reason}`,
                        hint: `Fix it with \`notre plugins edit start ${entry.id}\`, or remove ${entry.id} from the overrides record in ${edit.record} to run the ${entry.id} that ships with notrecode; your copy stays where it is, and nothing else changed.`,
                      }
                    }),
                  ),
                  Effect.andThen(entry.resolve(config)),
                ),
              ),
            )
          }),
      ),
  }
}
