/* oxlint-disable antislop/no-export-bag -- the settings seam a pre-boot surface reads: the shared-server mode and the default interface, read by the same entry points; no class to nest through. */
import { installationHomeOf, readFileSettings } from '@maocode/runtime-contracts/cli-settings'
import { Config, Effect, type FileSystem, Option, Path, type PlatformError } from 'effect'

type SharedServerMode = 'off' | 'attach' | 'auto'

const modeFrom = (value: string | undefined): SharedServerMode | undefined => (value === 'off' || value === 'attach' || value === 'auto' ? value : undefined)

/**
 * Which of the three an entry point runs: `NOTRECODE_SHARED_SERVER` (a bogus value is ignored) over `cli.sharedServer`
 * over `auto`. Pure, so a test pins the precedence without a config file.
 */
export const sharedServerMode = (options: { readonly env?: string | undefined; readonly file?: string | undefined }): SharedServerMode =>
  modeFrom(options.env) ?? modeFrom(options.file) ?? 'auto'

/**
 * Whether this terminal asks for another boot than the shared daemon runs: `--safe`, a profile switch or an LKG rollback
 * (`NOTRECODE_SAFE`, `NOTRECODE_PROFILE`, `NOTRECODE_LKG_ID`, read through the Config service so a provided one wins). Such a
 * terminal stays in-process (§2.1): the REPL, the TUI and the query path read this one rule.
 */
export const asksOtherBoot: Effect.Effect<boolean> = Effect.forEach(
  ['NOTRECODE_SAFE', 'NOTRECODE_PROFILE', 'NOTRECODE_LKG_ID'],
  name =>
    Config.option(Config.String(name)).pipe(
      Effect.map(value => Option.exists(value, text => text.trim().length > 0)),
      Effect.orElseSucceed(() => false),
    ),
  { concurrency: 'unbounded' },
).pipe(Effect.map(asks => asks.some(Boolean)))

/**
 * `cli.defaultInterface` from `<home>/config.json`, read without importing the runtime: bare `mao` asks before it draws
 * anything. An absent, unreadable or undecodable file means the REPL.
 */
export const readDefaultInterface = (options: {
  readonly env: Readonly<Record<string, string | undefined>>
}): Effect.Effect<'repl' | 'tui', never, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const read = yield* readFileSettings({ home: installationHomeOf({ env: options.env, path }) })
    return read.settings.cli?.defaultInterface ?? 'repl'
  }).pipe(Effect.orElseSucceed(() => 'repl' as const))

/**
 * This installation's mode: `<home>/config.json` read without booting a runtime, with `NOTRECODE_SHARED_SERVER` winning.
 * An absent or invalid value means `auto`; a file that cannot be read for another reason fails, so the caller can print
 * its hint and run in-process.
 */
export const readSharedServerSetting = (options: {
  readonly home?: string | undefined
  readonly env?: Readonly<Record<string, string | undefined>>
}): Effect.Effect<SharedServerMode, PlatformError.PlatformError, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const env = options.env ?? {}
    const read = yield* readFileSettings({ home: options.home ?? installationHomeOf({ env, path }) })
    return sharedServerMode({ env: env['NOTRECODE_SHARED_SERVER'], file: read.settings.cli?.sharedServer })
  })
