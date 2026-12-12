import { type SecretBackend, SecretBackendFailure } from '@notrecode/runtime-contracts/secret-backends'
import { InstallationDirectories } from '@notrecode/runtime-contracts/installation-directories'
import { Host } from '@notrecode/host'
import { Effect, FileSystem, Option, Path, Redacted, Schema } from 'effect'
import { parse } from 'yaml'

/**
 * The keys DSH already uses, answered as `secret:NAME` when a call resolves one: never copied into NOTREcode, written,
 * logged or sent to a client. Read-only, and after notrecode's own stores, so a key saved with `notre secrets set` wins.
 *
 * 1. `NAME` is a variable a DSH account names in `apiKeyEnv`: its value from `refs:` in DSH's file-backed credential
 *    store (`@deepseek-ai/dsh-credentials-local`, `<DSH_HOME>/.credentials.yaml`).
 * 2. `DSH_<ROW>` (`DSH_GITHUB_COPILOT_WORK` for the row `github-copilot_work`) is the key DSH itself uses for one Copilot,
 *    Mistral or Command Code row, found the way DSH finds it (dshfiles `plugins/@dshfiles/ai-accounts/src/{mistral-account,
 *    commandcode-usage}.ts`, MIT): Copilot's GitHub token from the grant DSH's sign-in stored under `records:`; Mistral's
 *    and Command Code's `apiKeyEnv` from `refs`, else, unless the row is `authSource: reference`, the key their official
 *    CLI saved (`$VIBE_HOME/.env`, `<COMMAND_CODE_HOME>/auth.json`). Nothing else under `records:` is read.
 */
const backendId = 'dsh'

/** Each file holds a handful of keys or rows; past this bound it is not what DSH writes. Checked before it is parsed. */
const fileLimitBytes = 256 * 1024

const Credentials = Schema.Struct({
  refs: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
  records: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
})

const CopilotGrant = Schema.Struct({ payload: Schema.Struct({ type: Schema.Literal('oauth'), refresh: Schema.String }) })

const Row = Schema.Struct({
  instanceId: Schema.String,
  kind: Schema.String,
  apiKeyEnv: Schema.optionalKey(Schema.String),
  authSource: Schema.optionalKey(Schema.String),
})
const Accounts = Schema.Struct({ accounts: Schema.optionalKey(Schema.Array(Schema.Unknown)) })

const CommandCodeRecord = Schema.Struct({ key: Schema.optionalKey(Schema.String), access: Schema.optionalKey(Schema.String) })
const CommandCodeAuth = Schema.Struct({
  apiKey: Schema.optionalKey(Schema.String),
  commandcode: Schema.optionalKey(Schema.Union([Schema.String, CommandCodeRecord])),
  'command-code': Schema.optionalKey(CommandCodeRecord),
})

/** The DSH kinds whose key `DSH_<ROW>` answers. */
const rowKinds: ReadonlySet<string> = new Set(['github-copilot', 'mistral', 'commandcode'])

/** The alias one DSH row's key answers under: `DSH_` and the row id in upper case, `_` for anything else. */
export const dshRowAlias = (instanceId: string) => `DSH_${instanceId.toUpperCase().replace(/[^A-Z0-9]+/gu, '_')}`

const hex = (text: string) => [...new TextEncoder().encode(text)].map(byte => byte.toString(16).padStart(2, '0')).join('')

const failure = (message: string) =>
  new SecretBackendFailure({
    backend: backendId,
    message,
    hint: 'Open DSH and re-save the key in its settings, or store it in NOTREcode instead: notre secrets set <NAME>.',
  })

const nonEmpty = (value: string | undefined) => Option.filter(Option.fromNullishOr(value?.trim()), each => each !== '')

/** `NAME=value` (quoted or not) from a dotenv file, as Vibe writes `MISTRAL_API_KEY`. */
const dotenvValue = (text: string, name: string) =>
  Option.firstSomeOf(
    text.split('\n').map(line => {
      const match = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/u.exec(line)
      return match?.[1] === name ? nonEmpty(match[2]?.replace(/^(['"])(.*)\1\s*$/u, '$2')) : Option.none()
    }),
  )

export interface DshLocations {
  readonly dshHome: string
  /** `$VIBE_HOME`, else `~/.vibe`: where Vibe saved the Mistral key DSH reads for an `authSource: cli` row. */
  readonly vibeHome: string | null
  /** The Command Code CLI's own home: where it saved its key. */
  readonly commandCodeHome: string | null
}

export const dshCredentialsBackend = (options: DshLocations & { readonly fs: FileSystem.FileSystem }): SecretBackend => {
  const fs = options.fs
  const credentialsFile = `${options.dshHome}/.credentials.yaml`
  /** A bounded file's text; an absent file is none, anything else unreadable is a failure. */
  const text = (file: string) =>
    Effect.gen(function* () {
      const info = yield* Effect.option(fs.stat(file))
      if (Option.isNone(info)) return Option.none<string>()
      if (info.value.type !== 'File' || Number(info.value.size) > fileLimitBytes) return yield* failure(`${file} is not a file DSH reads`)
      return Option.some(yield* fs.readFileString(file).pipe(Effect.mapError(() => failure(`${file} could not be read`))))
    })
  /** Decodes a file DSH or a CLI wrote; the parser's own message can quote the file, so only the error's name travels. */
  const decoded = <A>(file: string, schema: Schema.Decoder<A>, format: (raw: string) => typeof Schema.Json.Type) =>
    Effect.flatMap(text(file), found =>
      Option.match(found, {
        onNone: () => Effect.succeed(Option.none<A>()),
        onSome: raw =>
          Effect.try({
            try: () => Option.some(Schema.decodeUnknownSync(schema)(format(raw) ?? {})),
            catch: cause => failure(`${file} is not in the format DSH reads (${cause instanceof Error ? cause.name : 'unreadable'})`),
          }),
      }),
    )
  const credentials = Effect.map(
    decoded(credentialsFile, Credentials, parse),
    Option.getOrElse(() => ({ refs: undefined, records: undefined })),
  )
  const refs = Effect.map(
    credentials,
    document =>
      new Map(
        Object.entries(document.refs ?? {}).flatMap(([name, value]) =>
          typeof value === 'string' && value.trim() !== '' ? [[name, value.trim()] as const] : [],
        ),
      ),
  )
  const rows = Effect.map(decoded(`${options.dshHome}/plugins/ai-accounts/accounts.json`, Accounts, JSON.parse), document =>
    Option.match(document, {
      onNone: () => [],
      onSome: each => (each.accounts ?? []).flatMap(raw => Option.toArray(Schema.decodeUnknownOption(Row)(raw))).filter(row => rowKinds.has(row.kind)),
    }),
  )
  /** A Mistral or Command Code row: its named key in `refs`, else (unless `reference`) the key its official CLI saved. */
  const keyed = (row: typeof Row.Type, fallbackName: string, fromCli: Effect.Effect<Option.Option<string>, SecretBackendFailure>) =>
    Effect.gen(function* () {
      if (row.authSource !== 'cli') {
        const named = (yield* refs).get(nonEmpty(row.apiKeyEnv).pipe(Option.getOrElse(() => fallbackName)))
        if (named !== undefined) return Option.some(named)
      }
      return row.authSource === 'reference' ? Option.none<string>() : yield* fromCli
    })
  const vibeKey =
    options.vibeHome === null
      ? Effect.succeed(Option.none<string>())
      : Effect.map(text(`${options.vibeHome}/.env`), found => Option.flatMap(found, raw => dotenvValue(raw, 'MISTRAL_API_KEY')))
  const commandCodeKey =
    options.commandCodeHome === null
      ? Effect.succeed(Option.none<string>())
      : Effect.map(decoded(`${options.commandCodeHome}/auth.json`, CommandCodeAuth, JSON.parse), found =>
          Option.flatMap(found, auth => {
            const record = typeof auth.commandcode === 'string' ? { key: auth.commandcode } : auth.commandcode
            return Option.firstSomeOf([auth.apiKey, record?.key, record?.access, auth['command-code']?.key, auth['command-code']?.access].map(nonEmpty))
          }),
        )
  const rowKey = (row: typeof Row.Type): Effect.Effect<Option.Option<string>, SecretBackendFailure> => {
    if (row.kind === 'mistral') return keyed(row, 'MISTRAL_API_KEY', vibeKey)
    if (row.kind === 'commandcode') return keyed(row, 'COMMANDCODE_API_KEY', commandCodeKey)
    // The grant DSH's Copilot sign-in stored for this row: its GitHub token, which the official Copilot CLI accepts.
    return Effect.map(credentials, document =>
      Option.flatMap(Schema.decodeUnknownOption(CopilotGrant)(document.records?.[`ai-accounts/${row.kind}-${hex(row.instanceId)}`]), grant =>
        nonEmpty(grant.payload.refresh),
      ),
    )
  }
  const resolve = (alias: string) =>
    Effect.gen(function* () {
      const named = (yield* refs).get(alias)
      if (named !== undefined) return Option.some(named)
      const row = (yield* rows).find(each => dshRowAlias(each.instanceId) === alias)
      return row === undefined ? Option.none<string>() : yield* rowKey(row)
    })
  return {
    id: backendId,
    label: 'DSH credentials',
    kind: 'file',
    // After the plain file store (90): notrecode's own stores answer first.
    order: 95,
    platforms: ['darwin', 'linux', 'win32'],
    probe: Effect.map(Effect.option(fs.stat(options.dshHome)), info =>
      Option.isSome(info)
        ? { state: 'ready' as const, location: options.dshHome, next: null }
        : { state: 'missing' as const, location: options.dshHome, next: 'Nothing to do: notrecode reads the keys DSH saved once DSH has saved one.' },
    ),
    get: alias =>
      Effect.map(
        resolve(alias),
        Option.map(value => Redacted.make(value)),
      ),
    names: Effect.gen(function* () {
      const named = [...(yield* refs).keys()]
      // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop -- a handful of rows, each a small local file read
      const held = yield* Effect.forEach(yield* rows, row => Effect.map(rowKey(row), found => (Option.isSome(found) ? [dshRowAlias(row.instanceId)] : [])))
      return [...named, ...held.flat()]
    }),
  }
}

/**
 * Where DSH and the CLIs it reads keep their keys: DSH's home from the one resolver (`$DSH_HOME`, else its documented
 * default), and none when that resolves no absolute directory, so the backend reports itself missing rather than guessing.
 */
export const dshLocations = Effect.gen(function* () {
  const path = yield* Path.Path
  const host = yield* Host
  const env = yield* InstallationDirectories.environment
  const homes = InstallationDirectories.harnessesOf({ env, platform: host.platform, path })
  const usable = (value: string | undefined) => (value === undefined || !path.isAbsolute(value) ? undefined : value)
  const dshHome = usable(homes.dsh)
  if (dshHome === undefined) return Option.none<DshLocations>()
  return Option.some<DshLocations>({
    dshHome,
    vibeHome: usable(homes.vibe) ?? null,
    commandCodeHome: usable(homes.commandcode) ?? null,
  })
})
