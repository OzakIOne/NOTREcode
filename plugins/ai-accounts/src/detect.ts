import { Config, Effect, type FileSystem, Option, type Path } from 'effect'
import type { Account, AccountKind, AuthStatus, DetectedLogin } from './contracts.ts'
import { drivers, type ProfileEnvironment } from './drivers.ts'

export type CliKind = Exclude<AccountKind, 'api'>

/** Where each official CLI keeps its default profile on this machine, honoring the variables that move it. */
export type DefaultProfiles = Readonly<Record<CliKind, string>>

const optionalVariable = (name: string) => Effect.map(Config.option(Config.String(name)), Option.getOrUndefined)

/**
 * The default profile directories, from `HOME` and the variables each CLI reads (`CLAUDE_CONFIG_DIR`, `CODEX_HOME`,
 * `XDG_DATA_HOME`, `COPILOT_HOME`, `VIBE_HOME`). Paths only: nothing is read.
 */
const defaultProfiles = (path: Path.Path) =>
  Effect.gen(function* () {
    const home = yield* Config.String('HOME')
    const dataHome = (yield* optionalVariable('XDG_DATA_HOME')) ?? path.join(home, '.local', 'share')
    return {
      claude: (yield* optionalVariable('CLAUDE_CONFIG_DIR')) ?? path.join(home, '.claude'),
      codex: (yield* optionalVariable('CODEX_HOME')) ?? path.join(home, '.codex'),
      opencode: path.join(dataHome, 'opencode'),
      copilot: (yield* optionalVariable('COPILOT_HOME')) ?? path.join(home, '.copilot'),
      vibe: (yield* optionalVariable('VIBE_HOME')) ?? path.join(home, '.vibe'),
    } satisfies DefaultProfiles
  })

/**
 * An account on a CLI's default profile runs the CLI without the variable that would move its home: Claude Code keys
 * its macOS keychain entry by `CLAUDE_CONFIG_DIR`, and OpenCode's default lives under the XDG roots, not one directory.
 * Credential variables are still removed (`null`), so an inherited key never bills instead of the login.
 */
const defaultProfileEnvironment = (environment: ProfileEnvironment): ProfileEnvironment =>
  Object.fromEntries(Object.entries(environment).filter(([, value]) => value === null))

const labels = {
  claude: 'Claude Code',
  codex: 'Codex',
  opencode: 'OpenCode',
  copilot: 'GitHub Copilot CLI',
  vibe: 'Mistral Vibe',
} satisfies Record<CliKind, string>

/** The kinds `accounts.adopt` handles, in the order setup offers them. */
const cliKinds: ReadonlyArray<CliKind> = ['claude', 'codex', 'opencode', 'copilot', 'vibe']

const detectLogins = <R>(options: {
  readonly loginStatus: (kind: CliKind) => Effect.Effect<AuthStatus['state'] | null, never, R>
  readonly fs: FileSystem.FileSystem
  readonly path: Path.Path
  readonly defaults: DefaultProfiles
  readonly accounts: ReadonlyArray<Account>
}) =>
  Effect.gen(function* () {
    const exists = (directory: string) => options.fs.exists(directory).pipe(Effect.orElseSucceed(() => false))
    const present = yield* Effect.forEach(cliKinds, kind => Effect.map(exists(options.defaults[kind]), here => (here ? [kind] : [])), {
      concurrency: 'unbounded',
    })
    const found: Array<DetectedLogin> = yield* Effect.forEach(
      present.flat(),
      kind =>
        Effect.gen(function* () {
          const directory = options.defaults[kind]
          const account = options.accounts.find(each => each.kind === kind && each.host === 'local' && each.profileDir === directory)
          const state = account === undefined ? yield* options.loginStatus(kind) : null
          if (state === 'unauthenticated') {
            const driver = drivers[kind]
            return {
              kind,
              profileDir: directory,
              adoptable: false,
              account: null,
              hint: `signed out; run ${[driver.binary, ...driver.login].join(' ')} then mao accounts adopt.`,
            }
          }
          return {
            kind,
            profileDir: directory,
            adoptable: true,
            account: account?.id ?? null,
            hint:
              account === undefined
                ? `${state === 'unknown' ? 'Sign-in unknown. ' : ''}Adopt it to route ${labels[kind]} turns through this login (accounts.adopt); maocode keeps using the CLI's own profile and never reads its tokens.`
                : `Adopted as ${account.id}; check the sign-in with accounts.status.`,
          }
        }),
      { concurrency: 'unbounded' },
    )
    // The `gh copilot` extension stores its login with gh, which the Copilot CLI driver cannot select: report it only.
    const extension = options.path.join(options.path.dirname(options.defaults.opencode), 'gh', 'extensions', 'gh-copilot')
    if (!found.some(each => each.kind === 'copilot') && (yield* exists(extension)))
      found.push({
        kind: 'copilot',
        profileDir: extension,
        adoptable: false,
        account: null,
        hint: `The gh copilot extension is installed, not the Copilot CLI: install \`copilot\`, sign in once (it creates ${options.defaults.copilot}), then run setup again.`,
      })
    const pending = found.filter(each => each.adoptable && each.account === null).length
    const adopted = found.filter(each => each.account !== null).length
    return { logins: found, pending, adopted, settled: pending === 0 }
  })

/** The official CLIs' default profiles on this machine, and how an account on one of them runs. */
export class Logins {
  static readonly kinds = cliKinds
  static readonly defaults = defaultProfiles
  static readonly defaultEnvironment = defaultProfileEnvironment
  static readonly detect = detectLogins
}
