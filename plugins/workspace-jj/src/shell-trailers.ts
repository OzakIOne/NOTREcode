import { contribute, CurrentInvocation, Kernel, whenLoaded } from '@maocode/kernel'
import { resolveSetting } from '@maocode/runtime-contracts/config-resolve'
import { shellEnvironment } from '@maocode/tools-core/contracts'
import { Effect, type FileSystem, Option, type Path, Schema } from 'effect'
import { workspaceRepos } from './contracts.ts'
import type { Jj } from './jj.ts'
import type { WorkspaceStore } from './store.ts'

/**
 * The commit trailer on a commit an agent makes itself. `trailers.ts` stamps `Maocode-Thread: mao://…` on the commit a
 * `workspaces.snapshot` or `workspaces.integrate` writes; a `jj commit` an agent runs through `shell.run` in its thread
 * workspace never passes through either, so it lands untagged and `mao thread-of` cannot resolve it.
 *
 * jj 0.46 writes that trailer itself when `templates.commit_trailers` names it, and `JJ_CONFIG` takes a `:`-separated
 * path list there — so a shell in a thread workspace starts with an environment that makes jj append the trailer, and
 * nothing about the command changes. The user's own user-level config files come first in that list, so their settings
 * stay in force; this one key is the exception, because our file is last and sets it too, so their own
 * `templates.commit_trailers` is read and carried inside ours rather than replaced.
 *
 * The seam is `shell.environment`, not `shell.run`'s `prepare`: prepare rewrites the call's input, which carries the
 * command and not the environment (`plugins/tools-core/src/contracts.ts`). `shell.run` resolves its environment by
 * invoking `shell.environment`, so this decoration reaches every command the agent runs without touching the command
 * text — a shell pipeline, a `sudo`, a script of its own all keep working.
 *
 * git has no equivalent: `GIT_CONFIG_COUNT`/`GIT_CONFIG_KEY_n` carry `trailer.<token>.*`, but that config only shapes
 * the trailers `git interpret-trailers` or `git commit --trailer` is handed; `git commit -m` adds none (verified on
 * 2.50.1). Adding one from the environment alone would mean a `commit-msg` hook, which this plugin does not install, so
 * a git workspace keeps its environment untouched.
 */

/** The trailer key and its two switches, owned by `@maocode/team` (`plugins/team/src/settings.ts`). A plugin may not import another plugin's module, so the three names are repeated here. */
const threadTrailerKey = 'Maocode-Thread'
const commitTrailersSetting = 'team.commitTrailers'
const noTrailersEnv = 'NOTRECODE_NO_TRAILERS'

/** `NOTRECODE_NO_TRAILERS=1` (or `true`) reads as off; unset, empty or `0` leaves the setting in charge. */
const noTrailersRequested = (value: string | undefined): boolean => value === '1' || value?.toLowerCase() === 'true'

/**
 * `mao://<installation key>/thread/<id>`, the id `plugins/federation` builds with `ResourceIds.of`, so team's
 * `team.resolve` and `mao thread-of` read it back as the link of this thread.
 */
const threadLink = (options: { readonly did: string; readonly thread: string }): string =>
  `mao://${options.did.slice('did:key:'.length)}/thread/${options.thread}`

/**
 * A link safe to write into a TOML string and a jj template string: the installation key is base58 and a thread
 * id is `[A-Za-z0-9_-]+`, so nothing needs escaping. Anything else is refused rather than written into a config every
 * `jj` in that shell reads — a broken `JJ_CONFIG` would break jj itself, not just the trailer.
 */
const safeLink = /^mao:\/\/[A-Za-z0-9]+\/thread\/[A-Za-z0-9_-]+$/u

/** A file name per thread: a thread id is arbitrary text, a directory entry is not. */
const fileName = (thread: string): string => `thread-${thread.replace(/[^A-Za-z0-9._-]+/gu, '-').replace(/^-+|-+$/gu, '') || 'anonymous'}.toml`

/** A TOML basic string: jj reads this key as template source, so a quote or a backslash in it must reach jj unchanged. */
const tomlString = (value: string): string => `"${value.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`

/**
 * The jj config this plugin adds, as `jj config path --user` paths expect: one file, one key, the user's files
 * untouched. This file is last in `JJ_CONFIG`, so it would replace whatever `templates.commit_trailers` the user's own
 * config sets; their template is therefore carried inside ours and the thread trailer appended after it.
 */
const configFile = (options: { readonly link: string; readonly user: string }): string => {
  const own = `"${threadTrailerKey}: ${options.link}"`
  // jj's own helpers (`format_signed_off_by_trailer`…) end in a newline and a plain string does not; trimming the end and
  // joining with one `\n` keeps a single trailer paragraph either way, and `separate` drops the user part when it renders empty.
  const trailers = options.user === '' ? own : `separate("\\n", stringify(${options.user}).trim_end(), ${own})`
  return `[templates]\ncommit_trailers = ${tomlString(trailers)}\n`
}

/** What `installation.info` answers, as far as the link needs it. */
const InstallationInfo = Schema.Struct({ did: Schema.String })
const installationInfoId = 'installation.info'

export interface ShellTrailerOptions {
  readonly store: WorkspaceStore
  /** The plugin's own jj adapter: it names the user-level config paths `JJ_CONFIG` replaces. */
  readonly jj: Jj
  readonly fs: FileSystem.FileSystem
  readonly path: Path.Path
  /**
   * Where the per-thread config files live: outside every workspace, so no commit ever snapshots them. `undefined` when
   * the host has no writable temporary directory, which turns the trailer off and leaves the shell otherwise as it is.
   */
  readonly directory: string | undefined
}

/**
 * The `shell.environment` decoration that tags a commit made in a thread workspace. Inert (the environment is returned
 * unchanged) for a caller with no thread, a thread with no workspace, a workspace with no jj repository, a switched-off
 * trailer, and an installation with no key to name.
 */
export const shellTrailerContributions = (options: ShellTrailerOptions) => {
  /**
   * The user-level config paths this process's jj loads, asked once per generation: setting `JJ_CONFIG` replaces the
   * default locations, so they are carried into the list to keep the user's own settings. Read lazily, because an
   * installation that never runs a shell in a thread workspace never spawns this.
   */
  let userPaths: Option.Option<ReadonlyArray<string>> | undefined

  /**
   * The user's own `templates.commit_trailers`, as jj prints the template source, asked once per generation for the same
   * reason and in the same place. Empty when they set none, which is the common case.
   */
  let userTrailers: string | undefined

  const basePaths = (cwd: string, environment: Readonly<Record<string, string>>) =>
    Effect.gen(function* () {
      // jj reports the paths it would load, so an inherited JJ_CONFIG comes back as its own list.
      const existing = environment['JJ_CONFIG']?.trim()
      if (existing !== undefined && existing.length > 0) return Option.some(existing.split(':'))
      if (userPaths !== undefined) return userPaths
      const discovered = yield* options.jj.text(['config', 'path', '--user'], { cwd, ignoreWorkingCopy: true }).pipe(
        Effect.map(text =>
          Option.some(
            text
              .split('\n')
              .map(line => line.trim())
              .filter(line => line.length > 0),
          ),
        ),
        Effect.catch(error =>
          Effect.as(
            Effect.logWarning(
              `commit trailers are off for shells in thread workspaces: \`jj config path --user\` failed (${error.command}), and replacing the user's jj config instead would drop their settings. Check that jj runs for this user, then start the thread's shell again.`,
            ),
            Option.none<ReadonlyArray<string>>(),
          ),
        ),
      )
      yield* Effect.sync(() => {
        userPaths = discovered
      })
      return discovered
    })

  const trailersOf = (cwd: string) =>
    Effect.gen(function* () {
      if (userTrailers !== undefined) return userTrailers
      const read = yield* options.jj.text(['config', 'get', 'templates.commit_trailers'], { cwd, ignoreWorkingCopy: true }).pipe(Effect.orElseSucceed(() => ''))
      const value = read.trim()
      yield* Effect.sync(() => {
        userTrailers = value
      })
      return value
    })

  const installationDid = Effect.gen(function* () {
    const kernel = yield* Kernel
    const known = yield* Effect.option(kernel.operation(installationInfoId))
    if (Option.isNone(known)) return Option.none<string>()
    const info = yield* kernel.invokeEncoded(installationInfoId, {}).pipe(Effect.orElseSucceed(() => undefined))
    const decoded = Option.fromUndefinedOr(info).pipe(Option.flatMap(value => Schema.decodeUnknownOption(InstallationInfo)(value)))
    return Option.map(decoded, value => value.did)
  })

  /**
   * The file for one thread, written before the shell starts and left alone while it still says the same thing: jj
   * reads it on every command. What it names can change inside one generation (a re-keyed installation), so a file
   * whose contents differ is rewritten rather than reused.
   */
  const fileFor = (thread: string, contents: string) => {
    if (options.directory === undefined) return Effect.succeed(Option.none<string>())
    const file = options.path.join(options.directory, fileName(thread))
    return Effect.gen(function* () {
      const current = yield* options.fs.readFileString(file).pipe(Effect.option)
      if (Option.isSome(current) && current.value === contents) return Option.some(file)
      return yield* options.fs.writeFileString(file, contents).pipe(
        Effect.as(Option.some(file)),
        Effect.orElseSucceed(() => Option.none<string>()),
      )
    })
  }

  const decorate = (thread: string | undefined, environment: Record<string, string>) =>
    Effect.gen(function* () {
      if (thread === undefined) return environment
      if (noTrailersRequested(environment[noTrailersEnv])) return environment
      const workspace = yield* options.store.find(thread).pipe(Effect.orElseSucceed(() => Option.none()))
      if (Option.isNone(workspace)) return environment
      const { value } = workspace
      if (!workspaceRepos(value).some(repo => repo.vcs === 'jj')) return environment
      const enabled = yield* resolveSetting({ key: commitTrailersSetting, threadId: thread, schema: Schema.Boolean })
      if (!Option.getOrElse(enabled, () => true)) return environment
      const did = yield* installationDid
      if (Option.isNone(did)) return environment
      const link = threadLink({ did: did.value, thread })
      if (!safeLink.test(link)) return environment
      const paths = yield* basePaths(value.path, environment)
      if (Option.isNone(paths)) return environment
      const file = yield* fileFor(thread, configFile({ link, user: yield* trailersOf(value.path) }))
      if (Option.isNone(file)) return environment
      // Appended last, so this key wins over a user who sets it, while every other key of theirs still applies.
      return { ...environment, JJ_CONFIG: [...paths.value, file.value].join(':') }
    })

  return [
    whenLoaded(
      contribute(shellEnvironment).around({
        name: 'commit-trailers',
        band: 'policy',
        wrap: next => input =>
          Effect.gen(function* () {
            const output = yield* next(input)
            const thread = (yield* CurrentInvocation).scope.thread
            return { env: yield* decorate(thread, output.env) }
          }),
      }),
    ),
  ]
}
