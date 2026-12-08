/* oxlint-disable antislop/no-export-bag -- the one home rule: pre-boot surfaces (the CLI before its runtime, tooling) call resolveHome, userHomeOf and platformDirectory as plain functions, and Home is the Reference over the same rule; a class to nest through would hide that none of them reads more than its arguments. */
import { Config, Context, Effect, Option, Path, Schema } from 'effect'
import { runtimePlatform } from './platform.ts'

/**
 * Where maocode keeps its data, and the per-user directories a machine already defines. One rule for the whole
 * product: every surface, plugin and tool reads the home here instead of re-deriving `MAOCODE_HOME`/`$HOME`
 * (checking the environment once, in this module, is the only place a path is guessed).
 *
 * The installation home is `MAOCODE_HOME` when it is set, else an explicit `directory` a caller chose (a test's
 * scratch home, or a platform data directory past a flag), else the documented `<user home>/.maocode`.
 *
 * The user directories follow the platform: `XDG_CONFIG_HOME`/`XDG_DATA_HOME`/`XDG_CACHE_HOME` when absolute, and on
 * macOS `~/Library/Application Support` (and `~/Library/Caches`) instead of the XDG defaults. They name the base a
 * person's session already knows; a program's own subdirectory (`maocode`) is the caller's to add.
 *
 * The default reference reads `MAOCODE_HOME`, `HOME` and the `XDG_*` directories through `Config`, and the platform
 * from the runtime itself (`runtimePlatform`), so a plugin setup needs no new layer and this module imports no `node:*`:
 * a worker or browser bundle that reads only the home rule keeps the Node adapter out of its graph. A test provides
 * `makeHome({ env, platform, directory })` instead of the real one.
 */

/** Setup could not name a directory: neither the option nor the environment the rule reads named one. */
class HomeUnavailable extends Schema.TaggedError<HomeUnavailable>()('HomeUnavailable', {
  message: Schema.String,
  hint: Schema.String,
}) {}

/** `\\` on Windows, `/` elsewhere: the separator the platform's own paths use. */
const separatorOf = (platform: string): string => (platform === 'win32' ? '\\' : '/')

const join = (platform: string, ...segments: ReadonlyArray<string>): string => segments.filter(segment => segment !== '').join(separatorOf(platform))

const nonEmpty = (value: string | undefined): string | undefined => {
  const trimmed = value?.trim()
  return trimmed === undefined || trimmed === '' ? undefined : trimmed
}

/** The user's own home: `HOME`, then `%USERPROFILE%` on Windows. */
export const userHomeOf = (env: Readonly<Record<string, string | undefined>>): string | undefined => {
  const user = nonEmpty(env['HOME']) ?? nonEmpty(env['USERPROFILE'])
  return user === undefined ? undefined : user.replace(/[/\\]+$/u, '')
}

export interface HomeResolution {
  readonly env: Readonly<Record<string, string | undefined>>
  /** `darwin`, `linux`, `win32`: decides the separator and the macOS Library directories. */
  readonly platform?: string | undefined
  /** An explicit directory to use when `MAOCODE_HOME` is unset (a test's scratch home, or a platform data dir a caller chose). */
  readonly directory?: string | undefined
  /** When given, every result is `path.resolve`d, the way a caller that had to hand a child a path did. */
  readonly path?: Path.Path | undefined
}

/** `MAOCODE_HOME`, then `directory`, then `<user home>/.maocode`; `undefined` when none of them names a home. */
export const resolveHome = (input: HomeResolution): string | undefined => {
  const found = (() => {
    const explicit = nonEmpty(input.env['MAOCODE_HOME'])
    if (explicit !== undefined) return explicit
    if (input.directory !== undefined) return input.directory
    const user = userHomeOf(input.env)
    return user === undefined ? undefined : join(input.platform ?? '', user, '.maocode')
  })()
  return found === undefined || input.path === undefined ? found : input.path.resolve(found)
}

type UserDirectory = 'config' | 'data' | 'cache' | 'state'

const variables = {
  config: 'XDG_CONFIG_HOME',
  data: 'XDG_DATA_HOME',
  cache: 'XDG_CACHE_HOME',
  state: 'XDG_STATE_HOME',
} satisfies Readonly<Record<UserDirectory, string>>

/** The base directory a platform keeps one kind of per-user file in (`config`, `data`, `cache`, `state`). */
export const platformDirectory = (
  kind: UserDirectory,
  input: { readonly env: HomeResolution['env']; readonly platform: string; readonly user: string },
): string => {
  const configured = nonEmpty(input.env[variables[kind]])
  // A relative XDG variable is ignored by the spec, and would resolve against whatever directory a run happened to start in.
  if (configured !== undefined && (configured.startsWith('/') || /^[A-Za-z]:[/\\]/u.test(configured))) return configured
  if (input.platform === 'darwin') {
    const library = join(input.platform, input.user, 'Library')
    return kind === 'cache' ? join(input.platform, library, 'Caches') : join(input.platform, library, 'Application Support')
  }
  if (kind === 'config') return join(input.platform, input.user, '.config')
  if (kind === 'data') return join(input.platform, input.user, '.local', 'share')
  if (kind === 'state') return join(input.platform, input.user, '.local', 'state')
  return join(input.platform, input.user, '.cache')
}

export interface HomeShape {
  /** `MAOCODE_HOME` or the explicit directory: what this process was told, never the documented default. */
  readonly explicit: Effect.Effect<Option.Option<string>>
  /** The installation home; fails naming the setting when no environment or option names one. */
  readonly installation: Effect.Effect<string, HomeUnavailable>
  /** The installation home when it is knowable: the same rule, without the failure. */
  readonly installationOption: Effect.Effect<Option.Option<string>>
  /** The user's own home (`$HOME`, then `%USERPROFILE%` on Windows). */
  readonly user: Effect.Effect<string, HomeUnavailable>
  /** `XDG_CONFIG_HOME`, else `~/Library/Application Support` on macOS, else `~/.config`. */
  readonly config: Effect.Effect<string, HomeUnavailable>
  /** `XDG_DATA_HOME`, else `~/Library/Application Support` on macOS, else `~/.local/share`. */
  readonly data: Effect.Effect<string, HomeUnavailable>
  /** `XDG_CACHE_HOME`, else `~/Library/Caches` on macOS, else `~/.cache`. */
  readonly cache: Effect.Effect<string, HomeUnavailable>
  /** `XDG_STATE_HOME`, else `~/Library/Application Support` on macOS, else `~/.local/state`: host bookkeeping that outlives a process but is no installation's data. */
  readonly state: Effect.Effect<string, HomeUnavailable>
}

const missingHome = () =>
  new HomeUnavailable({
    message: 'neither MAOCODE_HOME nor HOME is set, so maocode has no installation home',
    hint: 'Set MAOCODE_HOME to the directory maocode keeps its data in, or pass the `home` option of this plugin or SDK call.',
  })

const missingUser = (kind: UserDirectory) =>
  new HomeUnavailable({
    message: `no user home directory is set, so maocode cannot name its ${kind} directory`,
    hint: 'Set HOME (or USERPROFILE on Windows), or pass an explicit directory: maocode keeps its per-user config and data under it.',
  })

/** The home service over one environment; `directory` is the explicit option that beats the documented default. */
export const makeHome = (options: {
  readonly directory?: string | undefined
  /** The variables the rule reads: `MAOCODE_HOME`, `HOME` (`USERPROFILE` on Windows) and the `XDG_*` directories. */
  readonly env: Readonly<Record<string, string | undefined>>
  /** `darwin`, `linux`, `win32`: decides the separator and the macOS Library directories. */
  readonly platform: string
}): HomeShape => {
  const env = options.env
  const platform = options.platform
  const explicit = Option.fromNullishOr(nonEmpty(env['MAOCODE_HOME']) ?? nonEmpty(options.directory))
  const installationOption = Option.fromNullishOr(resolveHome({ env, platform, directory: options.directory }))
  const user = userHomeOf(env)
  const base = (kind: UserDirectory) => (user === undefined ? Effect.fail(missingUser(kind)) : Effect.succeed(platformDirectory(kind, { env, platform, user })))
  return {
    explicit: Effect.succeed(explicit),
    installation: Option.isSome(installationOption) ? Effect.succeed(installationOption.value) : Effect.fail(missingHome()),
    installationOption: Effect.succeed(installationOption),
    user: user === undefined ? Effect.fail(missingUser('config')) : Effect.succeed(user),
    config: base('config'),
    data: base('data'),
    cache: base('cache'),
    state: base('state'),
  }
}

/**
 * One home for the process: `MAOCODE_HOME`, else `<user home>/.maocode`. A `Context.Reference` like `Host`, so a
 * plugin setup needs no new layer and a test or entry point that wants a scratch home provides its own with
 * `Layer.succeed(Home, makeHome({ directory }))`.
 */
const variable = (name: string) =>
  Effect.map(
    Effect.orElseSucceed(Config.option(Config.String(name)), () => Option.none<string>()),
    Option.getOrUndefined,
  )

/**
 * The process's home: `MAOCODE_HOME`, `HOME` (`USERPROFILE` on Windows) and the `XDG_*` directories from `Config`, the
 * platform from the runtime the module runs in.
 */
const current = Effect.gen(function* () {
  return makeHome({
    env: {
      MAOCODE_HOME: yield* variable('MAOCODE_HOME'),
      HOME: yield* variable('HOME'),
      USERPROFILE: yield* variable('USERPROFILE'),
      XDG_CONFIG_HOME: yield* variable('XDG_CONFIG_HOME'),
      XDG_DATA_HOME: yield* variable('XDG_DATA_HOME'),
      XDG_CACHE_HOME: yield* variable('XDG_CACHE_HOME'),
      XDG_STATE_HOME: yield* variable('XDG_STATE_HOME'),
    },
    platform: runtimePlatform(),
  })
})

const processHome: HomeShape = {
  explicit: Effect.flatMap(current, home => home.explicit),
  installation: Effect.flatMap(current, home => home.installation),
  installationOption: Effect.flatMap(current, home => home.installationOption),
  user: Effect.flatMap(current, home => home.user),
  config: Effect.flatMap(current, home => home.config),
  data: Effect.flatMap(current, home => home.data),
  cache: Effect.flatMap(current, home => home.cache),
  state: Effect.flatMap(current, home => home.state),
}

export const Home = Context.Reference<HomeShape>('@maocode/host/Home', { defaultValue: () => processHome })
