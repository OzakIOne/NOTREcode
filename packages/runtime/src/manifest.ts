import { PluginSurface } from '@maocode/runtime-contracts/plugin-surface'
import { PluginTag } from '@maocode/runtime-contracts/plugin-tag'
import { SettingsCategory } from '@maocode/runtime-contracts/settings-category'
import { Schema } from 'effect'
import { PluginPlacement, PluginScreenshot } from './schemas.ts'
import { isVersionRange } from './version-range.ts'

/** The plugin API (kernel + runtime contracts) this maocode provides; a manifest pins it with `requires.maocode`. */
export const pluginApiVersion = '1.0.0'

const VersionRange = Schema.String.check(Schema.makeFilter(isVersionRange, { message: 'a version range: 1.2.3, ^1.2, ~1.2, >=1 <2, ^1 || ^2, *' }))

/** Re-exported from `./schemas.ts`: a plugin contract that imports the placement pays only that Schema. */
export { PluginPlacement }

/** What a plugin needs from the machine it runs on; checked before it is enabled. */
const PluginResources = Schema.Struct({
  /** Programs that must be on the `PATH` maocode starts with. */
  binaries: Schema.optionalKey(Schema.Array(Schema.NonEmptyString)),
  /** Environment variables that must be set (and non-empty). Their values are never read into output. */
  env: Schema.optionalKey(
    Schema.Array(
      Schema.String.check(
        Schema.isPattern(/^[A-Za-z_][A-Za-z0-9_]*$/, { message: 'an environment variable name: A-Z, digits and "_", not starting with a digit' }),
      ),
    ),
  ),
  /** Physical memory the machine must have, in MB. */
  memoryMb: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThan(0))),
})

/** How an onboarding step decides it is done: invoke a query and look at its output. */
export const OnboardingCheck = Schema.Struct({
  /** A query operation id, e.g. `models.list`. A step whose check operation is not loaded is reported as unavailable. */
  operation: Schema.NonEmptyString,
  input: Schema.optionalKey(Schema.Json),
  /** A dotted path into the output (`trust.status`, `threads.0.id`); omitted means the whole output. */
  path: Schema.optionalKey(Schema.String),
  /** Done when the value equals one of these. Omitted: done when the value is present (not null, false, 0, "", [] or {}). */
  anyOf: Schema.optionalKey(Schema.Array(Schema.Json)),
})
export type OnboardingCheck = typeof OnboardingCheck.Type

/** A value the user is asked for before the action runs; `{{key}}` in the action's input strings is replaced by it. */
export const OnboardingPrompt = Schema.Struct({
  key: Schema.NonEmptyString,
  label: Schema.NonEmptyString,
  default: Schema.optionalKey(Schema.String),
  choices: Schema.optionalKey(Schema.Array(Schema.String)),
  /**
   * Choices read when the step is checked: a query's output at `path` (an array of strings, or of objects whose `id` is
   * used). They replace `choices`; the first one is the default unless `default` is set.
   */
  choicesFrom: Schema.optionalKey(Schema.Struct({ operation: Schema.NonEmptyString, input: Schema.optionalKey(Schema.Json), path: Schema.String })),
  /**
   * Several choices at once (Raycast's recommended extensions): the answer is the picked values joined by `,`, and the
   * default, unless set, is every choice.
   */
  multiple: Schema.optionalKey(Schema.Boolean),
})
export type OnboardingPrompt = typeof OnboardingPrompt.Type

/** One guided setup step: what to check, and the operation that fixes it. */
export const OnboardingStep = Schema.Struct({
  id: Schema.NonEmptyString,
  title: Schema.NonEmptyString,
  /** What to do when the step is not done; shown with the step on every channel. */
  hint: Schema.NonEmptyString,
  check: OnboardingCheck,
  /**
   * Another check whose pass also settles this step, even when `check` has not: a signed-in subscription answers turns,
   * so the optional API-key step is done on a machine that never needs a paid key. Ignored when its operation is not
   * loaded, because then it cannot say anything about this installation.
   */
  settledBy: Schema.optionalKey(OnboardingCheck),
  action: Schema.optionalKey(
    Schema.Struct({
      operation: Schema.NonEmptyString,
      input: Schema.optionalKey(Schema.Json),
      label: Schema.NonEmptyString,
      prompts: Schema.optionalKey(Schema.Array(OnboardingPrompt)),
    }),
  ),
  /** The shell command doing the same, for people who prefer the terminal. */
  command: Schema.optionalKey(Schema.String),
  /** An optional step never blocks `onboarding.status.complete`. */
  optional: Schema.optionalKey(Schema.Boolean),
  /**
   * `false`: the plugin's own setup (Discover's Enable, `mao plugins add`, `onboarding.status { plugin }`), never the
   * first run (`mao setup`, the setup page): the step needs something a new installation does not have yet, like a relay
   * to deploy. Default `true`.
   */
  firstRun: Schema.optionalKey(Schema.Boolean),
  /**
   * What an unattended setup (`mao setup --yes`) does with this step: `run` its action with the prompt defaults
   * (default), or `leave` it for the user (it reads another tool's data, or widens what code may do).
   */
  unattended: Schema.optionalKey(Schema.Literals(['run', 'leave'])),
})
export type OnboardingStep = typeof OnboardingStep.Type

export const Permission = Schema.Literals(['fs', 'net', 'process', 'secrets', 'operations'])
export type Permission = typeof Permission.Type

/**
 * What an installed plugin asks to do when it runs isolated. The user grants it at install or enable time; the plugin
 * host enforces it (file paths and child processes through Node's permission model, operations and secrets on every
 * request). Paths are absolute or start with `$data` (the plugin's own data directory under the maocode home).
 */
export const PluginAccess = Schema.Struct({
  fs: Schema.optionalKey(
    Schema.Struct({ read: Schema.optionalKey(Schema.Array(Schema.NonEmptyString)), write: Schema.optionalKey(Schema.Array(Schema.NonEmptyString)) }),
  ),
  /** Spawn child processes. */
  process: Schema.optionalKey(Schema.Boolean),
  /** Open network connections. Recorded and shown; Node 24 cannot enforce it (see plans/08-security.md). */
  net: Schema.optionalKey(Schema.Boolean),
  /** Secret aliases (`GITHUB` for `secret:GITHUB`), resolved by the host. */
  secrets: Schema.optionalKey(Schema.Array(Schema.NonEmptyString)),
  /** Operation ids (or `prefix.*`) the plugin invokes. */
  operations: Schema.optionalKey(Schema.Array(Schema.NonEmptyString)),
})
export type PluginAccess = typeof PluginAccess.Type

const CommandWord = Schema.String.check(
  Schema.isPattern(/^[a-z0-9][a-z0-9-]*$/u, { message: 'a command word is lower-case letters, digits and "-", starting with a letter or digit' }),
)
const OperationIds = Schema.Array(Schema.NonEmptyString)
const CliModule = Schema.String.check(
  Schema.isPattern(/^\.\/cli\/[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*$/u, { message: 'a plugin command module is a "./cli/…" package export' }),
)
const TuiModule = Schema.String.check(
  Schema.isPattern(/^\.\/tui\/[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*$/u, { message: 'a plugin screen module is a "./tui/…" package export' }),
)

/**
 * Where a command's positional arguments come from for completion: a fixed vocabulary, or the ids an exposed list
 * operation answers. It is manifest data, so `mao __complete` never loads the command's module.
 */
const ArgumentCompletion = Schema.Union([
  Schema.Literals(['operation', 'thread', 'run', 'agent', 'shell', 'chapter', 'group']),
  Schema.Struct({ list: Schema.NonEmptyString, rows: Schema.optionalKey(Schema.NonEmptyString) }),
])

export const PluginCliCommand = Schema.Struct({
  path: Schema.NonEmptyArray(CommandWord),
  /**
   * The one-letter shorthand this row also answers to (`mao t n` is `mao threads new`), declared here beside the command
   * and never derived from the words around it: the CLI builds the one table these declarations add up to and refuses a
   * letter two commands at one level claim (`command-aliases.ts` in the CLI).
   */
  alias: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^[a-z]$/u, { message: 'an alias is one lower-case letter (mao t l is mao threads list)' }))),
  summary: Schema.NonEmptyString,
  module: CliModule,
  export: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^[a-zA-Z_$][a-zA-Z0-9_$]*$/u, { message: 'an export name is an identifier' }))),
  operations: OperationIds,
  capabilities: Schema.optionalKey(Schema.Array(Schema.NonEmptyString)),
  json: Schema.NonEmptyString,
  replaces: Schema.optionalKey(OperationIds),
  /** Live candidates for the first positional argument (`thread` ids for `threads show`). */
  complete: Schema.optionalKey(ArgumentCompletion),
  /** `false`: a command that streams or owns a process, so it is not offered as a REPL slash command. Default `true`. */
  repl: Schema.optionalKey(Schema.Boolean),
  /**
   * How this command reaches another installation, or why it cannot. `localOnly`: it stays in this process, and its help
   * lists none of `--remote`, `--remote-url`, `--server` (a command that opens the user's editor on this machine's file,
   * say). `url`: its work always runs on a server (`mao fleet enroll` issues a token on the coordinator `mao serve` hosts),
   * so it takes `--remote-url` and `--server` and no `--remote` (that flag places the work a call starts), and the reason
   * says why the work cannot stay here. Omitted, it reaches the installation's running `mao serve` like every generated
   * command.
   */
  remote: Schema.optionalKey(Schema.Union([Schema.Struct({ localOnly: Schema.NonEmptyString }), Schema.Struct({ url: Schema.NonEmptyString })])),
  /**
   * One of the everyday commands `mao --help` lists: the plugin that declares the command says so here, so a plugin's
   * entry points come from its manifest and never from a list inside the CLI.
   */
  featured: Schema.optionalKey(Schema.Boolean),
})
export type PluginCliCommand = typeof PluginCliCommand.Type

const PluginTuiScreen = Schema.Struct({
  screen: CommandWord,
  title: Schema.NonEmptyString,
  slash: Schema.optionalKey(CommandWord),
  module: TuiModule,
  operations: OperationIds,
  /** The screen reads the open thread: the palette and `/slash` offer it only while one is open. */
  needsThread: Schema.optionalKey(Schema.Boolean),
})

/**
 * What a plugin says about itself. Built-ins carry it as data (`builtin({ manifest })`); an installed plugin ships it
 * as `maocode.plugin.json` (or the `maocode` field of its `package.json`); a hot plugin file may export `manifest`.
 */
export const PluginManifest = Schema.Struct({
  id: Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9._-]*$/, { message: 'a plugin id is lower-case letters, digits, ".", "_" or "-"' })),
  name: Schema.optionalKey(Schema.String),
  description: Schema.optionalKey(Schema.String),
  version: Schema.optionalKey(Schema.String),
  /** The Settings heading the Plugins page lists it under; built-ins must declare one (`manifest.test.ts`). */
  area: Schema.optionalKey(SettingsCategory),
  /** What it is about, beyond its area (`agents`, `vcs`, `remote`…): the Plugins page filters by them; built-ins declare at least one. */
  tags: Schema.optionalKey(Schema.Array(PluginTag)),
  /** A design-system icon name; omitted, the page draws its area's glyph. */
  icon: Schema.optionalKey(
    Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9-]*$/u, { message: 'an icon is a design-system icon name: lower-case letters, digits and "-"' })),
  ),
  screenshots: Schema.optionalKey(Schema.Array(PluginScreenshot)),
  /** `true`: maocode cannot run without it, so it cannot be turned off (the plugin manager). */
  core: Schema.optionalKey(Schema.Boolean),
  /** The surfaces it hosts (the web UI, the terminal UI, the MCP server): that surface offers no switch to turn it off. */
  hosts: Schema.optionalKey(Schema.Array(PluginSurface)),
  /** The plugin module, relative to the manifest: its default export is a `definePlugin(...)` plugin. */
  entry: Schema.optionalKey(Schema.NonEmptyString),
  /**
   * What `entry` is. `typescript` (default): a module with a `definePlugin` default export. `stdio`: a program speaking
   * the language host's JSON-lines protocol (run with `command`); `wasm`: an Extism module; `lua`: a Lua script. The last
   * three always run confined to what the user granted (@maocode/language-host).
   */
  kind: Schema.optionalKey(Schema.Literals(['typescript', 'stdio', 'wasm', 'lua'])),
  /** `stdio` only: the program and its arguments, relative to the manifest (`["python3", "plugin.py"]`). Default: `[entry]`. */
  command: Schema.optionalKey(Schema.Array(Schema.NonEmptyString)),
  /**
   * Modules a host loads from this plugin by name, as `./`-relative package exports: the CLI's hidden `__supervisor` entry
   * runs a compiled build's daemon through `supervisor`, so the bootstrap writes the name its manifest declares and never
   * the plugin's package (`tooling/plugin-surfaces` generates the table, and a build without the plugin has no row).
   */
  entries: Schema.optionalKey(
    Schema.Record(
      Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9-]*$/u, { message: 'an entry name is lower-case letters, digits and "-", starting with a letter' })),
      Schema.String.check(Schema.isPattern(/^\.\/[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*$/u, { message: 'an entry module is a "./…" package export' })),
    ),
  ),
  /** The name of the entry module's export holding the config Schema (`configSchema`); built-ins pass the Schema itself. */
  config: Schema.optionalKey(Schema.NonEmptyString),
  requires: Schema.optionalKey(
    Schema.Struct({
      /** Plugin ids this plugin needs, each with an optional version range it was written against. */
      plugins: Schema.optionalKey(Schema.Array(Schema.Union([Schema.NonEmptyString, Schema.Struct({ id: Schema.NonEmptyString, version: VersionRange })]))),
      operations: Schema.optionalKey(Schema.Array(Schema.NonEmptyString)),
      /** The plugin API version this plugin is written against. */
      maocode: Schema.optionalKey(VersionRange),
      resources: Schema.optionalKey(PluginResources),
    }),
  ),
  /** Where it runs. Only `local` has a loader today (plans/14 K6); `worker` and `remote` are recorded and shown. */
  placement: Schema.optionalKey(PluginPlacement),
  capabilities: Schema.optionalKey(
    Schema.Struct({
      /** Operation ids (or `prefix.*`) the plugin serves. */
      operations: Schema.optionalKey(Schema.Array(Schema.NonEmptyString)),
      permissions: Schema.optionalKey(Schema.Array(Permission)),
      access: Schema.optionalKey(PluginAccess),
    }),
  ),
  onboarding: Schema.optionalKey(Schema.Array(OnboardingStep)),
  /** Command and screen discovery never needs the plugin entry. */
  cli: Schema.optionalKey(Schema.Array(PluginCliCommand)),
  tui: Schema.optionalKey(Schema.Array(PluginTuiScreen)),
})
export type PluginManifest = typeof PluginManifest.Type

/**
 * What `maocode.entries` names: the exports of one module a host loads by name, read by that host (the CLI's
 * `__supervisor` entry runs the processes daemon's `runSupervisor`). A module namespace, not its shape: the module owns
 * what it exports, and the host checks the one export it runs.
 */
export type PluginEntryModule = object

/** One required plugin: `range` is `undefined` when the manifest names the id without a version. */
export type RequiredPlugin = { readonly id: string; readonly range: string | undefined }

/** `requires.plugins` as `{ id, range }`; a bare id has no range. */
export const requiredPlugins = (manifest: Pick<PluginManifest, 'requires'>): ReadonlyArray<RequiredPlugin> =>
  (manifest.requires?.plugins ?? []).map(each => (typeof each === 'string' ? { id: each, range: undefined } : { id: each.id, range: each.version }))
