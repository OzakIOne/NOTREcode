import { OnDemandPolicy } from '@maocode/compute/contracts'
import { DockerComputeOptions } from '@maocode/compute-docker/options'
import { MicrovmCloudOptions, MicrovmComputeOptions } from '@maocode/compute-microvm/options'
import { HetznerComputeOptions } from '@maocode/compute-hetzner/options'
import { SshComputeOptions } from '@maocode/compute-ssh/options'
import { EventBusSettings } from '@maocode/events-bus/settings'
import { StorageSettings } from '@maocode/storage/settings'
import { RedactionSettings } from '@maocode/federation/redaction'
import { localParticipant, type Participant } from '@maocode/kernel'
import { ApprovalMode, approvalModes, ApprovalModes } from '@maocode/runtime-contracts/approvals'
import { CliFileSettings } from '@maocode/runtime-contracts/cli-settings'
import { SecretReference } from '@maocode/runtime-contracts/secret-reference'
import { Config, Context, Effect, FileSystem, Option, Path, Schema } from 'effect'
import distributionFile from '../distribution.json' with { type: 'json' }
import { type ConfigStoreShape, ConfigStores, type ConfigTarget, type JsonObject } from './config-store.ts'
import { type SharedProfileProblem, sharedProfileProblem } from './shared-profile.ts'
import { type DistributionProfile, type ResolvedProfile, ProfileVersionUnsupported, UserProfiles } from './user-profiles.ts'

export { ApprovalMode, ApprovalModes } from '@maocode/runtime-contracts/approvals'

export const PluginLoad = Schema.Literals(['watch', 'once', 'off'])
/** `plugins.imports`: what one plugin version is made of — its own file, or the file together with everything it imports. */
const PluginImports = Schema.Literals(['file', 'closure'])
export type PluginLoad = typeof PluginLoad.Type

export const participantKinds = ['human', 'agent', 'bot', 'service', 'webhook', 'mcp', 'automation', 'worker'] as const

/** The identity local calls run as: who a thread, message or memory note is attributed to without a transport token. */
export const ConfiguredParticipant: Schema.Codec<Participant> = Schema.Struct({ id: Schema.NonEmptyString, kind: Schema.Literals(participantKinds) })

const ScopeChain = Schema.Struct({
  installation: Schema.optionalKey(Schema.String),
  org: Schema.optionalKey(Schema.String),
  user: Schema.optionalKey(Schema.String),
  project: Schema.optionalKey(Schema.String),
  thread: Schema.optionalKey(Schema.String),
})

export const ServerToken = Schema.Struct({ token: SecretReference, participant: ConfiguredParticipant, scope: Schema.optionalKey(ScopeChain) })
export type ServerToken = typeof ServerToken.Type

/**
 * Where an install fetches a plugin (plans/work/cli-core-split.md S2): `maocode:standard` (the signed standard pack that
 * ships beside the binary), `npm:<package>`, `github:<owner>/<repo>[#ref]`, or `workspace:` (this checkout's own package).
 */
const PluginSourceSpec = Schema.String.check(
  Schema.isPattern(/^(?:maocode:standard|workspace:|npm:\S+|github:[\w.-]+\/[\w.-]+(?:#\S+)?)$/u, {
    message: 'expected a plugin source: "maocode:standard", "npm:<package>", "github:<owner>/<repo>" or "workspace:"',
  }),
)

const versionPart = String.raw`(?:0|[1-9]\d*|[xX*])(?:\.(?:0|[1-9]\d*|[xX*])){0,2}(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?`
const versionComparator = String.raw`(?:[\^~]|[<>]=?|=)?v?${versionPart}`
const versionSet = String.raw`(?:${versionPart} - ${versionPart}|${versionComparator}(?: +${versionComparator})*)`

/** An npm-style semver range (`^1.2.0`, `0.4.x`, `>=1.0.0 <2.0.0 || 3.x`): an install resolves it once and pins it in the lock. */
const VersionRange = Schema.String.check(
  Schema.isPattern(new RegExp(String.raw`^\s*${versionSet}(?:\s*\|\|\s*${versionSet})*\s*$`, 'u'), {
    message: 'expected a semver range, such as "^1.2.0", "0.4.x" or ">=1.0.0 <2.0.0"',
  }),
)

/**
 * One plugin's entry: its switch and config, and (S2) the source and range an install fetches it from. A boot reads only
 * `enabled` and `config`; `source` and `version` are read by an install, which pins what it resolved in `plugins.lock.json`.
 */
const BuiltinSettings = Schema.Struct({
  enabled: Schema.optionalKey(Schema.Boolean),
  config: Schema.optionalKey(Schema.Json),
  source: Schema.optionalKey(PluginSourceSpec),
  version: Schema.optionalKey(VersionRange),
}).check(
  Schema.makeFilter(entry =>
    entry.version !== undefined && entry.source === undefined
      ? 'a version range needs a source to resolve it against: add "source" ("maocode:standard", "npm:<package>", "github:<owner>/<repo>" or "workspace:")'
      : undefined,
  ),
)
type BuiltinSettings = typeof BuiltinSettings.Type

const Probation = Schema.Struct({
  windowSeconds: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 86_400 })),
  maxDefects: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1000 })),
})

/** `plugins.isolationNetwork` (installation only): how isolated plugins not granted `net` lose the network. */
const IsolationNetworkFile = Schema.Struct({
  /** A command prefix that denies the network to the command after it. Default: `sandbox-exec` on macOS, `unshare` on Linux. */
  denyWrapper: Schema.optionalKey(Schema.NonEmptyArray(Schema.NonEmptyString)),
  /** With no wrapper available, run them with the network anyway. Default false: they are refused. */
  allowUnenforced: Schema.optionalKey(Schema.Boolean),
})

const ProjectPlugins = Schema.Struct({
  directories: Schema.optionalKey(Schema.Array(Schema.NonEmptyString)),
  load: Schema.optionalKey(PluginLoad),
  /**
   * `file` (default) reloads a plugin when its own file changes, and the files it imports stay as they were loaded for
   * the life of the process. `closure` watches every `.ts` in a plugin source, versions each plugin by its whole relative
   * import graph and loads it through Vite, so editing a helper file a plugin imports answers on the next call. Needs
   * Vite (a maocode checkout), and a reverted version restores plugin files only.
   */
  imports: Schema.optionalKey(PluginImports),
  builtin: Schema.optionalKey(Schema.Record(Schema.String, BuiltinSettings)),
  /** Plugins installed with `plugins.install` (content under `<home>/plugins/<id>/`): `enabled` and `config` per id. */
  installed: Schema.optionalKey(Schema.Record(Schema.String, BuiltinSettings)),
})

const Listen = Schema.Struct({
  host: Schema.optionalKey(Schema.NonEmptyString),
  port: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 65_535 }))),
})

const Millis = (minimum: number, maximum: number) => Schema.Int.check(Schema.isBetween({ minimum, maximum }))
const Enabled = { enabled: Schema.optionalKey(Schema.Boolean) }

/**
 * `fleet.compute`: on-demand workers (plugins/compute). Off unless `enabled`; each provider adapter is switched on by
 * its own `enabled`. Spends money or machine time, so on-demand provisioning from `fleet.run` is a separate switch.
 */
export const ComputeSettings = Schema.Struct({
  ...Enabled,
  idleTtlMs: Schema.optionalKey(Millis(1_000, 7 * 24 * 3_600_000)),
  idleCheckMs: Schema.optionalKey(Millis(100, 3_600_000)),
  enrollTimeoutMs: Schema.optionalKey(Millis(1_000, 3_600_000)),
  drainTimeoutMs: Schema.optionalKey(Millis(0, 3_600_000)),
  onDemand: Schema.optionalKey(OnDemandPolicy),
  local: Schema.optionalKey(
    Schema.Struct({
      ...Enabled,
      homeRoot: Schema.optionalKey(Schema.String),
      nodePath: Schema.optionalKey(Schema.String),
      costMicrosPerHour: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
    }),
  ),
  ssh: Schema.optionalKey(Schema.Struct({ ...Enabled, ...SshComputeOptions.fields })),
  docker: Schema.optionalKey(Schema.Struct({ ...Enabled, ...DockerComputeOptions.fields })),
  hetzner: Schema.optionalKey(Schema.Struct({ ...Enabled, ...HetznerComputeOptions.fields })),
  /** Provider `microvm` (plugins/compute-microvm): microVMs or isolated containers on hosts you own. */
  microvm: Schema.optionalKey(Schema.Struct({ ...Enabled, ...MicrovmComputeOptions.fields })),
  /**
   * Provider `microvm-cloud` (plugins/compute-microvm): a libkrun microVM on Microsandbox's managed cloud, one per
   * machine, driven through a pinned `msb` binary. Off by default: it spends money on someone else's hardware.
   */
  microvmCloud: Schema.optionalKey(Schema.Struct({ ...Enabled, ...MicrovmCloudOptions.fields })),
})
export type ComputeSettings = typeof ComputeSettings.Type

/** `fleet` in the installation file: host the coordinator in the server profile, and how workers reach it. */
export const FleetSettings = Schema.Struct({
  enabled: Schema.optionalKey(Schema.Boolean),
  listen: Schema.optionalKey(Listen),
  /** A worker silent this long loses its lease. Default 10 s. */
  leaseTtlMs: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 50, maximum: 3_600_000 }))),
  /** How often workers heartbeat. Default 1 s; keep it well under the lease. */
  heartbeatMs: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 10, maximum: 600_000 }))),
  /**
   * The default limit of a `fleet.run` or `fleet.exec` command when the caller names none. Default two minutes; a caller
   * that knows it needs longer (an agent turn on a worker) passes its own.
   */
  commandTimeoutMs: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1_000, maximum: 86_400_000 }))),
  /**
   * How `tests.run` starts each test file, here and on a worker: the program, then its arguments, where every element's
   * `{file}` becomes the test path relative to the workspace snapshot root. No shell. Unset runs `node <file>`.
   */
  testCommand: Schema.optionalKey(
    Schema.NonEmptyArray(Schema.String).check(
      Schema.makeFilter(
        (command: ReadonlyArray<string>) =>
          command.some(part => part.includes('{file}')) || 'a test command needs a "{file}" element, for example ["pnpm", "exec", "vitest", "run", "{file}"]',
      ),
    ),
  ),
  /**
   * A worker reporting less free disk than this takes no new work. Default 8192 (8 GiB): the snapshot it would receive
   * must fit on its volume, or the program fails somewhere inside itself instead of at admission. A worker that reports
   * no reading (an older build, a platform this one cannot measure) is still admitted, and `mao fleet workers` shows a
   * dash where its reading would be.
   */
  minFreeDiskMb: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  compute: Schema.optionalKey(ComputeSettings),
})
export type FleetSettings = typeof FleetSettings.Type

/** The default of `federation.peerTimeoutMs`: the same 10 000 as `@maocode/federation` `peerTimeoutDefaultMs`. */
const defaultPeerTimeoutMs = 10_000

/** `federation` in the installation file: publish this installation's identity and peer-facing HTTP app. */
export const FederationSettings = Schema.Struct({
  enabled: Schema.optionalKey(Schema.Boolean),
  /**
   * The URL peers reach this installation at. Default `http://<server.host>:<server.port>`; required when that is not
   * reachable. Behind NAT, the `relays://…/<did>` URL `relay.pair` returns on a peer (the relay built-in must be on).
   */
  publicUrl: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^(?:https?|relays?):\/\/[^\s]+$/))),
  /** What is redacted before anything leaves through federation. Default: on, built-in secret shapes plus the home path as `~`. */
  redaction: Schema.optionalKey(RedactionSettings),
  /**
   * How long one request to a peer may take before it fails as unreachable, in milliseconds. Default 10 000; a wedged
   * peer then costs one deadline instead of holding the call for as long as its socket stays open.
   */
  peerTimeoutMs: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 100, maximum: 120_000 }))),
})
export type FederationSettings = typeof FederationSettings.Type

/** A named user profile (`mao --profile alex`): lower-case letters, digits and dashes. */
export const ProfileName = Schema.String.check(
  Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,39}$/, { message: 'expected a profile name: lower-case letters, digits and dashes, at most 40, such as "alex"' }),
)

export { ProfileParts, type ProfilePart } from './profile-parts.ts'

/** One `use` entry: a profile name, and the parts in brackets when only those should apply. */
export const ProfileExtendsEntry = Schema.NonEmptyString

/** The settings a profile carries: the same plugin switches, plugin configs and approval mode a project may set. */
export const ProfileConfig = Schema.Struct({
  plugins: Schema.optionalKey(ProjectPlugins),
  approvals: Schema.optionalKey(Schema.Struct({ mode: Schema.optionalKey(ApprovalMode) })),
})
export type ProfileConfig = typeof ProfileConfig.Type

/** `.maocode/config.json` in a project: settings a repository may carry. */
export const ProjectConfigFile = Schema.Struct({
  ...ProfileConfig.fields,
  /** The profile this repository suggests; anyone's own choice (`--profile`, `profile.default`) wins over it. */
  profile: Schema.optionalKey(Schema.Struct({ default: Schema.optionalKey(ProfileName) })),
})
export type ProjectConfigFile = typeof ProjectConfigFile.Type

/**
 * An account a profile expects, by reference only: the provider's official CLI profile or a `secret:ALIAS`, never a
 * credential. `@maocode/ai-accounts` reconciles the active profile's declarations into the account store on first use.
 */
export const ProfileAccount = Schema.Struct({
  /** `claude`, `codex`, `opencode`, `copilot` (official CLIs) or `api`. */
  provider: Schema.NonEmptyString,
  /** The account id: what `accounts.list` shows once the declaration is reconciled (adopting a login, or a new profile). */
  name: Schema.NonEmptyString,
  secret: Schema.optionalKey(SecretReference),
  note: Schema.optionalKey(Schema.String),
})
export type ProfileAccount = typeof ProfileAccount.Type

/**
 * The key one embedded snapshot is stored under: `<origin>/<name>`, two profile names. The origin is a local alias this
 * installation chose for where the snapshot came from (`team`, `phone`), never an attested identity, and the name is
 * the profile the other installation exported. A qualified `use` entry resolves against the declaring document's own
 * `imports` only, so a name here never becomes a path, a URL or a store lookup.
 */
const SnapshotKey = Schema.String.check(
  Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,39}\/[a-z0-9][a-z0-9-]{0,39}$/, {
    message: 'expected "<origin>/<name>", two profile names separated by a slash, such as "team/team-default"',
  }),
)
/** How many snapshots one document may embed: a composition of more parents than this is a pack, not a profile. */
const maxImports = 16

/**
 * One profile of another installation, pinned as data: the flattened version 1 envelope `mao profiles export --resolved`
 * writes (its own settings, with every parent already applied), so booting it needs no peer, no network and no code.
 * A snapshot has no parents and no imports of its own — pins, never references — and its `name` is the key's suffix.
 */
export const ProfileSnapshot = Schema.Struct({
  format: Schema.Literal('maocode.profile'),
  version: Schema.Literal(1),
  name: ProfileName,
  description: Schema.optionalKey(Schema.String),
  config: Schema.optionalKey(ProfileConfig),
  /** References only, exactly as a profile declares them: an account name and its provider, never a credential. */
  accounts: Schema.optionalKey(Schema.Array(ProfileAccount)),
})
export type ProfileSnapshot = typeof ProfileSnapshot.Type

/** Every snapshot one document embeds, refused when it is not a `"<origin>/<name>"` key or holds too many. */
const ProfileImports = Schema.Record(SnapshotKey, ProfileSnapshot).check(
  Schema.makeFilter((imports: { readonly [key: string]: ProfileSnapshot }) => {
    const entries = Object.entries(imports)
    if (entries.length > maxImports)
      return `at most ${maxImports} snapshots may be embedded, and this document embeds ${entries.length}: keep one profile per document`
    const mismatched = entries.filter(([key, snapshot]) => key.slice(key.indexOf('/') + 1) !== snapshot.name)
    if (mismatched.length > 0)
      return `${mismatched.map(([key, snapshot]) => `${key} holds a snapshot named ${snapshot.name}`).join(', ')}: an import key is "<origin>/<name>", so its name is the key's suffix`
    return undefined
  }),
)

/**
 * `<project>/.maocode/profiles/<name>.json` (committed: each collaborator adds theirs) or `<home>/profiles/<name>.json`:
 * one person's settings and plugin switches, layered between the installation and the project.
 */
export const UserProfileFile = Schema.Struct({
  format: Schema.Literal('maocode.profile'),
  version: Schema.Literal(1),
  name: ProfileName,
  description: Schema.optionalKey(Schema.String),
  /**
   * One profile this one starts from (`full`, a teammate's), whole; its own values win. Kept as-is: a document that
   * names one parent reads exactly as it always did, and composes as `use: ["full"]`.
   */
  extends: Schema.optionalKey(ProfileName),
  /**
   * The profiles this one is composed from, applied in order: `"full"`, `"web"`, or `"strict[plugins]"` for that
   * profile's plugin switches only. Later entries win, and this document's own values win over all of them. Setting both
   * `extends` and `use` is refused (one parent, or a composition, never both).
   */
  use: Schema.optionalKey(Schema.Array(ProfileExtendsEntry)),
  /**
   * The profiles of another installation this one starts from, pinned by value: `mao profiles export --resolved` of a
   * profile there, embedded under a local alias. A `use` entry `"team/team-default"` names one of them and resolves
   * against this document's map alone, so the boot works offline and never activates a peer's later change.
   */
  imports: Schema.optionalKey(ProfileImports),
  config: Schema.optionalKey(ProfileConfig),
  /** The plugin-manager packs it was built from (their plugins are already in `config`). */
  packs: Schema.optionalKey(Schema.Array(Schema.NonEmptyString)),
  /** A docklayout preset name and a theme name the web app applies when they exist. */
  layout: Schema.optionalKey(Schema.NonEmptyString),
  theme: Schema.optionalKey(Schema.NonEmptyString),
  accounts: Schema.optionalKey(Schema.Array(ProfileAccount)),
  notes: Schema.optionalKey(Schema.Array(Schema.String)),
})
export type UserProfileFile = typeof UserProfileFile.Type

/**
 * The format envelope every `maocode.profile` document carries. Decoded before the document, so a version this build
 * cannot read fails with a named error and a recovery hint instead of a raw Schema message about unknown keys.
 */
export const ProfileEnvelope = Schema.Struct({
  format: Schema.Literal('maocode.profile'),
  version: Schema.Int,
})
export type ProfileEnvelope = typeof ProfileEnvelope.Type

/**
 * The default profile this build ships, from `distribution.json`: a `maocode.profile` document like any other, decoded
 * with the Schema above. It is the base of the stack — beneath the installation, every user profile and the project —
 * and it names the built-in set a release loads (`builtins.ts` reads it too). Nobody selects it, so it is not one of
 * the names `profiles.list` offers.
 */
export const distributionProfile: DistributionProfile = {
  document: Schema.decodeUnknownSync(UserProfileFile)(distributionFile.profile),
  file: 'packages/runtime/distribution.json',
}

export const ProfileSelectedBy = Schema.Literals(['invocation', 'installation-project', 'installation', 'project'])
export type ProfileSelectedBy = typeof ProfileSelectedBy.Type

/** The profile a configuration was built with, and how it was chosen. */
export const ActiveProfile = Schema.Struct({
  name: ProfileName,
  selectedBy: ProfileSelectedBy,
  /** `missing`: a default names a profile that is gone; nothing was layered. */
  source: Schema.Literals(['builtin', 'home', 'project', 'missing']),
  file: Schema.NullOr(Schema.String),
  /** The profiles it extends, nearest first. */
  chain: Schema.Array(Schema.String),
  /** Built-in ids it switches: an id this entry point does not ship is skipped instead of failing the boot. */
  builtinIds: Schema.Array(Schema.String),
})
export type ActiveProfile = typeof ActiveProfile.Type

/** `trust` in the installation file: whether a project's `.maocode/` loads before a human grant. */
export const TrustSettings = Schema.Struct({
  /** `ask` (default) waits for `trust.grant`; `trusted` loads every project's `.maocode/` without asking. */
  default: Schema.optionalKey(Schema.Literals(['ask', 'trusted'])),
  /** Ask again when the project's config, hooks or plugin files changed. Default true. */
  reaskOnChange: Schema.optionalKey(Schema.Boolean),
})
export type TrustSettings = typeof TrustSettings.Type

/** `<home>/config.json`: everything a project file may set, plus the settings only the installation owner may set. */
export const InstallationConfigFile = Schema.Struct({
  ...ProjectConfigFile.fields,
  /** The profile this installation uses by default, and per project (absolute path → name). `--profile` wins over both. */
  profile: Schema.optionalKey(
    Schema.Struct({ default: Schema.optionalKey(ProfileName), projects: Schema.optionalKey(Schema.Record(Schema.String, ProfileName)) }),
  ),
  /** The `mao` CLI: what bare `mao` opens on a terminal, and whether it attaches to the shared server. */
  cli: Schema.optionalKey(CliFileSettings),
  /** `mao tui`: `mouse` turns SGR mouse reporting on (the default) or off; `--mouse` / `--no-mouse` override it. */
  tui: Schema.optionalKey(Schema.Struct({ mouse: Schema.optionalKey(Schema.Boolean) })),
  /** `mao assist`: `releaseBaseUrl` is where the printed one-liner downloads `mao` and where this command reads SHA256SUMS; `--release-url` wins. */
  assist: Schema.optionalKey(Schema.Struct({ releaseBaseUrl: Schema.optionalKey(Schema.NonEmptyString) })),
  participant: Schema.optionalKey(ConfiguredParticipant),
  trust: Schema.optionalKey(TrustSettings),
  fleet: Schema.optionalKey(FleetSettings),
  federation: Schema.optionalKey(FederationSettings),
  plugins: Schema.optionalKey(
    Schema.Struct({
      ...ProjectPlugins.fields,
      probation: Schema.optionalKey(Schema.NullOr(Probation)),
      isolationNetwork: Schema.optionalKey(IsolationNetworkFile),
      /** Plugin history entries kept (default 200); older ones are dropped with the blobs only they used. */
      historyLimit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100_000 }))),
    }),
  ),
  dataDir: Schema.optionalKey(Schema.NonEmptyString),
  sqlite: Schema.optionalKey(Schema.NonEmptyString),
  /** Keyed plans (scoped or matched contributions) each kernel generation keeps before the least recently used is dropped. Default 1024. */
  planCacheCapacity: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1_000_000 }))),
  server: Schema.optionalKey(
    Schema.Struct({
      host: Schema.optionalKey(Schema.NonEmptyString),
      port: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 65_535 }))),
      tokens: Schema.optionalKey(Schema.Array(ServerToken)),
      /**
       * What callers other than the installation's owner may call: operation ids and the groups `@default`, `@ui`,
       * `@admin`, `@tools` (guests and peers carry `@guest` as an extra ceiling of their own). The owner's own
       * credential — the token `mao serve` mints, and the browser sessions it signs in — reaches every operation the
       * local CLI reaches whatever this list says, so listing an id here grants it to a peer, never to the owner.
       */
      expose: Schema.optionalKey(Schema.Array(Schema.NonEmptyString)),
      /** Largest transport request frame (and `POST /invoke` body) in UTF-8 bytes. Default 32 MiB (a 20 MiB attachment as base64); read when the server starts. */
      maxFrameBytes: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1_024, maximum: 64 * 1024 * 1024 }))),
      /** Invocations and streams one transport connection may run at once. Default 256; read when the server starts. */
      maxInFlight: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100_000 }))),
      /**
       * How long a `mao serve` that handed its port to a successor keeps watching it: a successor that dies before it
       * binds or within this window gives the port back to this server. Default 30 s; `NOTRECODE_SERVE_PROBATION_MS` overrides it.
       */
      probationMs: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 3_600_000 }))),
      /**
       * How long `mao serve --restart` waits for the next server to serve before it reports that the old one keeps serving,
       * in milliseconds. Default 120 000 (2 minutes); raise it on a host whose boot is slow.
       */
      restartReadyMs: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1_000, maximum: 3_600_000 }))),
    }),
  ),
  /** `ALIAS → VARIABLE`. The key's `u` flag lets the pattern reach the JSON Schema, so a form keeps the value type. */
  secrets: Schema.optionalKey(Schema.Record(Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_]+$/u)), Schema.NonEmptyString)),
  /** Live-update fan-out (`@maocode/events-bus`): `backend: sqlite` lets every process on this home see every change. */
  events: Schema.optionalKey(EventBusSettings),
  /** The database connection: `storage.sqlite.synchronous` (`normal` by default, `full` syncs every commit). */
  storage: Schema.optionalKey(StorageSettings),
})
export type InstallationConfigFile = typeof InstallationConfigFile.Type

/** Keys a project file may not set: they decide who the installation is, where data lives, who may connect, and where credentials come from. */
const installationOnly = [
  'participant',
  'dataDir',
  'sqlite',
  'planCacheCapacity',
  'server',
  'secrets',
  'fleet',
  'federation',
  'trust',
  'events',
  'storage',
] as const

export const PluginSourceConfig = Schema.Struct({ name: Schema.String, directory: Schema.String })

/** The effective configuration: both files merged, defaults filled, paths absolute. */
export const MaocodeConfig = Schema.Struct({
  home: Schema.String,
  project: Schema.NullOr(Schema.String),
  /** The identity local calls run as; server calls take their participant from the token that authenticated them. */
  participant: ConfiguredParticipant,
  dataDir: Schema.String,
  sqlite: Schema.String,
  planCacheCapacity: Schema.Int,
  plugins: Schema.Struct({
    load: PluginLoad,
    imports: PluginImports,
    sources: Schema.Array(PluginSourceConfig),
    historyDirectory: Schema.String,
    historyLimit: Schema.optional(Schema.Int),
    probation: Schema.NullOr(Probation),
    isolationNetwork: Schema.Struct({ denyWrapper: Schema.NullOr(Schema.Array(Schema.String)), allowUnenforced: Schema.Boolean }),
    builtin: Schema.Record(Schema.String, BuiltinSettings),
    installed: Schema.Record(Schema.String, BuiltinSettings),
  }),
  server: Schema.Struct({
    host: Schema.String,
    port: Schema.Int,
    tokens: Schema.Array(ServerToken),
    expose: Schema.Array(Schema.String),
    maxFrameBytes: Schema.optionalKey(Schema.Int),
    maxInFlight: Schema.optionalKey(Schema.Int),
    probationMs: Schema.optionalKey(Schema.Int),
    /** `mao serve --restart`'s readiness wait (`server.restartReadyMs`), 120 000 by default. */
    restartReadyMs: Schema.Int,
  }),
  fleet: Schema.Struct({
    enabled: Schema.Boolean,
    listen: Schema.Struct({ host: Schema.String, port: Schema.Int }),
    leaseTtlMs: Schema.Int,
    heartbeatMs: Schema.Int,
    /** The default limit of a `fleet.run` or `fleet.exec` command the caller names no limit for. */
    commandTimeoutMs: Schema.Int,
    /** The installation's per-file test argv template; absent runs `node <file>`. */
    testCommand: Schema.optionalKey(Schema.Array(Schema.String)),
    /** Absent: the fleet coordinator's own default (8 GiB). */
    minFreeDiskMb: Schema.optionalKey(Schema.Int),
    compute: Schema.optionalKey(ComputeSettings),
  }),
  federation: Schema.Struct({
    enabled: Schema.Boolean,
    publicUrl: Schema.NullOr(Schema.String),
    peerTimeoutMs: Schema.Int,
    redaction: Schema.optionalKey(RedactionSettings),
  }),
  trust: Schema.Struct({ default: Schema.Literals(['ask', 'trusted']), reaskOnChange: Schema.Boolean }),
  approvals: Schema.Struct({ mode: ApprovalMode }),
  secrets: Schema.Record(Schema.String, Schema.String),
  /** Absent: the in-process bus with its defaults. */
  events: Schema.optional(EventBusSettings),
  storage: Schema.optional(StorageSettings),
  /** The user profile laid over the installation; absent when none is selected. */
  profile: Schema.optionalKey(ActiveProfile),
})
export type MaocodeConfig = typeof MaocodeConfig.Type

/** The effective configuration, for plugin setups and entry points. */
export class RuntimeConfig extends Context.Service<RuntimeConfig, MaocodeConfig>()('maocode/runtime/RuntimeConfig') {}

/** The profile service lives in the contracts so a plugin reads it without depending on this package. */
export { RuntimeLocations, RuntimeProfile } from '@maocode/runtime-contracts/profile'

export class InvalidConfig extends Schema.TaggedError<InvalidConfig>()('InvalidConfig', {
  file: Schema.NullOr(Schema.String),
  message: Schema.String,
  hint: Schema.String,
}) {}

export const invalidConfig = (options: { readonly file: string | null; readonly problem: string; readonly hint: string }) =>
  new InvalidConfig({ file: options.file, hint: options.hint, message: `${options.file ?? 'configuration'}: ${options.problem}. ${options.hint}` })

/** Stands for the built-in default list in `server.expose`, so a config can add to it without copying it. */
export const defaultExposure = '@default'
const defaultPort = 7340

/** The resolved `server` section, written field by field while it is built. */
type ServerSection = { -readonly [Key in keyof MaocodeConfig['server']]: MaocodeConfig['server'][Key] }

/** `server` with its defaults; the optional limits are set only when the file sets them. */
const serverSettings = (file: InstallationConfigFile['server']): MaocodeConfig['server'] => {
  const server: ServerSection = {
    host: file?.host ?? '127.0.0.1',
    port: file?.port ?? defaultPort,
    tokens: file?.tokens ?? [],
    expose: file?.expose ?? [defaultExposure],
    restartReadyMs: file?.restartReadyMs ?? 2 * 60_000,
  }
  if (file?.maxFrameBytes !== undefined) server.maxFrameBytes = file.maxFrameBytes
  if (file?.maxInFlight !== undefined) server.maxInFlight = file.maxInFlight
  if (file?.probationMs !== undefined) server.probationMs = file.probationMs
  return server
}
/** The kernel's own default, repeated so `runtime.info` and `config.get` can show it. */
const defaultPlanCacheCapacity = 1_024

const defaultProbation = { windowSeconds: 120, maxDefects: 3 }

const strictness = (mode: ApprovalMode) => (ApprovalModes.isFullAccess(mode) ? approvalModes.indexOf('full-auto') : approvalModes.indexOf(mode))

/** The source name of an extra plugin directory: stable, so the plugin history keeps its file keys across restarts. */
export class PluginSourceName {
  static readonly of = (directory: string) => `dir-${directory.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '')}`
}

/**
 * Merges the installation file and the project file. Pure, so the rules are testable on their own:
 *
 * 1. Scalars (`plugins.load`): the project wins.
 * 2. `plugins.builtin`: per plugin; the project's `enabled` wins, and its `config` replaces the installation's whole
 *    (plugin configs are never deep-merged, so a project cannot half-change one).
 * 3. `plugins.directories`: installation's, then project's; both default directories are always watched.
 * 4. `approvals.mode`: the stricter of the two, so a cloned repository cannot lower the owner's approvals.
 * 5. `participant`, `dataDir`, `sqlite`, `server`, `secrets`: installation only (a project file setting them is rejected).
 */
export const mergeConfig = (options: {
  readonly home: string
  readonly project: string | null
  readonly installation: InstallationConfigFile
  readonly projectFile: ProjectConfigFile
  readonly join: (...segments: ReadonlyArray<string>) => string
  readonly resolve: (base: string, target: string) => string
}): MaocodeConfig => {
  const installation = options.installation
  const project = options.projectFile
  const dataDir = options.resolve(options.home, installation.dataDir ?? 'data')
  const root = options.project
  const perPlugin = (key: 'builtin' | 'installed') => {
    const ids = new Set([...Object.keys(installation.plugins?.[key] ?? {}), ...Object.keys(project.plugins?.[key] ?? {})])
    return Object.fromEntries([...ids].map(id => [id, { ...installation.plugins?.[key]?.[id], ...project.plugins?.[key]?.[id] }]))
  }
  const installed = perPlugin('installed')
  const extra = (base: string, list: ReadonlyArray<string> | undefined) =>
    (list ?? []).map(directory => options.resolve(base, directory)).map(directory => ({ name: PluginSourceName.of(directory), directory }))
  const directories = [
    { name: 'installation', directory: options.join(options.home, 'plugins') },
    ...(root === null ? [] : [{ name: 'project', directory: options.join(root, '.maocode', 'plugins') }]),
    ...extra(options.home, installation.plugins?.directories),
    ...(root === null ? [] : extra(root, project.plugins?.directories)),
    ...Object.entries(installed)
      .filter(([, settings]) => settings.enabled !== false)
      .map(([id]) => ({ name: `installed-${id}`, directory: options.join(options.home, 'plugins', id) })),
  ]
  const sources = directories.filter((entry, index) => directories.findIndex(other => other.directory === entry.directory) === index)
  // Keys are optional, never `undefined`: a key the project sets replaces the installation's, an absent one keeps it.
  const builtin = perPlugin('builtin')
  const installationMode = installation.approvals?.mode ?? 'ask'
  const projectMode = project.approvals?.mode ?? installationMode
  // The test command and the disk floor stay absent when no file set one: an absent key is the default, `undefined` is not a value.
  const fleetBase = {
    enabled: installation.fleet?.enabled ?? false,
    listen: { host: installation.fleet?.listen?.host ?? '127.0.0.1', port: installation.fleet?.listen?.port ?? 0 },
    leaseTtlMs: installation.fleet?.leaseTtlMs ?? 10_000,
    heartbeatMs: installation.fleet?.heartbeatMs ?? 1_000,
    commandTimeoutMs: installation.fleet?.commandTimeoutMs ?? 120_000,
    ...(installation.fleet?.compute === undefined ? {} : { compute: installation.fleet.compute }),
  }
  const testCommand = installation.fleet?.testCommand
  const withTestCommand = testCommand === undefined ? fleetBase : { ...fleetBase, testCommand }
  const minFreeDiskMb = installation.fleet?.minFreeDiskMb
  const fleet = minFreeDiskMb === undefined ? withTestCommand : { ...withTestCommand, minFreeDiskMb }
  return {
    home: options.home,
    project: options.project,
    participant: installation.participant ?? localParticipant,
    dataDir,
    sqlite: options.resolve(dataDir, installation.sqlite ?? 'maocode.sqlite'),
    planCacheCapacity: installation.planCacheCapacity ?? defaultPlanCacheCapacity,
    plugins: {
      load: project.plugins?.load ?? installation.plugins?.load ?? 'watch',
      imports: project.plugins?.imports ?? installation.plugins?.imports ?? 'file',
      sources,
      historyDirectory: options.join(dataDir, 'plugin-history'),
      historyLimit: installation.plugins?.historyLimit,
      probation: installation.plugins?.probation === undefined ? defaultProbation : installation.plugins.probation,
      isolationNetwork: {
        denyWrapper: installation.plugins?.isolationNetwork?.denyWrapper ?? null,
        allowUnenforced: installation.plugins?.isolationNetwork?.allowUnenforced ?? false,
      },
      builtin,
      installed,
    },
    server: serverSettings(installation.server),
    fleet,
    federation: {
      enabled: installation.federation?.enabled ?? false,
      publicUrl: installation.federation?.publicUrl ?? null,
      peerTimeoutMs: installation.federation?.peerTimeoutMs ?? defaultPeerTimeoutMs,
      ...(installation.federation?.redaction === undefined ? {} : { redaction: installation.federation.redaction }),
    },
    trust: { default: installation.trust?.default ?? 'ask', reaskOnChange: installation.trust?.reaskOnChange ?? true },
    approvals: { mode: strictness(projectMode) < strictness(installationMode) ? projectMode : installationMode },
    secrets: { ...installation.secrets },
    events: installation.events,
    storage: installation.storage,
  }
}

/** Reads one document through the store and decodes it as boot does: unknown keys rejected, forbidden keys named. */
const readDocument = <S extends Schema.Codec<unknown, unknown>>(options: {
  readonly store: ConfigStoreShape
  readonly target: ConfigTarget
  readonly schema: S
  readonly forbidden: ReadonlyArray<string>
  readonly hint: string
}) =>
  Effect.gen(function* () {
    const file = options.store.location(options.target)
    const read = yield* options.store
      .read(options.target)
      .pipe(
        Effect.mapError(error =>
          error.reason === 'malformed'
            ? invalidConfig({ file, problem: error.message.replace(`${file}: `, ''), hint: error.hint })
            : invalidConfig({ file, problem: error.message, hint: error.hint }),
        ),
      )
    if (Option.isNone(read)) return Option.none<{ readonly raw: JsonObject; readonly value: S['Type'] }>()
    const raw = read.value
    const decoded = yield* decodeDocument({ file, raw, schema: options.schema, forbidden: options.forbidden, hint: options.hint })
    return Option.some({ raw, value: decoded })
  })

const decodeDocument = <S extends Schema.Codec<unknown, unknown>>(options: {
  readonly file: string
  readonly raw: JsonObject
  readonly schema: S
  readonly forbidden: ReadonlyArray<string>
  readonly hint: string
}) =>
  Effect.gen(function* () {
    const raw = options.raw
    const misplaced = options.forbidden.filter(key => key in raw)
    if (misplaced.length > 0)
      return yield* invalidConfig({ file: options.file, problem: `${misplaced.join(', ')} cannot be set by a project`, hint: options.hint })
    const decoded = yield* Schema.decodeUnknownEffect(options.schema)(raw, { onExcessProperty: 'error', errors: 'all' }).pipe(
      Effect.mapError(error =>
        invalidConfig({ file: options.file, problem: error.message, hint: 'Fix or remove the reported keys; the runtime README lists every setting.' }),
      ),
    )
    return decoded
  })

/**
 * Where this process keeps its installation data and which project it acts on. The home is `NOTRECODE_HOME`, else
 * `$HOME/.maocode`. A directory whose `.maocode/` is the installation home is not a project (`isInstallationHome`): the
 * project layer would add nothing, so discovery stops and the command runs with no project.
 */
export const runtimePaths = Effect.fn('runtime paths')(function* (options: { readonly project?: string | null | undefined } = {}) {
  const path = yield* Path.Path
  const explicit = yield* Config.option(Config.String('NOTRECODE_HOME'))
  const userHome = yield* Config.option(Config.String('HOME'))
  const home = Option.isSome(explicit)
    ? path.resolve(explicit.value)
    : Option.isSome(userHome)
      ? path.join(userHome.value, '.maocode')
      : yield* invalidConfig({
          file: null,
          problem: 'neither NOTRECODE_HOME nor HOME is set',
          hint: 'Set NOTRECODE_HOME to the directory maocode should keep its data in.',
        })
  if (options.project === null) return { home, project: null }
  const project = path.resolve(options.project ?? '.')
  return { home, project: (yield* isInstallationHome({ home, project })) ? null : project }
})

const shellWord = (word: string) => (/^[\w./:@%+=-]+$/u.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`)

/**
 * What a shell on this machine types to run `mao` against `home`: `mao`, or `NOTRECODE_HOME=<home> mao` when the home is
 * not the default `$HOME/.maocode`, because a shell without it (a systemd unit's home is not the login shell's) asks
 * another installation. A hint copied from a log or a waiting page must reach the installation that printed it.
 */
export const maoCommandFor = Effect.fn('runtime mao command')(function* (options: { readonly home: string }) {
  const path = yield* Path.Path
  const userHome = yield* Config.option(Config.String('HOME')).pipe(Effect.orElseSucceed(() => Option.none<string>()))
  const isDefault = Option.isSome(userHome) && path.resolve(userHome.value, '.maocode') === path.resolve(options.home)
  return isDefault ? 'mao' : `NOTRECODE_HOME=${shellWord(options.home)} mao`
})

/**
 * Whether the project's `.maocode/` is the installation home itself (`mao` run in `$HOME`): its config, profiles and
 * plugins already load as the installation's, and the rest is data (the database, caches, CLI profiles), so the project
 * layer adds nothing and trust reads none of it. `runtimePaths` never returns such a directory as the project. `$HOME`
 * is never a project either, even under another `NOTRECODE_HOME`: its `.maocode/` is the default installation's data.
 */
export const isInstallationHome = Effect.fn('runtime project is home')(function* (options: { readonly home: string; readonly project: string }) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const userHome = yield* Config.option(Config.String('HOME')).pipe(Effect.orElseSucceed(() => Option.none<string>()))
  const canonical = (directory: string) => fs.realPath(directory).pipe(Effect.catchTag('PlatformError', () => Effect.succeed(path.resolve(directory))))
  const own = yield* canonical(path.join(options.project, '.maocode'))
  if (own === (yield* canonical(options.home))) return true
  return Option.isSome(userHome) && own === (yield* canonical(path.join(userHome.value, '.maocode')))
})

/** The installation document: where it lives, what it holds (`{}` when absent) and its decoded value. */
export interface InstallationDocument {
  readonly file: string
  readonly raw: JsonObject
  readonly value: InstallationConfigFile
}

/** A store over this home's files, for callers that pass none (one-shot commands, tests of the merge). */
const defaultStore = (home: string) => ConfigStores.file({ home })

/**
 * Decodes the installation document once. The runtime reads it before deciding whether the project document may load,
 * so it can pass the decoded value to `loadConfig` instead of reading it twice. `store` defaults to `<home>/config.json`.
 */
export const loadInstallation = Effect.fn('runtime installation config')(function* (options: { readonly home: string; readonly store?: ConfigStoreShape }) {
  const store = options.store ?? (yield* defaultStore(options.home))
  const target: ConfigTarget = { scope: 'installation' }
  const read = yield* readDocument({ store, target, schema: InstallationConfigFile, forbidden: [], hint: '' })
  return Option.match(read, {
    onNone: (): InstallationDocument => ({ file: store.location(target), raw: {}, value: {} }),
    onSome: (document): InstallationDocument => ({ file: store.location(target), raw: document.raw, value: document.value }),
  })
})

/** Every profile name the home, the project (when it loads) and the built-ins offer, sorted. */
const profileNames = (options: { readonly store: ConfigStoreShape; readonly project: string | null }) =>
  Effect.gen(function* () {
    const home = yield* options.store.listProfiles({ project: null })
    const project = options.project === null ? [] : yield* options.store.listProfiles({ project: options.project })
    return [...new Set([...UserProfiles.reserved, ...home, ...project])].toSorted()
  })

/** What a refused shared profile says at boot, by kind: the message names the setting it found. */
const sharedProfileProblemText = (problem: SharedProfileProblem) => {
  switch (problem.kind) {
    case 'accounts':
      return `a profile committed in a project carries accounts${problem.path === 'accounts' ? '' : ` (${problem.path})`}`
    case 'secret':
      return `a profile committed in a project carries a secret reference at ${problem.path}`
    case 'model':
      return `a profile committed in a project chooses a model at ${problem.path}`
    case 'machine-path':
      return `a profile committed in a project names a machine path at ${problem.path} (${problem.value ?? ''})`
  }
}

/** What a refused shared profile says next, by kind: the same-named home profile that may carry it instead. */
const sharedProfileProblemHint = (problem: SharedProfileProblem, name: string) => {
  const home = `<home>/profiles/${name}.json`
  switch (problem.kind) {
    case 'accounts':
      return `A shared profile never carries accounts: move them to ${home}, which layers over this one, and keep the committed file to settings and plugin switches.`
    case 'secret':
      return `A shared profile never names a person's secrets: move that setting to ${home}, which layers over this one.`
    case 'model':
      return `A shared profile never chooses a person's models: move that setting to ${home}, which layers over this one.`
    case 'machine-path':
      return `A shared profile never names one machine's files: use a command name or a path inside the project, or move that setting to ${home}, which layers over this one.`
  }
}

/**
 * One stored profile document, decoded as boot decodes it; its `name` must match the name it is stored under. A project
 * profile is shared with every collaborator, so it carries settings only, never a person's accounts, secrets, models or
 * machine paths (`sharedProfileProblem`).
 */
const readProfile = (options: {
  readonly store: ConfigStoreShape
  readonly where: 'home' | 'project'
  readonly project: string | null
  readonly name: string
}) =>
  Effect.gen(function* () {
    if (options.where === 'project' && options.project === null) return Option.none<{ readonly document: UserProfileFile; readonly file: string }>()
    const target: ConfigTarget = { scope: 'profile', name: options.name, project: options.where === 'home' ? null : options.project }
    const file = options.store.location(target)
    const raw = yield* options.store.read(target).pipe(Effect.mapError(error => invalidConfig({ file, problem: error.message, hint: error.hint })))
    if (Option.isNone(raw)) return Option.none<{ readonly document: UserProfileFile; readonly file: string }>()
    // The envelope first: a version this build cannot read is a named problem with a next step, not an unknown-key error.
    const envelope = Option.getOrUndefined(Schema.decodeUnknownOption(ProfileEnvelope)(raw.value))
    if (envelope !== undefined && envelope.version !== 1)
      return yield* new ProfileVersionUnsupported({
        file,
        version: String(envelope.version),
        message: `${file} is a version ${envelope.version} maocode.profile; this maocode reads version 1`,
        hint: 'Update maocode (`mao upgrade`), or ask whoever shared it for a version 1 `mao profiles export`.',
      })
    if (envelope === undefined && 'format' in raw.value && raw.value['format'] !== 'maocode.profile')
      return yield* new ProfileVersionUnsupported({
        file,
        version: JSON.stringify(raw.value['format']),
        message: `${file} is not a maocode.profile document`,
        hint: 'Write `"format": "maocode.profile"` and `"version": 1`, or import the file with `mao profiles import`.',
      })
    const decoded = yield* decodeDocument({ file, raw: raw.value, schema: UserProfileFile, forbidden: [], hint: '' })
    if (decoded.name !== options.name)
      return yield* invalidConfig({
        file,
        problem: `it is stored as ${options.name} but names itself ${decoded.name}`,
        hint: `Rename the file or set "name": "${options.name}".`,
      })
    if (options.where === 'project') {
      const problem = sharedProfileProblem({ document: decoded, project: options.project })
      if (problem !== undefined)
        return yield* invalidConfig({ file, problem: sharedProfileProblemText(problem), hint: sharedProfileProblemHint(problem, options.name) })
    }
    return Option.some({ document: decoded, file })
  })

/**
 * The user profile this load applies (`UserProfiles.select`), with its `extends` chain: `--profile` / `NOTRECODE_PROFILE`
 * (`requested`), else the installation's choice for the project, its default, then the project's suggestion. `project`
 * is `null` when the project does not load: an untrusted repository's profiles are never read. `null` when none is selected.
 */
const loadProfile = Effect.fn('runtime profile load')(function* (options: {
  readonly store: ConfigStoreShape
  readonly project: string | null
  readonly installation: InstallationConfigFile
  readonly projectFile: ProjectConfigFile
  readonly requested?: string | undefined
  /** False when this load was asked for no project at all: a profile it cannot find is `missing`, not an error. */
  readonly strict?: boolean
  /** The project exists but is not trusted: its profiles are not read, and the hint says how to load them. */
  readonly untrustedProject?: string | null
}) {
  const requested = options.requested ?? Option.getOrUndefined(yield* Config.option(Config.String('NOTRECODE_PROFILE')))
  const selection = UserProfiles.select({ requested, installation: options.installation, project: options.project, projectFile: options.projectFile })
  if (selection === null) return null
  if (!Schema.is(ProfileName)(selection.name))
    return yield* invalidConfig({
      file: null,
      problem: `${JSON.stringify(selection.name)} is not a profile name`,
      hint: 'Profile names are lower-case letters, digits and dashes (`mao profiles list` shows them).',
    })
  return yield* UserProfiles.resolve({
    name: selection.name,
    selectedBy: selection.selectedBy,
    read: (where, name) => readProfile({ store: options.store, where, project: options.project, name }),
    available: profileNames({ store: options.store, project: options.project }).pipe(
      Effect.mapError(error => invalidConfig({ file: error.location, problem: error.message, hint: error.hint })),
    ),
    distributionFile: distributionProfile.file,
    ...(options.strict === undefined ? {} : { strict: options.strict }),
  }).pipe(
    Effect.catchTags({
      UserProfileProblem: problem =>
        Effect.fail(
          invalidConfig({
            file: null,
            problem: problem.message,
            hint:
              options.untrustedProject === undefined || options.untrustedProject === null
                ? problem.hint
                : `${options.untrustedProject} is not trusted, so its .maocode/profiles are not read: \`mao trust\` loads them. ${problem.hint}`,
          }),
        ),
      // A composition problem already reads in a person's words: the boot keeps its message and hint, so a broken
      // `use` reaches `mao doctor` and the CLI as one `config_invalid` failure with the same next step.
      ProfileCycle: problem => Effect.fail(invalidConfig({ file: null, problem: problem.message, hint: problem.hint })),
      ProfileMissing: problem => Effect.fail(invalidConfig({ file: null, problem: problem.message, hint: problem.hint })),
      ProfileOverlayIncomplete: problem => Effect.fail(invalidConfig({ file: null, problem: problem.message, hint: problem.hint })),
      ProfileVersionUnsupported: problem => Effect.fail(invalidConfig({ file: problem.file, problem: problem.message, hint: problem.hint })),
    }),
  )
})

/** The effective configuration plus the raw documents it came from (what `config.resolve` names as the source). */
export interface LoadedConfig {
  readonly config: MaocodeConfig
  readonly installation: InstallationDocument
  /** `null` without a project, or when the project is not loaded (untrusted). */
  readonly project: { readonly file: string; readonly raw: JsonObject } | null
  /** The user profile laid over the installation, or `null`. */
  readonly profile: ResolvedProfile | null
}

/**
 * Reads the installation and project documents through `store` (default: the files under the home and the project),
 * decodes each once and merges them (`mergeConfig`). A missing document means defaults. `includeProject: false` never
 * reads the project document (its `.maocode/` is untrusted); the config still names the project, with installation
 * settings only. `safe: true` is the recovery boot: no user profile and no project document, so neither a broken profile
 * nor a broken project config can stop the process.
 */
const loadConfigLayers = Effect.fn('runtime config load')(function* (
  options: {
    readonly project?: string | null | undefined
    /** A preloaded installation document: the runtime decodes it once to resolve project trust before `.maocode/` may load. */
    readonly installation?: InstallationDocument
    /** Default true. False skips the project document entirely. */
    readonly includeProject?: boolean
    readonly store?: ConfigStoreShape
    /** A profile name this load must use (`--profile`); default `NOTRECODE_PROFILE`, then the configured choice. */
    readonly profile?: string | undefined
    /** The recovery boot (`mao --safe`, `NOTRECODE_SAFE=1`): skip the user profile and the project document entirely. */
    readonly safe?: boolean
  } = {},
) {
  const path = yield* Path.Path
  const paths = yield* runtimePaths({ project: options.project })
  const store = options.store ?? (yield* defaultStore(paths.home))
  const installation = options.installation ?? (yield* loadInstallation({ home: paths.home, store }))
  const includeProject = (options.includeProject ?? true) && options.safe !== true
  const projectTarget: ConfigTarget | null = paths.project === null || !includeProject ? null : { scope: 'project', project: paths.project }
  const projectDocument =
    projectTarget === null
      ? Option.none()
      : yield* readDocument({
          store,
          target: projectTarget,
          schema: ProjectConfigFile,
          forbidden: installationOnly,
          hint: `Move them to ${installation.file}: where data lives, who may connect and where secrets come from belong to the installation owner.`,
        })
  const projectFile = Option.match(projectDocument, { onNone: (): ProjectConfigFile => ({}), onSome: document => document.value })
  const profile =
    options.safe === true
      ? null
      : yield* loadProfile({
          store,
          project: projectTarget === null ? null : paths.project,
          installation: installation.value,
          projectFile,
          requested: options.profile,
          strict: paths.project !== null,
          untrustedProject: includeProject ? null : paths.project,
        })
  const merged = {
    ...mergeConfig({
      home: paths.home,
      project: includeProject ? paths.project : null,
      installation: UserProfiles.overlay({ installation: installation.value, distribution: distributionProfile, profile }),
      projectFile,
      join: (...segments) => path.join(...segments),
      resolve: (base, target) => path.resolve(base, target),
    }),
    project: paths.project,
    ...(profile === null ? {} : { profile: profile.active }),
  }
  // Peers reach a federated installation by the URL in its host records: a moving port would make every record wrong.
  if (
    merged.federation.enabled &&
    merged.federation.publicUrl === null &&
    (merged.server.port === 0 || merged.server.host === '0.0.0.0' || merged.server.host === '::')
  )
    return yield* invalidConfig({
      file: installation.file,
      problem: `federation.enabled needs a fixed, reachable address, but server is ${merged.server.host}:${merged.server.port}`,
      hint: 'Set server.port to the fixed port the transport binds, or federation.publicUrl to the URL peers reach this installation at.',
    })
  const loaded: LoadedConfig = {
    config: merged,
    installation,
    project:
      projectTarget === null
        ? null
        : { file: store.location(projectTarget), raw: Option.match(projectDocument, { onNone: (): JsonObject => ({}), onSome: document => document.raw }) },
    profile,
  }
  return loaded
})

/** `ConfigLayers.load` without the raw documents: the effective configuration only. */
export const loadConfig = Effect.fn('runtime config effective')(function* (options: Parameters<typeof loadConfigLayers>[0] = {}) {
  return (yield* loadConfigLayers(options)).config
})

/** Loading with the raw documents kept, for the runtime's live state and `config.resolve` provenance. */
export class ConfigLayers {
  static readonly load = loadConfigLayers
  /** The selected user profile alone, for `profiles.*` and `config.get` provenance. */
  static readonly profile = loadProfile
  static readonly readProfile = readProfile
  static readonly profileNames = profileNames
}
