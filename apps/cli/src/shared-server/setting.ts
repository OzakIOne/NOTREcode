/* oxlint-disable antislop/no-export-bag -- the settings seam a pre-boot surface reads: `commands/repl.ts` resolves the installation home before the runtime exists, and the mode beside it is read by the same entry points; one rule for the home, no class to nest through. */
import { resolveHome } from '@maocode/host'
import { CliFileSettings } from '@maocode/runtime-contracts/cli-settings'
import { Config, Effect, FileSystem, Option, Path, type PlatformError, Schema } from 'effect'

type SharedServerMode = 'off' | 'attach' | 'auto'

const modeFrom = (value: string | undefined): SharedServerMode | undefined => (value === 'off' || value === 'attach' || value === 'auto' ? value : undefined)

/**
 * Which of the three an entry point runs: `MAOCODE_SHARED_SERVER` (a bogus value is ignored) over `cli.sharedServer`
 * over `auto`. Pure, so a test pins the precedence without a config file.
 */
export const sharedServerMode = (options: { readonly env?: string | undefined; readonly file?: string | undefined }): SharedServerMode =>
  modeFrom(options.env) ?? modeFrom(options.file) ?? 'auto'

/**
 * Whether this terminal asks for another boot than the shared daemon runs: `--safe`, a profile switch or an LKG rollback
 * (`MAOCODE_SAFE`, `MAOCODE_PROFILE`, `MAOCODE_LKG_ID`, read through the Config service so a provided one wins). Such a
 * terminal stays in-process (§2.1): the REPL, the TUI and the query path read this one rule.
 */
export const asksOtherBoot: Effect.Effect<boolean> = Effect.forEach(
  ['MAOCODE_SAFE', 'MAOCODE_PROFILE', 'MAOCODE_LKG_ID'],
  name =>
    Config.option(Config.String(name)).pipe(
      Effect.map(value => Option.exists(value, text => text.trim().length > 0)),
      Effect.orElseSucceed(() => false),
    ),
  { concurrency: 'unbounded' },
).pipe(Effect.map(asks => asks.some(Boolean)))

/**
 * The installation home, resolved without importing the runtime: `MAOCODE_HOME`, else `$HOME/.maocode`. Exported for the
 * surfaces that read it before a boot (`commands/repl.ts` draws its prompt first), so both agree on one rule.
 */
export const installationHome = (env: Readonly<Record<string, string | undefined>>, path: Path.Path): string | undefined =>
  resolveHome({ env, path })

const ConfigFile = Schema.fromJsonString(Schema.Struct({ cli: Schema.optionalKey(CliFileSettings) }))

/** The file's `cli` settings; a config file that does not decode never keeps a surface from starting (the runtime reports it). */
const cliSettingsIn = (text: string) => Option.getOrUndefined(Schema.decodeUnknownOption(ConfigFile)(text))?.cli

/**
 * `cli.defaultInterface` from `<home>/config.json`, read without importing the runtime: bare `mao` asks before it draws
 * anything. An absent, unreadable or undecodable file means the REPL.
 */
export const readDefaultInterface = (options: {
  readonly env: Readonly<Record<string, string | undefined>>
}): Effect.Effect<'repl' | 'tui', never, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const home = installationHome(options.env, path)
    if (home === undefined) return 'repl' as const
    const text = yield* fs.readFileString(path.join(home, 'config.json'))
    return cliSettingsIn(text)?.defaultInterface ?? 'repl'
  }).pipe(Effect.orElseSucceed(() => 'repl' as const))

/**
 * This installation's mode: `<home>/config.json` read without booting a runtime, with `MAOCODE_SHARED_SERVER` winning.
 * An absent or invalid value means `auto`; a file that cannot be read for another reason fails, so the caller can print
 * its hint and run in-process.
 */
export const readSharedServerSetting = (options: {
  readonly home?: string | undefined
  readonly env?: Readonly<Record<string, string | undefined>>
}): Effect.Effect<SharedServerMode, PlatformError.PlatformError, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const env = options.env ?? {}
    const home = options.home ?? installationHome(env, path)
    if (home === undefined) return 'auto'
    const text = yield* fs.readFileString(path.join(home, 'config.json')).pipe(
      Effect.catchIf(
        error => error.reason._tag === 'NotFound',
        () => Effect.succeed(undefined),
      ),
    )
    return sharedServerMode({ env: env['MAOCODE_SHARED_SERVER'], file: text === undefined ? undefined : cliSettingsIn(text)?.sharedServer })
  })
