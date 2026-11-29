import { Argument, CliConfig, CliError, CliOutput, Command, Flag, GlobalFlag } from 'effect/cli'
import { Cause, Config, ConfigProvider, Effect, FileSystem, Layer, Logger, Option, Path, References, Stdio } from 'effect'
import { CliVersion } from '@maocode/cli-plugin'
import { type AliasTable, type CommandAlias, commandAliases } from './command-aliases.ts'
import { commandEntry, commandGroups, describeCommand, visibleCommands } from './command-table.ts'
import { contributedRoots } from './contributed-index.ts'
import { contributedTree } from './contributed.ts'
import { type Generated, generatedCommands } from './exposed/commands.ts'
import { generatedFor, leadingSettings, needsCurrent } from './exposed/load.ts'
import { helpTiers } from './help-tiers.ts'
import { isKnownCommand, mistypedCommand } from './obvious-command.ts'
import { cliErrors, type CliFailure, type ErrorCode, errorCodes } from './errors.ts'
import { remoteFlags, targetOf } from './remote-flags.ts'
import type { CliRequirements } from './runtime.ts'
import { Output } from './output.ts'
import { CliSettings, leadingOptions, type SettingsEnvironment, settingsFromArgs } from './settings.ts'
import { version, versionLabel } from './version.ts'

/**
 * Every command imports its implementation on demand, so a command never pays for the others' modules.
 * The runtime already renders an expected failure; this only makes the handler's error type explicit for `Command`.
 */
const runServerCommands = (use: (module: typeof import('./shared-server/commands.ts')) => Effect.Effect<void, CliFailure, CliRequirements>) =>
  run(() => import('./shared-server/commands.ts'), use)

const run = <Module>(
  load: () => Promise<Module>,
  use: (module: Module) => Effect.Effect<unknown, unknown, CliRequirements>,
): Effect.Effect<void, CliFailure, CliRequirements> => Effect.asVoid(Effect.flatMap(Effect.promise(load), use)).pipe(Effect.mapError(cliErrors.renderError))

/**
 * Description from the command table, so `--help`, `mao guide commands` and completion read one source; and the
 * one-letter alias the table declares for this word, so the parser's own help prints `threads, t` and a command that has
 * a shorthand says so in its own help (`Shorthand: mao t l`).
 */
const described =
  (path: string) =>
  <Name extends string, Input, ContextInput, E, R>(command: Command.Command<Name, Input, ContextInput, E, R>) => {
    const alias = commandAliases.declaredOnly.of(path)
    const summary = describeCommand(path)
    const named = alias === undefined ? command : Command.withAlias(command, alias)
    return named.pipe(Command.withDescription(summary), Command.withShortDescription(commandEntry(path)?.summary ?? summary))
  }

/** Mirrors the memory contract literals; the operation schemas stay the source of truth. */
const operationKinds = ['query', 'mutation', 'stream', 'subscription'] as const
const outputFormats = ['text', 'json', 'stream-json'] as const
const permissionModes = ['ask', 'auto-edit', 'full-access', 'full-auto'] as const
const shells = ['bash', 'zsh', 'fish'] as const

/** Mirrors `wakeSources` in `@maocode/triggers`. */
const wakeSources = ['timer', 'cron', 'run', 'thread', 'process', 'tests', 'event', 'poll', 'script', 'pr', 'webhook'] as const

/** Global settings, accepted before or after any command. Their values are read from argv before parsing (`settings.ts`). */
const jsonSetting = GlobalFlag.Setting('json')({
  flag: Flag.Boolean('json').pipe(
    Flag.withDefault(false),
    Flag.withDescription('Results as JSON on stdout (the bare operation output; JSONL for streams); failures as a JSON envelope on stderr.'),
  ),
})
const quietSetting = GlobalFlag.Setting('quiet')({
  flag: Flag.Boolean('quiet').pipe(Flag.withAlias('q'), Flag.withDefault(false), Flag.withDescription('No human success output; JSON and errors unchanged.')),
})
const noColorSetting = GlobalFlag.Setting('no-color')({
  flag: Flag.Boolean('no-color').pipe(Flag.withDefault(false), Flag.withDescription('No ANSI styling (also NO_COLOR or TERM=dumb).')),
})
const verboseSetting = GlobalFlag.Setting('verbose')({
  flag: Flag.Boolean('verbose').pipe(
    Flag.withDefault(false),
    Flag.withDescription("Also show the run's own trace on stderr ([run activity …], queued/running); a normal turn shows only its answer."),
  ),
})

const safeSetting = GlobalFlag.Setting('safe')({
  flag: Flag.Boolean('safe').pipe(
    Flag.withDefault(false),
    Flag.withDescription('Recovery boot: core plugins only, no user profile, no project config, no plugin files (same as MAOCODE_SAFE=1).'),
  ),
})

/** JSON input for an operation: the positional argument, `--input`, or `-` for stdin. Absent means `{}`. */
const operationInput = {
  operation: Argument.String('operation').pipe(Argument.withDescription('Operation id, e.g. threads.list (`mao ops list`).')),
  input: Argument.optional(Argument.String('input')).pipe(Argument.withDescription('JSON input, or - to read it from stdin. Defaults to {}.')),
  inputFlag: Flag.optional(Flag.String('input')).pipe(Flag.withDescription('JSON input (same as the argument); - reads stdin.')),
}

const inputOf = (config: { readonly input: Option.Option<string>; readonly inputFlag: Option.Option<string> }) =>
  Option.getOrElse(
    Option.orElse(config.inputFlag, () => config.input),
    () => '{}',
  )

/** `ops run` takes the two remote flags too: the operation it names exists on the server as well. */
const opsRun = Command.make('run', { ...operationInput, ...remoteFlags }, config =>
  run(
    () => import('./commands/ops.ts'),
    module => module.ops.run({ operation: config.operation, input: inputOf(config), target: targetOf(config) }),
  ),
).pipe(described('ops run'))

/** `ops watch` takes the two remote flags too: the stream then rides the server's WebSocket transport. */
const opsWatch = Command.make('watch', { ...operationInput, ...remoteFlags }, config =>
  run(
    () => import('./commands/ops.ts'),
    module => module.ops.watch({ operation: config.operation, input: inputOf(config), target: targetOf(config) }),
  ),
).pipe(described('ops watch'))

/** `ops explain` also takes the two remote flags: the plan it shows can be the running server's. */
const opsExplain = Command.make('explain', { ...operationInput, ...remoteFlags }, config =>
  run(
    () => import('./commands/ops.ts'),
    module => module.ops.explain({ operation: config.operation, input: inputOf(config), target: targetOf(config) }),
  ),
).pipe(described('ops explain'))

const kindFlag = Flag.optional(Flag.Literals('kind', operationKinds)).pipe(Flag.withDescription('query | mutation | stream | subscription.'))

const ops = Command.make('ops', { kind: kindFlag }, config =>
  run(
    () => import('./commands/ops.ts'),
    module => module.ops.list({ kind: Option.getOrUndefined(config.kind) }),
  ),
).pipe(
  described('ops'),
  Command.withAlias('op'),
  Command.withSubcommands([
    Command.make('list', { kind: kindFlag }, config =>
      run(
        () => import('./commands/ops.ts'),
        module => module.ops.list({ kind: Option.getOrUndefined(config.kind) }),
      ),
    ).pipe(described('ops list')),
    Command.make('describe', { operation: operationInput.operation }, config =>
      run(
        () => import('./commands/ops.ts'),
        module => module.ops.describe(config.operation),
      ),
    ).pipe(described('ops describe')),
    opsRun,
    opsWatch,
    opsExplain,
    Command.make(
      'exposed',
      {
        refresh: Flag.Boolean('refresh').pipe(
          Flag.withDefault(false),
          Flag.withDescription('Boot the runtime and rewrite the manifest now (it is rebuilt on its own when a config, trust or plugin file changes).'),
        ),
      },
      config =>
        run(
          () => import('./exposed/report.ts'),
          module => module.exposedReport({ refresh: config.refresh }),
        ),
    ).pipe(described('ops exposed')),
  ]),
)

const agentFlag = Flag.optional(Flag.String('agent')).pipe(Flag.withDescription('Agent id (default: the configured default agent).'))
const modelFlag = Flag.optional(Flag.String('model')).pipe(
  Flag.withDescription('Model id, e.g. anthropic/claude-sonnet-4-5, or offline/default to try without an account.'),
)
const yesFlag = Flag.Boolean('yes').pipe(Flag.withDefault(false), Flag.withDescription('Approve every parked tool call without asking.'))
const workspaceFlag = Flag.Boolean('workspace').pipe(Flag.withDefault(false), Flag.withDescription("Create the new thread's JJ workspace together with it."))

const chat = Command.make(
  'chat',
  {
    thread: Argument.String('thread').pipe(Argument.withDescription('Thread id, or "new" to create one titled from the message.')),
    message: Argument.String('message').pipe(Argument.withDescription('The message to post before the turn starts.')),
    agent: agentFlag,
    model: modelFlag,
    yes: yesFlag,
    workspace: workspaceFlag,
    attach: Flag.String('attach').pipe(
      Flag.atLeast(0),
      Flag.withDescription('Send a file with the message (repeatable): images and PDFs reach vision models, any file is kept as an artifact.'),
    ),
    ...remoteFlags,
  },
  config =>
    run(
      () => import('./commands/chat.ts'),
      module =>
        module.runChat({
          thread: config.thread,
          message: config.message,
          agent: Option.getOrUndefined(config.agent),
          model: Option.getOrUndefined(config.model),
          yes: config.yes,
          workspace: config.workspace,
          attach: config.attach,
          target: targetOf(config),
        }),
    ),
).pipe(described('chat'))

const runs = (generated: Generated) =>
  Command.make('runs').pipe(
    described('runs'),
    generatedCommands.withGenerated(generated, 'runs', [
      Command.make(
        'watch',
        {
          runId: Argument.optional(Argument.String('id')).pipe(Argument.withDescription('Run id; omitted follows every run.')),
          after: Flag.optional(Flag.Int('after')).pipe(Flag.withDescription('Resume after this cursor (the last `cursor` you saw).')),
          ...remoteFlags,
        },
        config =>
          run(
            () => import('./commands/runs.ts'),
            module => module.runs.watch({ runId: Option.getOrUndefined(config.runId), after: Option.getOrUndefined(config.after), target: targetOf(config) }),
          ),
      ).pipe(described('runs watch')),
    ]),
  )

const drop = (generated: Generated) =>
  Command.make('drop', { ...remoteFlags }, config =>
    run(
      () => import('./commands/drop.ts'),
      module => module.drop.overview(targetOf(config)),
    ),
  ).pipe(
    described('drop'),
    generatedCommands.withGenerated(generated, 'drop', [
      Command.make(
        // The bare form sends: `mao drop <target> [file|-]`. It stands in for the generated `drop send`, so the entry is
        // the group's own path, which the tree also holds.
        'send',
        {
          target: Argument.String('target').pipe(
            Argument.withDescription('A target from `mao drop targets`: a device, a person in a thread, or another installation.'),
          ),
          source: Argument.optional(Argument.String('file')).pipe(
            Argument.withDescription('The file to send, or `-` for stdin. Omitted on a terminal, nothing is sent; omitted in a pipe, stdin is the text.'),
          ),
          secret: Flag.Boolean('secret').pipe(
            Flag.withDefault(false),
            Flag.withDescription('Send a secret: typed at a hidden prompt or piped on stdin, never as an argument, and sealed before it leaves this machine.'),
          ),
          note: Flag.optional(Flag.String('note')).pipe(Flag.withDescription('One line the recipient sees in the notification (never the payload).')),
          ttl: Flag.optional(Flag.Int('ttl')).pipe(Flag.withDescription('Seconds before the drop expires (60 to 604800; default from `drop.ttlSeconds`).')),
          thread: Flag.optional(Flag.String('thread')).pipe(Flag.withDescription('Only look for the target in this thread.')),
          ...remoteFlags,
        },
        config =>
          run(
            () => import('./commands/drop.ts'),
            module =>
              module.drop.send(targetOf(config), {
                target: config.target,
                source: Option.getOrUndefined(config.source),
                secret: config.secret,
                note: Option.getOrUndefined(config.note),
                ttlSeconds: Option.getOrUndefined(config.ttl),
                thread: Option.getOrUndefined(config.thread),
              }),
          ),
      ).pipe(described('drop send')),
      Command.make(
        'targets',
        {
          query: Argument.optional(Argument.String('query')).pipe(Argument.withDescription('Filter by label or id.')),
          thread: Flag.optional(Flag.String('thread')).pipe(Flag.withDescription('Only the people of this thread.')),
          limit: Flag.optional(Flag.Int('limit')).pipe(Flag.withDescription('How many candidates at most (1 to 200).')),
          ...remoteFlags,
        },
        config =>
          run(
            () => import('./commands/drop.ts'),
            module =>
              module.drop.targets(targetOf(config), {
                query: Option.getOrUndefined(config.query),
                thread: Option.getOrUndefined(config.thread),
                limit: Option.getOrUndefined(config.limit),
              }),
          ),
      ).pipe(described('drop targets')),
      Command.make(
        'list',
        {
          box: Flag.optional(Flag.Literals('box', ['inbox', 'outbox'] as const)).pipe(
            Flag.withDescription('`inbox` (default) is what arrived, `outbox` what you sent.'),
          ),
          limit: Flag.optional(Flag.Int('limit')).pipe(Flag.withDescription('How many rows at most (1 to 200).')),
          ...remoteFlags,
        },
        config =>
          run(
            () => import('./commands/drop.ts'),
            module =>
              module.drop.list(targetOf(config), {
                box: Option.getOrElse(config.box, () => 'inbox' as const),
                limit: Option.getOrUndefined(config.limit),
              }),
          ),
      ).pipe(described('drop list')),
      Command.make(
        'open',
        {
          id: Argument.String('id').pipe(Argument.withDescription('Drop id from `mao drop list`.')),
          save: Flag.optional(Flag.String('save')).pipe(Flag.withDescription('Directory a file drop is written to (default: this one).')),
          force: Flag.Boolean('force').pipe(Flag.withDefault(false), Flag.withDescription('Overwrite an existing file.')),
          ...remoteFlags,
        },
        config =>
          run(
            () => import('./commands/drop.ts'),
            module =>
              module.drop.open(targetOf(config), {
                id: config.id,
                save: Option.getOrUndefined(config.save),
                force: config.force,
              }),
          ),
      ).pipe(described('drop open')),
      Command.make('watch', { ...remoteFlags }, config =>
        run(
          () => import('./commands/drop.ts'),
          module => module.drop.watch(targetOf(config)),
        ),
      ).pipe(described('drop watch')),
      Command.make(
        'accept',
        {
          id: Argument.String('id').pipe(Argument.withDescription('Drop id of the secret to store.')),
          alias: Flag.optional(Flag.String('alias')).pipe(Flag.withDescription('Secret alias to store it under (letters, digits and underscore).')),
          ...remoteFlags,
        },
        config =>
          run(
            () => import('./commands/drop.ts'),
            module => module.drop.accept(targetOf(config), { id: config.id, alias: Option.getOrUndefined(config.alias) }),
          ),
      ).pipe(described('drop accept')),
      Command.make(
        'decline',
        {
          id: Argument.String('id').pipe(Argument.withDescription('Drop id to decline.')),
          ...remoteFlags,
        },
        config =>
          run(
            () => import('./commands/drop.ts'),
            module => module.drop.decline(targetOf(config), { id: config.id }),
          ),
      ).pipe(described('drop decline')),
      Command.make(
        'revoke',
        {
          id: Argument.String('id').pipe(Argument.withDescription('Drop id you sent, not yet opened.')),
          ...remoteFlags,
        },
        config =>
          run(
            () => import('./commands/drop.ts'),
            module => module.drop.revoke(targetOf(config), { id: config.id }),
          ),
      ).pipe(described('drop revoke')),
    ]),
  )

const drafts = (generated: Generated) =>
  Command.make('drafts').pipe(
    described('drafts'),
    generatedCommands.withGenerated(generated, 'drafts', [
      Command.make(
        'watch',
        {
          draftId: Argument.String('id').pipe(Argument.withDescription('Draft id.')),
          after: Flag.optional(Flag.Int('after')).pipe(Flag.withDescription('Resume after this seq (the last `seq` you saw).')),
          ...remoteFlags,
        },
        config =>
          run(
            () => import('./commands/drafts.ts'),
            module => module.drafts.watch({ draftId: config.draftId, after: Option.getOrUndefined(config.after), target: targetOf(config) }),
          ),
      ).pipe(described('drafts watch')),
    ]),
  )

const serveInstall = Command.make(
  'install',
  {
    now: Flag.Boolean('now').pipe(
      Flag.withDefault(false),
      Flag.withDescription('Enable and start the unit now (`systemctl --user enable --now`, or `launchctl bootstrap`).'),
    ),
    remove: Flag.Boolean('remove').pipe(
      Flag.withDefault(false),
      Flag.withDescription('Disable and delete the unit, then stop the process supervisor it left running (`mao processes shutdown --yes`).'),
    ),
    dir: Flag.optional(Flag.String('dir')).pipe(
      Flag.withDescription('Write (or with --remove, delete) the unit here instead of the user service directory; never touches systemctl or launchctl.'),
    ),
    host: Flag.optional(Flag.String('host')).pipe(Flag.withDescription('Address the unit serves instead of server.host from config.')),
    port: Flag.optional(Flag.Int('port')).pipe(Flag.withDescription('Port the unit serves instead of server.port from config.')),
    project: Flag.optional(Flag.String('project')).pipe(
      Flag.withDescription("Directory the server treats as its project instead of the installation home (the unit's WorkingDirectory and MAOCODE_PROJECT)."),
    ),
    profile: Flag.optional(Flag.String('profile')).pipe(
      Flag.withDescription(
        "User profile the unit starts on (`--profile <name>` in its ExecStart) instead of the installation's own choice; refused when nothing declares that name. `mao profile list` shows them.",
      ),
    ),
  },
  config =>
    run(
      () => import('./commands/serve-install.ts'),
      module =>
        module.installServe({
          now: config.now,
          remove: config.remove,
          directory: Option.getOrUndefined(config.dir),
          host: Option.getOrUndefined(config.host),
          port: Option.getOrUndefined(config.port),
          project: Option.getOrUndefined(config.project),
          profile: Option.getOrUndefined(config.profile),
        }),
    ),
).pipe(described('serve install'))

const serve = Command.make(
  'serve',
  {
    port: Flag.optional(Flag.Int('port')).pipe(Flag.withDescription('Port to bind instead of server.port from config.')),
    host: Flag.optional(Flag.String('host')).pipe(
      Flag.withDescription(
        'Address to bind instead of server.host. Loopback or a tailnet address with no server.tokens mints the owner token; anything else refuses.',
      ),
    ),
  },
  config =>
    run(
      () => import('./commands/serve.ts'),
      module => module.runServe({ port: Option.getOrUndefined(config.port), host: Option.getOrUndefined(config.host) }),
    ),
).pipe(described('serve'), Command.withSubcommands([serveInstall]))

/**
 * The shared terminal server's hidden entry point: one daemon per home, build and secret set, spawned on demand by the
 * first terminal (`apps/cli/src/shared-server/daemon.ts`). Its status/stop/reload commands are user-facing and land with
 * the attach chunk; `mao server run` itself is not something a person types.
 */
const serverRun = Command.make('run', {}, () =>
  run(
    () => import('./shared-server/daemon.ts'),
    module => module.runServer(),
  ),
).pipe(described('server run'))

/** The confirmation `--now` needs: the shared server's turns are interrupted, so it never happens unasked. */
const serverYesFlag = Flag.Boolean('yes').pipe(Flag.withDefault(false), Flag.withDescription('Answer the confirmation `--now` asks.'))
const serverNowFlag = Flag.Boolean('now').pipe(
  Flag.withDefault(false),
  Flag.withDescription('Interrupt the turns it runs: SIGTERM, then SIGKILL ten seconds later. Asks first; `--yes` answers.'),
)
const serverProjectArgument = Argument.optional(Argument.String('project')).pipe(Argument.withDescription("A project path (default: this shell's project)."))

const serverStatus = Command.make('status', {}, () => runServerCommands(module => module.serverCommands.status())).pipe(described('server status'))

const serverStop = Command.make('stop', { now: serverNowFlag, yes: serverYesFlag }, config =>
  runServerCommands(module => module.serverCommands.stop({ now: config.now, yes: config.yes })),
).pipe(described('server stop'))

const serverRestart = Command.make('restart', {}, () => runServerCommands(module => module.serverCommands.restart())).pipe(described('server restart'))

const serverReload = Command.make('reload', { project: serverProjectArgument, now: serverNowFlag, yes: serverYesFlag }, config =>
  runServerCommands(module => module.serverCommands.reload({ path: Option.getOrUndefined(config.project), now: config.now, yes: config.yes })),
).pipe(described('server reload'))

const serverUnload = Command.make('unload', { project: serverProjectArgument }, config =>
  runServerCommands(module => module.serverCommands.unload({ path: Option.getOrUndefined(config.project) ?? '.' })),
).pipe(described('server unload'))

/**
 * The `server` group: its own subcommands, then the generated reads under it (`mao server clients`,
 * `mao server history`). Without the generated half, `mao server history` was a suggestion the parser refused, since the
 * activity timeline names it as the way into server sessions.
 */
const server = (generated: Generated) =>
  Command.make('server').pipe(
    described('server'),
    generatedCommands.withGenerated(generated, 'server', [serverRun, serverStatus, serverStop, serverRestart, serverReload, serverUnload]),
  )

const pluginIdArgument = Argument.String('id').pipe(Argument.withDescription('Plugin id (`mao plugins list`).'))
const projectScopeFlag = Flag.Boolean('project').pipe(
  Flag.withDefault(false),
  Flag.withDescription("Write this project's .maocode/config.json instead of the installation's."),
)
const sourceArgument = Argument.String('source').pipe(
  Argument.withDescription('A local directory, a git URL (git+https://…, github:owner/repo, …/repo.git; #ref for a branch, tag or commit) or npm:<package>.'),
)
const subpathFlag = Flag.optional(Flag.String('path')).pipe(Flag.withDescription('Subdirectory of the source that holds the plugin.'))

const pluginsModule = () => import('./commands/plugins.ts')

/** What the user accepts for an installed plugin; the command asks for anything the plugin requests beyond it. */
const grantFlags = {
  grant: Flag.String('grant').pipe(
    Flag.atLeast(0),
    Flag.withDescription('Accept one permission (fs.read:<path>, fs.write:<path>, process, net, secret:<ALIAS>, operation:<id>, trusted); repeatable.'),
  ),
  yes: Flag.Boolean('yes').pipe(Flag.withDefault(false), Flag.withDescription('Accept every permission the plugin requests without asking.')),
}

const pluginManagerCommands = [
  Command.make(
    'list',
    { query: Argument.optional(Argument.String('query')).pipe(Argument.withDescription('Filter by id, name or description.')), ...remoteFlags },
    config => run(pluginsModule, module => module.plugins.list({ query: Option.getOrUndefined(config.query), target: targetOf(config) })),
  ).pipe(described('plugins list')),
  Command.make(
    'install',
    {
      source: sourceArgument,
      path: subpathFlag,
      disabled: Flag.Boolean('disabled').pipe(Flag.withDefault(false), Flag.withDescription('Install without enabling it.')),
      ...grantFlags,
      ...remoteFlags,
    },
    config =>
      run(pluginsModule, module =>
        module.plugins.install({
          source: config.source,
          path: Option.getOrUndefined(config.path),
          disabled: config.disabled,
          onboard: false,
          grant: config.grant,
          yes: config.yes,
          target: targetOf(config),
        }),
      ),
  ).pipe(described('plugins install')),
  Command.make('add', { source: sourceArgument, path: subpathFlag, ...grantFlags, ...remoteFlags }, config =>
    run(pluginsModule, module =>
      module.plugins.install({
        source: config.source,
        path: Option.getOrUndefined(config.path),
        disabled: false,
        onboard: true,
        grant: config.grant,
        yes: config.yes,
        target: targetOf(config),
      }),
    ),
  ).pipe(described('plugins add')),
  Command.make(
    'update',
    {
      id: Argument.optional(Argument.String('id')).pipe(Argument.withDescription('Plugin id; default: every installed plugin.')),
      ...grantFlags,
      ...remoteFlags,
    },
    config =>
      run(pluginsModule, module =>
        module.plugins.update({ id: Option.getOrUndefined(config.id), grant: config.grant, yes: config.yes, target: targetOf(config) }),
      ),
  ).pipe(described('plugins update')),
  Command.make('info', { id: pluginIdArgument, ...remoteFlags }, config =>
    run(pluginsModule, module => module.plugins.info({ id: config.id, target: targetOf(config) })),
  ).pipe(described('plugins info')),
  Command.make(
    'permissions',
    { id: Argument.optional(Argument.String('id')).pipe(Argument.withDescription('Plugin id; default: every plugin.')), ...remoteFlags },
    config => run(pluginsModule, module => module.plugins.permissions({ id: Option.getOrUndefined(config.id), target: targetOf(config) })),
  ).pipe(described('plugins permissions')),
  Command.make(
    'remove',
    {
      id: pluginIdArgument,
      yes: Flag.Boolean('yes').pipe(Flag.withDefault(false), Flag.withDescription('Remove without asking.')),
      ...remoteFlags,
    },
    config => run(pluginsModule, module => module.plugins.remove({ id: config.id, yes: config.yes, target: targetOf(config) })),
  ).pipe(described('plugins remove')),
  Command.make('enable', { id: pluginIdArgument, project: projectScopeFlag, ...grantFlags, ...remoteFlags }, config =>
    run(pluginsModule, module =>
      module.plugins.toggle({
        id: config.id,
        project: config.project,
        enabled: true,
        grant: config.grant,
        yes: config.yes,
        target: targetOf(config),
      }),
    ),
  ).pipe(described('plugins enable')),
  Command.make('disable', { id: pluginIdArgument, project: projectScopeFlag, ...remoteFlags }, config =>
    run(pluginsModule, module =>
      module.plugins.toggle({ id: config.id, project: config.project, enabled: false, grant: [], yes: false, target: targetOf(config) }),
    ),
  ).pipe(described('plugins disable')),
  Command.make(
    'configure',
    {
      id: pluginIdArgument,
      config: Argument.optional(Argument.String('config')).pipe(Argument.withDescription('The config as JSON, or - to read it from stdin.')),
      project: projectScopeFlag,
      reset: Flag.Boolean('reset').pipe(Flag.withDefault(false), Flag.withDescription("Remove the config: the plugin's defaults apply.")),
      ...remoteFlags,
    },
    config =>
      run(pluginsModule, module =>
        module.plugins.configure({
          id: config.id,
          config: Option.getOrUndefined(config.config),
          project: config.project,
          reset: config.reset,
          target: targetOf(config),
        }),
      ),
  ).pipe(described('plugins configure')),
  Command.make('onboarding', { id: pluginIdArgument, ...remoteFlags }, config =>
    run(pluginsModule, module => module.plugins.onboarding({ id: config.id, target: targetOf(config) })),
  ).pipe(described('plugins onboarding')),
]

const plugins = (generated: Generated) =>
  Command.make('plugins').pipe(
    described('plugins'),
    generatedCommands.withGenerated(generated, 'plugins', [
      Command.make(
        'revert',
        {
          id: Argument.String('id').pipe(Argument.withDescription('History entry id from `mao plugins history`, as it prints it (`#4`) or bare (`4`).')),
          restoreFiles: Flag.Boolean('restore-files').pipe(
            Flag.withDefault(false),
            Flag.withDescription('Overwrite the plugin files on disk with that version (needed after a restart).'),
          ),
          ...remoteFlags,
        },
        config =>
          run(
            () => import('./commands/plugins.ts'),
            module => module.runPluginsRevert({ id: config.id, restoreFiles: config.restoreFiles, target: targetOf(config) }),
          ),
      ).pipe(described('plugins revert')),
      Command.make('forget', { ...remoteFlags }, config => run(pluginsModule, module => module.runPluginsForget(targetOf(config)))).pipe(
        described('plugins forget'),
      ),
      ...pluginManagerCommands,
    ]),
  )

const packsModule = () => import('./commands/packs.ts')
const commaList = (value: string) =>
  value
    .split(',')
    .map(item => item.trim())
    .filter(item => item.length > 0)
const optionalList = (value: Option.Option<string>) => Option.match(value, { onNone: () => [], onSome: commaList })
const packArgument = Argument.String('pack').pipe(
  Argument.withDescription(
    'A pack name (`mao packs list`), a pack .json file, - for stdin, a directory (maocode.pack.json, a Claude Code plugin or marketplace) or a git URL.',
  ),
)
const marketplacePluginFlag = Flag.optional(Flag.String('plugin')).pipe(Flag.withDescription('The plugin to take from a Claude Code marketplace.'))
const packSubpathFlag = Flag.optional(Flag.String('path')).pipe(Flag.withDescription('Subdirectory of a git source that holds the pack.'))
const packGrantFlag = Flag.String('grant').pipe(
  Flag.atLeast(0),
  Flag.withDescription(
    'Grant one permission to the plugins the pack installs (fs.read:<path>, process, net, secret:<ALIAS>, operation:<id>, trusted); repeatable.',
  ),
)

const packs = (generated: Generated) =>
  Command.make('packs').pipe(
    described('packs'),
    generatedCommands.withGenerated(generated, 'packs', [
      Command.make('preview', { pack: packArgument, plugin: marketplacePluginFlag, path: packSubpathFlag, project: projectScopeFlag, ...remoteFlags }, config =>
        run(packsModule, module =>
          module.packs.preview({
            pack: config.pack,
            plugin: Option.getOrUndefined(config.plugin),
            path: Option.getOrUndefined(config.path),
            project: config.project,
            target: targetOf(config),
          }),
        ),
      ).pipe(described('packs preview')),
      Command.make(
        'install',
        {
          pack: packArgument,
          plugin: marketplacePluginFlag,
          path: packSubpathFlag,
          yes: Flag.Boolean('yes').pipe(Flag.withDefault(false), Flag.withDescription('Install without showing the preview and asking.')),
          project: projectScopeFlag,
          grant: packGrantFlag,
          ...remoteFlags,
        },
        config =>
          run(packsModule, module =>
            module.packs.install({
              pack: config.pack,
              plugin: Option.getOrUndefined(config.plugin),
              path: Option.getOrUndefined(config.path),
              yes: config.yes,
              project: config.project,
              grant: config.grant,
              target: targetOf(config),
            }),
          ),
      ).pipe(described('packs install')),
      Command.make(
        'update',
        {
          name: Argument.String('name').pipe(Argument.withDescription('An installed pack (`mao packs list`).')),
          from: Flag.optional(Flag.String('from')).pipe(Flag.withDescription('Read the new version from here instead of where it was installed from.')),
          plugin: marketplacePluginFlag,
          yes: Flag.Boolean('yes').pipe(Flag.withDefault(false), Flag.withDescription('Update without showing the diff and asking.')),
          grant: packGrantFlag,
          ...remoteFlags,
        },
        config =>
          run(packsModule, module =>
            module.packs.update({
              name: config.name,
              from: Option.getOrUndefined(config.from),
              plugin: Option.getOrUndefined(config.plugin),
              yes: config.yes,
              grant: config.grant,
              target: targetOf(config),
            }),
          ),
      ).pipe(described('packs update')),
      Command.make(
        'export',
        {
          name: Argument.String('name').pipe(Argument.withDescription('Name of the pack (lower-case letters, digits, ".", "_", "-").')),
          plugins: Flag.optional(Flag.String('plugins')).pipe(Flag.withDescription('Comma-separated plugin ids; default: every enabled plugin.')),
          include: Flag.optional(Flag.String('include')).pipe(
            Flag.withDescription('Comma-separated parts: plugins, agents, skills, triggers, mcpServers, prompts; default: all.'),
          ),
          version: Flag.optional(Flag.String('version')).pipe(Flag.withDescription("The pack's own version, e.g. 1.0.0.")),
          save: Flag.Boolean('save').pipe(Flag.withDefault(false), Flag.withDescription('Write it to <home>/packs/<name>.json instead of stdout.')),
          ...remoteFlags,
        },
        config =>
          run(packsModule, module =>
            module.packs.export({
              name: config.name,
              plugins: optionalList(config.plugins),
              include: optionalList(config.include),
              version: Option.getOrUndefined(config.version),
              save: config.save,
              target: targetOf(config),
            }),
          ),
      ).pipe(described('packs export')),
    ]),
  )

const setup = Command.make(
  'setup',
  {
    yes: Flag.Boolean('yes').pipe(
      Flag.withDefault(false),
      Flag.withDescription("Run every pending step with its defaults, without asking; steps that read other tools' data or widen access are left."),
    ),
    skip: Flag.String('skip').pipe(Flag.atLeast(0), Flag.withDescription('Skip a step (`<plugin>/<id>`, repeatable); `mao setup --json` lists them.')),
    unskip: Flag.String('unskip').pipe(Flag.atLeast(0), Flag.withDescription('Offer a skipped step again (`<plugin>/<id>`, repeatable).')),
    web: Flag.Boolean('web').pipe(
      Flag.withDefault(false),
      Flag.withDescription('Serve the setup page on 127.0.0.1 with a one-time token: check, pick plugins and settings, review the diff, apply.'),
    ),
    page: Flag.optional(Flag.Literals('page', ['builder', 'app'] as const)).pipe(
      Flag.withDescription('With --web: builder serves the docs profile builder, app the setup app; without it the setup app is served when it is built.'),
    ),
    port: Flag.Int('port').pipe(Flag.withDefault(0), Flag.withDescription('With --web: the port to bind (0 picks a free one).')),
  },
  config =>
    config.web
      ? run(
          () => import('./commands/setup-web.ts'),
          module => module.setupWeb({ port: config.port, page: Option.getOrUndefined(config.page) }),
        )
      : run(
          () => import('./commands/setup.ts'),
          module => module.setup({ yes: config.yes, skip: config.skip, unskip: config.unskip }),
        ),
).pipe(described('setup'))

/** `MAO_THREAD_ID` comes from an agent turn's shell, so a nested call targets the turn without a flag. */
const threadArgument = Argument.String('thread').pipe(
  Argument.withDescription('Thread id (default: $MAO_THREAD_ID).'),
  Argument.withFallbackConfig(Config.String('MAO_THREAD_ID')),
)

const workspaces = (generated: Generated) =>
  Command.make('workspaces').pipe(
    described('workspaces'),
    generatedCommands.withGenerated(generated, 'workspaces', [
      Command.make(
        'recipe',
        {
          thread: Argument.optional(Argument.String('thread')).pipe(
            Argument.withDescription('Thread id (default: $MAO_THREAD_ID; none previews a new workspace of this project).'),
          ),
          ...remoteFlags,
        },
        config =>
          run(
            () => import('./commands/workspaces.ts'),
            module => module.workspaces.recipe(targetOf(config), Option.getOrUndefined(config.thread)),
          ),
      ).pipe(described('workspaces recipe')),
      Command.make(
        'create',
        {
          thread: threadArgument,
          base: Flag.optional(Flag.String('base')).pipe(Flag.withDescription('Revision to branch from (default: the configured base, main).')),
          ...remoteFlags,
        },
        config =>
          run(
            () => import('./commands/workspaces.ts'),
            module => module.workspaces.create(targetOf(config), { thread: config.thread, base: Option.getOrUndefined(config.base) }),
          ),
      ).pipe(described('workspaces create')),
    ]),
  )

const yesTrustFlag = Flag.Boolean('yes').pipe(Flag.withDefault(false), Flag.withDescription('Trust without asking (scripts, CI).'))

const trust = (generated: Generated) =>
  Command.make('trust', { yes: yesTrustFlag, ...remoteFlags }, config =>
    run(
      () => import('./commands/trust.ts'),
      module => module.trust.grant(targetOf(config), { yes: config.yes }),
    ),
  ).pipe(described('trust'), generatedCommands.withGenerated(generated, 'trust', []))

const secretAliasArgument = Argument.optional(Argument.String('alias')).pipe(
  Argument.withDescription('The alias to store it under (default: derived from --for, `anthropic` becoming ANTHROPIC_API_KEY, with _2 while taken).'),
)

/** The two hand-written verbs: the key comes from a prompt or stdin, so neither can be generated from its schema. */
const secretVerbs = [
  Command.make(
    'set',
    {
      alias: secretAliasArgument,
      provider: Flag.optional(Flag.String('for')).pipe(
        Flag.withDescription('The provider the key belongs to: the alias is derived from it (`anthropic` → ANTHROPIC_API_KEY).'),
      ),
      replace: Flag.Boolean('replace').pipe(
        Flag.withDefault(false),
        Flag.withDescription('Overwrite an alias this installation already stores (default: refuse, and name --replace).'),
      ),
      ...remoteFlags,
    },
    config =>
      run(
        () => import('./commands/secrets.ts'),
        module =>
          module.secrets.set(targetOf(config), {
            alias: Option.getOrUndefined(config.alias),
            provider: Option.getOrUndefined(config.provider),
            replace: config.replace,
          }),
      ),
  ).pipe(described('secrets set')),
  Command.make(
    'remove',
    {
      alias: Argument.String('alias').pipe(Argument.withDescription('The alias to delete (`mao secrets backends` says which store holds it).')),
      yes: Flag.Boolean('yes').pipe(Flag.withDefault(false), Flag.withDescription('Delete without asking; required without a terminal.')),
      ...remoteFlags,
    },
    config =>
      run(
        () => import('./commands/secrets.ts'),
        module => module.secrets.remove(targetOf(config), { alias: config.alias, yes: config.yes }),
      ),
  ).pipe(described('secrets remove')),
]

/**
 * `mao secrets` lists the aliases this installation references, and carries the two hand-written verbs beside it
 * (`backends` is generated from the @admin exposure).
 */
const secrets = (generated: Generated) =>
  Command.make('secrets', {}, () =>
    run(
      () => import('./commands/secrets.ts'),
      module => module.secrets.list(),
    ),
  ).pipe(described('secrets'), generatedCommands.withGenerated(generated, 'secrets', secretVerbs))

/**
 * `mao servers`: the CLI-side pairing the VPS trial had to build by hand (a scratch home and a copied token file). A
 * one-time code minted on the server (`mao web login`, or the link `mao serve` prints) becomes a token stored through the
 * secret store, recorded in the same `web-app.servers` setting `web.servers` and `web.open` read.
 */
const servers = Command.make('servers').pipe(
  described('servers'),
  Command.withSubcommands([
    Command.make(
      'add',
      {
        name: Argument.String('name').pipe(Argument.withDescription('The name `--server <name>` uses (1-80 letters, digits, dots, dashes, underscores).')),
        url: Argument.String('url').pipe(Argument.withDescription('The address `mao serve` printed, or its whole `#login=` link.')),
        code: Flag.optional(Flag.String('code')).pipe(Flag.withDescription('The one-time code from `mao web login`; omit it when <url> is the link itself.')),
        replace: Flag.Boolean('replace').pipe(
          Flag.withDefault(false),
          Flag.withDescription('Pair a name that is already configured again, replacing its token.'),
        ),
      },
      config =>
        run(
          () => import('./commands/servers.ts'),
          module =>
            module.servers.add({
              name: config.name,
              url: config.url,
              code: Option.getOrUndefined(config.code),
              replace: config.replace,
            }),
        ),
    ).pipe(described('servers add')),
    Command.make('list', {}, () =>
      run(
        () => import('./commands/servers.ts'),
        module => module.servers.list(),
      ),
    ).pipe(described('servers list')),
    Command.make(
      'remove',
      {
        name: Argument.String('name').pipe(Argument.withDescription('The server name `mao servers list` prints.')),
        yes: yesFlag,
      },
      config =>
        run(
          () => import('./commands/servers.ts'),
          module => module.servers.remove({ name: config.name, yes: config.yes }),
        ),
    ).pipe(described('servers remove')),
  ]),
)

const checkpointArgument = Argument.String('checkpoint').pipe(Argument.withDescription('Checkpoint id from `mao checkpoints list`.'))

const checkpoints = (generated: Generated) =>
  Command.make('checkpoints').pipe(
    described('checkpoints'),
    generatedCommands.withGenerated(generated, 'checkpoints', [
      Command.make(
        'rewind',
        {
          checkpoint: checkpointArgument,
          files: Flag.Boolean('files').pipe(Flag.withDefault(false), Flag.withDescription('Restore the files only (default: files and conversation).')),
          conversation: Flag.Boolean('conversation').pipe(
            Flag.withDefault(false),
            Flag.withDescription('Fork the thread at the checkpoint only (default: files and conversation).'),
          ),
          yes: Flag.Boolean('yes').pipe(Flag.withDefault(false), Flag.withDescription('Rewind without asking; required without a terminal.')),
          ...remoteFlags,
        },
        config =>
          run(
            () => import('./commands/checkpoints.ts'),
            module =>
              module.checkpoints.rewind(targetOf(config), {
                checkpointId: config.checkpoint,
                files: config.files,
                conversation: config.conversation,
                yes: config.yes,
              }),
          ),
      ).pipe(described('checkpoints rewind')),
    ]),
  )

const portalLink = Argument.String('link').pipe(
  Argument.withDescription('The `mao-portal:…` link the owner installation printed (`mao portals link <id>` there).'),
)

const portals = (generated: Generated) =>
  Command.make('portals').pipe(
    described('portals'),
    generatedCommands.withGenerated(generated, 'portals', [
      Command.make(
        'attach',
        {
          link: portalLink,
          port: Flag.optional(Flag.Int('port')).pipe(Flag.withDescription('Loopback port to listen on (default: a free one).')),
        },
        config =>
          run(
            () => import('./commands/portals.ts'),
            module => module.portals.attach({ link: config.link, port: Option.getOrUndefined(config.port) }),
          ),
      ).pipe(described('portals attach')),
    ]),
  )

const repeated = (name: string, description: string) => Flag.String(name).pipe(Flag.atLeast(0), Flag.withDescription(description))

const activityCommand = Command.make(
  'activity',
  {
    since: Flag.optional(Flag.String('since')).pipe(Flag.withDescription('How far back to look: 30m, 2h, 7d (default: every row the kinds still keep).')),
    kinds: repeated('kinds', 'Only these kinds (run, decision, trace, health, trigger, plugin, session); repeat the flag for several.'),
    level: Flag.optional(Flag.String('level')).pipe(Flag.withDescription('Minimum level: warn drops info, error keeps only errors.')),
    thread: Flag.optional(Flag.String('thread')).pipe(Flag.withDescription('Only entries about this thread.')),
    project: Flag.optional(Flag.String('project')).pipe(Flag.withDescription('Only entries about this project (its absolute path).')),
    limit: Flag.optional(Flag.Int('limit')).pipe(Flag.withDescription('Newest n entries (default 100, at most 500).')),
    follow: Flag.Boolean('follow').pipe(
      Flag.withAlias('f'),
      Flag.withDefault(false),
      Flag.withDescription('Keep printing: read the timeline again and print only the entries that appeared since the last one.'),
    ),
    interval: Flag.optional(Flag.Int('interval')).pipe(Flag.withDescription('Follow poll interval in milliseconds (default 1000).')),
    ...remoteFlags,
  },
  config =>
    run(
      () => import('./commands/activity.ts'),
      module =>
        module.activity.list({
          since: Option.getOrUndefined(config.since),
          kinds: config.kinds,
          level: Option.getOrUndefined(config.level),
          thread: Option.getOrUndefined(config.thread),
          project: Option.getOrUndefined(config.project),
          limit: Option.getOrUndefined(config.limit),
          follow: config.follow,
          intervalMs: Option.getOrUndefined(config.interval),
          target: targetOf(config),
        }),
    ),
).pipe(described('activity'))

const logs = Command.make(
  'logs',
  {
    process: Argument.optional(Argument.String('process')).pipe(
      Argument.withDescription('A process name: reads its output instead of the shared server’s log.'),
    ),
    lines: Flag.optional(Flag.Int('lines')).pipe(Flag.withDescription('Lines from the end (default 200).')),
    follow: Flag.Boolean('follow').pipe(
      Flag.withAlias('f'),
      Flag.withDefault(false),
      Flag.withDescription('Keep printing what the log appends until the server stops.'),
    ),
    level: Flag.optional(Flag.String('level')).pipe(Flag.withDescription('Minimum level: warn drops info, error keeps only errors.')),
    ...remoteFlags,
  },
  config =>
    run(
      () => import('./commands/logs.ts'),
      module =>
        module.logsCommand.logs({
          process: Option.getOrUndefined(config.process),
          lines: Option.getOrUndefined(config.lines),
          follow: config.follow,
          level: Option.getOrUndefined(config.level),
          target: targetOf(config),
        }),
    ),
).pipe(described('logs'))

const processName = Argument.String('name').pipe(Argument.withDescription('Process name (`mao ps` lists them).'))

const processes = (generated: Generated) =>
  Command.make('processes').pipe(
    described('processes'),
    generatedCommands.withGenerated(generated, 'processes', [
      Command.make(
        'logs',
        {
          name: processName,
          follow: Flag.Boolean('follow').pipe(
            Flag.withAlias('f'),
            Flag.withDefault(false),
            Flag.withDescription('Keep printing new output until the process stops.'),
          ),
          tail: Flag.optional(Flag.Int('tail')).pipe(Flag.withDescription('Lines from the end (default 200).')),
          ...remoteFlags,
        },
        config =>
          run(
            () => import('./commands/processes.ts'),
            module => module.processes.logs({ name: config.name, follow: config.follow, tail: Option.getOrUndefined(config.tail), target: targetOf(config) }),
          ),
      ).pipe(described('processes logs')),
    ]),
  )

const mcp = (generated: Generated) =>
  Command.make('mcp').pipe(
    described('mcp'),
    generatedCommands.withGenerated(generated, 'mcp', [
      Command.make(
        'serve',
        {
          expose: repeated('expose', 'Also serve this operation id or prefix.* (repeatable); plugins mark the rest.'),
          exclude: repeated('exclude', 'Never serve this operation id or prefix.* (repeatable).'),
        },
        config =>
          run(
            () => import('./commands/mcp.ts'),
            module => module.mcp.serve({ expose: config.expose, exclude: config.exclude }),
          ),
      ).pipe(described('mcp serve')),
      Command.make(
        'add',
        {
          name: Argument.String('name').pipe(Argument.withDescription('Server name: the <name> in mcp.<name>.<tool>.')),
          command: Argument.variadic(Argument.String('command')).pipe(Argument.withDescription('After --: the stdio command and its arguments.')),
          url: Flag.optional(Flag.String('url')).pipe(Flag.withDescription('Streamable HTTP endpoint instead of a command.')),
          headers: repeated('header', 'HTTP header NAME=value; secret:ALIAS for credentials (repeatable).'),
          env: repeated('env', 'Environment variable NAME=value for the command; secret:ALIAS for credentials (repeatable).'),
          subscribe: repeated('subscribe', 'Resource URI to subscribe to; its updates become events (repeatable).'),
          tools: repeated('tool', 'Register only this tool (repeatable). Default: every tool.'),
          replace: Flag.Boolean('replace').pipe(Flag.withDefault(false), Flag.withDescription('Replace a server with the same name.')),
          ...remoteFlags,
        },
        config =>
          run(
            () => import('./commands/mcp.ts'),
            module =>
              module.mcp.add(targetOf(config), {
                name: config.name,
                command: config.command,
                url: Option.getOrUndefined(config.url),
                headers: config.headers,
                env: config.env,
                subscribe: config.subscribe,
                tools: config.tools,
                replace: config.replace,
              }),
          ),
      ).pipe(described('mcp add')),
    ]),
  )

const acp = Command.make(
  'acp',
  {
    agent: agentFlag,
    model: modelFlag,
  },
  config =>
    run(
      () => import('./commands/acp.ts'),
      module => module.acp.serve({ agent: Option.getOrUndefined(config.agent), model: Option.getOrUndefined(config.model) }),
    ),
).pipe(described('acp'))

const pairingFlag = Flag.String('pairing').pipe(Flag.withDescription('Exact id shown by Pair WebMCP in the selected browser tab.'))

const page = (generated: Generated) =>
  Command.make('page').pipe(
    described('page'),
    generatedCommands.withGenerated(generated, 'page', [
      Command.make('tools', { pairing: pairingFlag, ...remoteFlags }, config =>
        run(
          () => import('./commands/page.ts'),
          module => module.tools({ pairing: config.pairing, target: targetOf(config) }),
        ),
      ).pipe(described('page tools')),
      Command.make(
        'call',
        {
          tool: Argument.String('tool').pipe(Argument.withDescription('Tool name, `mao page tools` lists them.')),
          input: Flag.optional(Flag.String('input')).pipe(Flag.withDescription('The tool input as one JSON object, or - for stdin. Defaults to {}.')),
          pairing: pairingFlag,
          ...remoteFlags,
        },
        config =>
          run(
            () => import('./commands/page.ts'),
            module => module.call(config.tool, { pairing: config.pairing, input: config.input, target: targetOf(config) }),
          ),
      ).pipe(described('page call')),
    ]),
  )

const tool = Command.make(
  'tool',
  {
    tool: Argument.String('tool').pipe(Argument.withDescription('Exposed tool (operation id) from `mao tools`.')),
    args: Argument.variadic(Argument.String('args')).pipe(
      Argument.withDescription('key=value (string) and key:=<json> pairs from the tool schema, or one JSON object, or - for stdin.'),
    ),
    ...remoteFlags,
  },
  config =>
    run(
      () => import('./commands/tools.ts'),
      module => module.tools.call({ tool: config.tool, args: config.args, target: targetOf(config) }),
    ),
).pipe(described('tool'))

const federation = (generated: Generated) =>
  Command.make('federation').pipe(
    described('federation'),
    generatedCommands.withGenerated(generated, 'federation', [
      Command.make('id', { ...remoteFlags }, config =>
        run(
          () => import('./commands/federation.ts'),
          module => module.federation.id(targetOf(config)),
        ),
      ).pipe(described('federation id')),
    ]),
  )

const share = Command.make(
  'share',
  {
    thread: Argument.String('thread').pipe(Argument.withDescription('Thread id (or owner-keyed mao:// resource id) this installation hosts.')),
    grantee: Flag.String('with').pipe(Flag.withDescription("The other participant's did:key (mao ops run identities.ensure on their installation).")),
    ops: Flag.String('ops').pipe(Flag.withDefault('send,list,watch'), Flag.withDescription('Comma-separated operations: send, list, watch.')),
    ...remoteFlags,
  },
  config =>
    run(
      () => import('./commands/federation.ts'),
      module => module.federation.share(targetOf(config), { thread: config.thread, grantee: config.grantee, operations: commaList(config.ops) }),
    ),
).pipe(described('share'))

const accept = Command.make(
  'accept',
  {
    invitation: Argument.String('invitation').pipe(Argument.withDescription('The invitation JSON `mao share` printed.')),
    ...remoteFlags,
  },
  config =>
    run(
      () => import('./commands/federation.ts'),
      module => module.federation.accept(targetOf(config), config.invitation),
    ),
).pipe(described('accept'))

const identity = Command.make('identity', {}, () =>
  run(
    () => import('./commands/identity.ts'),
    module => module.identity.show(),
  ),
).pipe(described('identity'))

const lkgModule = () => import('./commands/lkg.ts')

const upgradeModule = () => import('./commands/upgrade.ts')

const upgrade = Command.make(
  'upgrade',
  {
    check: Flag.Boolean('check').pipe(Flag.withDefault(false), Flag.withDescription('Detect, build and preview only; change nothing.')),
    from: Flag.optional(Flag.String('from')).pipe(Flag.withDescription('A built dist directory (apps/cli/dist) instead of building the checkout.')),
    source: Flag.optional(Flag.String('source')).pipe(Flag.withDescription('The checkout to build (default: the one this mao runs from).')),
    noBinaries: Flag.Boolean('no-binaries').pipe(Flag.withDefault(false), Flag.withDescription('Skip the Bun binaries when building.')),
    run: Flag.Boolean('run').pipe(
      Flag.withDefault(false),
      Flag.withDescription("Run this install's update command (npm, pnpm, nix, binary rebuild); printed only without --yes."),
    ),
    yes: Flag.Boolean('yes').pipe(Flag.withDefault(false), Flag.withDescription('Confirm --run: execute the update command.')),
  },
  config =>
    run(upgradeModule, module =>
      module.upgradeCommand.upgrade({
        version,
        mode: config.check ? 'check' : 'apply',
        from: config.from,
        source: config.source,
        binaries: !config.noBinaries,
        run: config.run,
        yes: config.yes,
      }),
    ),
).pipe(described('upgrade'))

const lkg = (generated: Generated) =>
  Command.make('lkg').pipe(
    described('lkg'),
    generatedCommands.withGenerated(generated, 'lkg', [
      Command.make('status', {}, () => run(lkgModule, module => module.lkg.status())).pipe(described('lkg status')),
      Command.make('list', {}, () => run(lkgModule, module => module.lkg.list())).pipe(described('lkg list')),
      Command.make(
        'promote',
        {
          from: Flag.optional(Flag.String('from')).pipe(Flag.withDescription('A built dist directory (apps/cli/dist) instead of building the checkout.')),
          source: Flag.optional(Flag.String('source')).pipe(
            Flag.withDescription('The checkout to build from and record (default: the one mao runs from, else the working directory).'),
          ),
          noBinaries: Flag.Boolean('no-binaries').pipe(Flag.withDefault(false), Flag.withDescription('Skip the Bun binaries when building.')),
          tests: repeated('test', 'Also run this vitest file from the checkout as part of the gate (repeatable).'),
        },
        config => run(lkgModule, module => module.lkg.promote({ from: config.from, source: config.source, binaries: !config.noBinaries, tests: config.tests })),
      ).pipe(described('lkg promote')),
      Command.make(
        'rollback',
        {
          id: Argument.optional(Argument.String('id')).pipe(
            Argument.withDescription('A stored build id or unique prefix (`mao lkg list`); default the previous one.'),
          ),
          force: Flag.Boolean('force').pipe(
            Flag.withDefault(false),
            Flag.withDescription('Roll back even when the data has migrations that build does not know.'),
          ),
        },
        config => run(lkgModule, module => module.lkg.rollback({ id: config.id, force: config.force })),
      ).pipe(described('lkg rollback')),
      Command.make(
        'install-shim',
        { dir: Flag.optional(Flag.String('dir')).pipe(Flag.withDescription('Directory on PATH for mao-lkg (default ~/.local/bin).')) },
        config => run(lkgModule, module => module.lkg.installShim({ dir: config.dir })),
      ).pipe(described('lkg install-shim')),
      Command.make(
        'config',
        {
          autoFallback: Flag.optional(Flag.Literals('auto-fallback', ['on', 'off'] as const)).pipe(
            Flag.withDescription('on: re-run the LKG with the same arguments when mao crashes before a command.'),
          ),
          keep: Flag.optional(Flag.Int('keep')).pipe(Flag.withDescription('Stored builds kept for rollback, the current one included (1-100, default 3).')),
          gateTests: Flag.optional(Flag.String('gate-tests')).pipe(
            Flag.withDescription('Comma-separated vitest files the gate runs from the checkout ("" clears).'),
          ),
        },
        config => run(lkgModule, module => module.lkg.configure({ autoFallback: config.autoFallback, keep: config.keep, gateTests: config.gateTests })),
      ).pipe(described('lkg config')),
    ]),
  )

const status = Command.make('status', { ...remoteFlags }, config =>
  run(
    () => import('./commands/status.ts'),
    module => module.runStatus(targetOf(config)),
  ),
).pipe(described('status'))

const guide = Command.make(
  'guide',
  {
    chapter: Argument.optional(Argument.String('chapter')).pipe(Argument.withDescription('A chapter, or `commands` for the command table.')),
    group: Argument.optional(Argument.String('group')).pipe(Argument.withDescription('With `commands`: one command group.')),
  },
  config =>
    run(
      () => import('./commands/guide.ts'),
      module => module.runGuide({ chapter: Option.getOrUndefined(config.chapter), group: Option.getOrUndefined(config.group) }),
    ),
).pipe(described('guide'))

const completions = Command.make('completions', { shell: Argument.Literals('shell', shells).pipe(Argument.withDescription('bash | zsh | fish.')) }, config =>
  run(
    () => import('./commands/completion-scripts.ts'),
    module => module.printScript(config.shell),
  ),
).pipe(described('completions'))

const tuiColors = ['auto', 'truecolor', '256', '16', 'none'] as const

/**
 * `mao tui`, thin when a shared server may serve this project and in-process otherwise: the same fallback the REPL has.
 * `runThinTui` answers `false` for `cli.sharedServer off`, a missing daemon under `attach`, or a `--url` that is a plain
 * `mao serve`; every other failure is a hint, never a silent boot of a second runtime.
 */
const tuiCommand = (options: {
  readonly url: string | undefined
  readonly tokenEnv: string | undefined
  readonly color: string | undefined
  readonly mouse: boolean | undefined
  readonly hot: boolean | undefined
}) =>
  Effect.gen(function* () {
    // `--hot` serves this checkout's modules, which a shared server's connection cannot do: it runs in-process.
    const thin =
      options.hot === true
        ? false
        : yield* Effect.flatMap(
            Effect.promise(() => import('./shared-server/thin-tui.ts')),
            module => module.runThinTui(options),
          ).pipe(Effect.mapError(cliErrors.renderError))
    if (thin) return
    return yield* run(
      () => import('./commands/tui.ts'),
      module => module.tui(options),
    )
  })

const tui = Command.make(
  'tui',
  {
    url: Flag.optional(Flag.String('url')).pipe(
      Flag.withDescription('Drive a server started with `mao serve` instead of this installation; a server `mao servers add` paired supplies its own token.'),
    ),
    tokenEnv: Flag.optional(Flag.String('token-env')).pipe(Flag.withDescription('The environment variable holding the server token (default MAOCODE_TOKEN).')),
    color: Flag.optional(Flag.Literals('color', tuiColors)).pipe(Flag.withDescription('Color depth; auto reads NO_COLOR, COLORTERM and TERM.')),
    mouse: Flag.optional(Flag.Boolean('mouse')).pipe(
      Flag.withDescription('Clicks and wheel scrolling (default: the tui.mouse setting, on); --no-mouse leaves plain drag to select text.'),
    ),
    hot: Flag.optional(Flag.Boolean('hot')).pipe(
      Flag.withDescription(
        "Serve this checkout's screen modules through Vite: saving one swaps it into the running TUI and keeps its state (development only).",
      ),
    ),
  },
  config =>
    tuiCommand({
      url: Option.getOrUndefined(config.url),
      tokenEnv: Option.getOrUndefined(config.tokenEnv),
      color: Option.getOrUndefined(config.color),
      mouse: Option.getOrUndefined(config.mouse),
      hot: Option.getOrUndefined(config.hot),
    }),
).pipe(described('tui'))

/**
 * `mao replay`: keep a session (`record`) and open one (`play`). Both are local by construction — a recording holds the
 * answers a session got, so nothing in the player may call a kernel — which is why neither takes the remote flags.
 */
const replay = Command.make('replay').pipe(
  described('replay'),
  Command.withSubcommands([
    Command.make(
      'record',
      {
        out: Flag.optional(Flag.String('out')).pipe(Flag.withDescription('The file to write (default: <home>/replays/<timestamp>.maoreplay).')),
        color: Flag.optional(Flag.Literals('color', tuiColors)).pipe(Flag.withDescription('Color depth of the recorded session (default: auto).')),
        mouse: Flag.optional(Flag.Boolean('mouse')).pipe(Flag.withDescription('Mouse reporting in the recorded session (default on).')),
      },
      config =>
        run(
          () => import('./commands/replay.ts'),
          module =>
            module.replay.record({
              out: Option.getOrUndefined(config.out),
              color: Option.getOrUndefined(config.color),
              mouse: Option.getOrUndefined(config.mouse),
            }),
        ),
    ).pipe(described('replay record')),
    Command.make(
      'play',
      {
        file: Argument.String('file').pipe(Argument.withDescription('A `.maoreplay` written by `mao replay record`.')),
        color: Flag.optional(Flag.Literals('color', tuiColors)).pipe(Flag.withDescription('Color depth of the player (default: auto).')),
        frameMs: Flag.optional(Flag.Int('frame-ms')).pipe(Flag.withDescription('How long one frame stays while playing, in milliseconds (default 500).')),
      },
      config =>
        run(
          () => import('./commands/replay.ts'),
          module =>
            module.replay.play({
              file: config.file,
              color: Option.getOrUndefined(config.color),
              frameMillis: Option.getOrUndefined(config.frameMs),
            }),
        ),
    ).pipe(described('replay play')),
  ]),
)

/**
 * `mao -r` / `mao --resume` with no id asks for the picker. An Effect CLI flag always reads a value, so the argv rewrites
 * the bare flag to `--resume=`: the empty string is the picker request, and no thread id is ever empty.
 */
const normalizeBareResume = (args: ReadonlyArray<string>): ReadonlyArray<string> => {
  const end = args.indexOf('--')
  const head = end === -1 ? args : args.slice(0, end)
  const tail = end === -1 ? [] : args.slice(end)
  return [
    ...head.map((arg, index) => {
      if (arg !== '-r' && arg !== '--resume') return arg
      const next = head[index + 1]
      return next === undefined || next.startsWith('-') ? '--resume=' : arg
    }),
    ...tail,
  ]
}

/** The picker request `normalizeBareResume` leaves in the flag's value. */
const bareResume = (resume: string | undefined): boolean => resume === ''

/** The thread id a `--resume` value names: none for the picker, the whole value otherwise (a prefix resolves in threads.get). */
const resumeThreadId = (resume: string | undefined): string | undefined => (resume === undefined || resume === '' ? undefined : resume)

/**
 * `mao repl`, bare `mao` and `mao "<prompt>"`: the shared server's client when one may serve this project
 * (`cli.sharedServer`), the in-process REPL otherwise. `runThinRepl` answers `false` for `off`, no daemon under `attach`,
 * a failure to reach one, `--safe`, `--profile` and an LKG rollback; every other failure is a hint, never a silent second
 * runtime.
 */
const replCommand = (options: {
  readonly agent: string | undefined
  readonly model: string | undefined
  readonly thread: string | undefined
  readonly continueLast: boolean
  readonly resumePick: boolean
  readonly initialPrompt: string | undefined
}) =>
  Effect.gen(function* () {
    if (options.continueLast && (options.thread !== undefined || options.resumePick))
      return yield* cliErrors.failure(
        '-c and --resume both pick a thread',
        'Use one: -c for the latest thread here, --resume [<id>] for a given thread or a picker.',
        'invalid_value',
      )
    const thin = yield* Effect.flatMap(
      Effect.promise(() => import('./shared-server/thin-repl.ts')),
      module => module.runThinRepl(options),
    ).pipe(Effect.mapError(cliErrors.renderError))
    if (thin) return
    return yield* run(
      () => import('./commands/repl.ts'),
      module => module.runRepl(options),
    )
  })

const repl = Command.make(
  'repl',
  {
    agent: agentFlag,
    model: modelFlag,
    continueLast: Flag.Boolean('continue').pipe(
      Flag.withAlias('c'),
      Flag.withDefault(false),
      Flag.withDescription('Continue the most recent thread of this project.'),
    ),
    resume: Flag.optional(Flag.String('resume')).pipe(
      Flag.withAlias('r'),
      Flag.withDescription('Open this thread id (a unique prefix is enough); without an id, pick from this project’s recent threads.'),
    ),
  },
  config =>
    replCommand({
      agent: Option.getOrUndefined(config.agent),
      model: Option.getOrUndefined(config.model),
      thread: resumeThreadId(Option.getOrUndefined(config.resume)),
      continueLast: config.continueLast,
      resumePick: bareResume(Option.getOrUndefined(config.resume)),
      initialPrompt: undefined,
    }),
).pipe(described('repl'))

/** Bare `mao` and `mao -p`: the REPL on a terminal, one headless turn with -p, help otherwise (plan 13 decision 1). */
const root = {
  prompt: Argument.optional(Argument.String('prompt')).pipe(
    Argument.withDescription('With -p: the prompt (- or omitted: read stdin). On a terminal: the first REPL message.'),
  ),
  print: Flag.Boolean('print').pipe(Flag.withAlias('p'), Flag.withDefault(false), Flag.withDescription('Headless: run one turn and print the result.')),
  outputFormat: Flag.Literals('output-format', outputFormats).pipe(Flag.withDefault('text'), Flag.withDescription('-p output: text | json | stream-json.')),
  continueLast: Flag.Boolean('continue').pipe(
    Flag.withAlias('c'),
    Flag.withDefault(false),
    Flag.withDescription('Continue the most recent thread of this project.'),
  ),
  resume: Flag.optional(Flag.String('resume')).pipe(
    Flag.withAlias('r'),
    Flag.withDescription(
      'Continue this thread id (a unique prefix is enough); without an id, pick from this project’s recent threads, or continue the most recent one when there is no terminal to pick from.',
    ),
  ),
  agent: agentFlag,
  model: modelFlag,
  yes: yesFlag,
  permissionMode: Flag.optional(Flag.Literals('permission-mode', permissionModes)).pipe(
    Flag.withDescription("Set the thread's approval mode first (approvals.setMode): ask | auto-edit | full-access (full-auto is its old name)."),
  ),
  workspace: workspaceFlag,
  jsonSchema: Flag.optional(Flag.String('json-schema')).pipe(
    Flag.withDescription('JSON Schema (inline or a file) the final answer must match: structured_output.'),
  ),
  includePartialMessages: Flag.Boolean('include-partial-messages').pipe(
    Flag.withDefault(false),
    Flag.withDescription('stream-json: also emit reasoning deltas and run activity events.'),
  ),
}

const visibleNames = [...new Set(visibleCommands.map(entry => entry.path.split(' ')[0] ?? '').filter(name => name.length > 0))]

/** A word that is neither a command nor a -p prompt: say what was probably meant instead of starting a turn. */
const unknownCommand = (word: string) => {
  const close = visibleNames.filter(name => name.startsWith(word.slice(0, 2)) || word.startsWith(name.slice(0, 3)))
  return cliErrors.failure(
    `unknown command ${word}`,
    `${close.length === 0 ? '' : `Did you mean ${close.join(', ')}? `}Run \`mao --help\` for the commands, or \`mao -p "${word}"\` to send it as a prompt.`,
    'unknown_command',
  )
}

/** `cli.defaultInterface` from the installation's config.json, read without booting; anything unreadable means the REPL. */
const defaultInterface = Effect.gen(function* () {
  const { loadInstallation, runtimePaths } = yield* Effect.promise(() => import('@maocode/runtime'))
  const paths = yield* runtimePaths({ project: null })
  const installation = yield* loadInstallation({ home: paths.home })
  return installation.value.cli?.defaultInterface ?? 'repl'
}).pipe(Effect.orElseSucceed(() => 'repl' as const))

const rootHandler = (config: {
  readonly prompt: Option.Option<string>
  readonly print: boolean
  readonly outputFormat: (typeof outputFormats)[number]
  readonly continueLast: boolean
  readonly resume: Option.Option<string>
  readonly agent: Option.Option<string>
  readonly model: Option.Option<string>
  readonly yes: boolean
  readonly permissionMode: Option.Option<(typeof permissionModes)[number]>
  readonly workspace: boolean
  readonly jsonSchema: Option.Option<string>
  readonly includePartialMessages: boolean
}) =>
  Effect.gen(function* () {
    const prompt = Option.getOrUndefined(config.prompt)
    if (config.continueLast && Option.isSome(config.resume))
      return yield* cliErrors.failure(
        '-c and --resume both pick a thread',
        'Use one: -c for the latest thread here, --resume [<id>] for a given thread or a picker.',
        'invalid_value',
      )
    if (config.print)
      return yield* run(
        () => import('./commands/headless.ts'),
        module =>
          module.runHeadless({
            prompt,
            outputFormat: config.outputFormat,
            continueLast: config.continueLast,
            resume: Option.getOrUndefined(config.resume),
            agent: Option.getOrUndefined(config.agent),
            model: Option.getOrUndefined(config.model),
            yes: config.yes,
            permissionMode: Option.getOrUndefined(config.permissionMode),
            workspace: config.workspace,
            jsonSchema: Option.getOrUndefined(config.jsonSchema),
            includePartialMessages: config.includePartialMessages,
          }),
      )
    const stdio = yield* Stdio.Stdio
    const interactive = (yield* stdio.stdinIsTerminal) && (yield* stdio.stdoutIsTerminal)
    if (!interactive) {
      if (prompt !== undefined) return yield* unknownCommand(prompt)
      // The same screen `mao --help` prints, from the same tables: a bare `mao` in a pipe is a person asking what to do.
      const generated = yield* generatedFor.args(['--help'])
      const out = yield* Output
      return yield* out.line(helpTiers.render({ generated }))
    }
    // `cli.defaultInterface: tui` opens the full-screen UI; a prompt, an agent, a model, -c or --resume keep the REPL.
    const plain = prompt === undefined && Option.isNone(config.agent) && Option.isNone(config.model) && !config.continueLast && Option.isNone(config.resume)
    if (plain && (yield* defaultInterface) === 'tui')
      return yield* tuiCommand({ url: undefined, tokenEnv: undefined, color: undefined, mouse: undefined, hot: undefined })
    return yield* replCommand({
      agent: Option.getOrUndefined(config.agent),
      model: Option.getOrUndefined(config.model),
      thread: resumeThreadId(Option.getOrUndefined(config.resume)),
      continueLast: config.continueLast,
      resumePick: bareResume(Option.getOrUndefined(config.resume)),
      initialPrompt: prompt,
    })
  })

const wake = Command.make(
  'wake',
  {
    thread: Argument.String('thread').pipe(Argument.withDescription('The thread whose agent wakes up.')),
    keyword: Argument.Literals('on', ['on']).pipe(Argument.withDescription('The word `on`.')),
    source: Argument.Literals('source', wakeSources).pipe(Argument.withDescription('What wakes it.')),
    target: Argument.optional(Argument.String('target')).pipe(
      Argument.withDescription(
        '30m / an ISO time (timer), a cron expression, a run id, a thread id, a process name, an event source, a command (poll, script), owner/repo#12 (pr), github|linear|generic (webhook).',
      ),
    ),
    event: Flag.optional(Flag.String('event')).pipe(
      Flag.withDescription('Narrow it: run state, PR event (merged, closed, review, checks, comment, push), event type, webhook event.'),
    ),
    match: Flag.optional(Flag.String('match')).pipe(Flag.withDescription('A regular expression the message text or process output must match.')),
    every: Flag.optional(Flag.String('every')).pipe(Flag.withDescription('Repeat (timer) or poll interval: 30s, 5m, 1h.')),
    secret: Flag.optional(Flag.String('secret')).pipe(Flag.withDescription('Webhook HMAC secret as secret:ALIAS.')),
    message: Flag.optional(Flag.String('message')).pipe(Flag.withDescription('What the agent reads when it wakes.')),
    agent: Flag.optional(Flag.String('agent')).pipe(Flag.withDescription('Agent to run (default: the thread’s last one).')),
    once: Flag.optional(Flag.Boolean('once')).pipe(Flag.withDescription('Disable after the first wake (default: one-shot sources only).')),
    ...remoteFlags,
  },
  config =>
    run(
      () => import('./commands/wake.ts'),
      module => {
        const optional = <A>(key: string, value: Option.Option<A>) => Option.match(value, { onNone: () => ({}), onSome: each => ({ [key]: each }) })
        return module.triggers.wake(targetOf(config), {
          threadId: config.thread,
          on: config.source,
          ...optional('target', config.target),
          ...optional('event', config.event),
          ...optional('match', config.match),
          ...optional('every', config.every),
          ...optional('secret', config.secret),
          ...optional('message', config.message),
          ...optional('agent', config.agent),
          ...optional('once', config.once),
        })
      },
    ),
).pipe(described('wake'))

const triggers = (generated: Generated) =>
  Command.make('triggers').pipe(
    described('triggers'),
    generatedCommands.withGenerated(generated, 'triggers', [
      Command.make('run', {}, () =>
        run(
          () => import('./commands/wake.ts'),
          module => module.triggers.run(),
        ),
      ).pipe(described('triggers run')),
    ]),
  )

/** Every hand-written top-level command, in help order, by name: a subtree builds only the one an argv names. */
const builders = [
  ['status', (generated: Generated) => generatedCommands.attach(generated, status)],
  ['ops', (generated: Generated) => generatedCommands.attach(generated, ops)],
  ['chat', (generated: Generated) => generatedCommands.attach(generated, chat)],
  ['runs', (generated: Generated) => runs(generated)],
  ['drafts', (generated: Generated) => drafts(generated)],
  ['drop', (generated: Generated) => drop(generated)],
  ['wake', (generated: Generated) => generatedCommands.attach(generated, wake)],
  ['triggers', (generated: Generated) => triggers(generated)],
  ['activity', () => activityCommand],
  ['repl', (generated: Generated) => generatedCommands.attach(generated, repl)],
  ['tui', (generated: Generated) => generatedCommands.attach(generated, tui)],
  ['replay', () => replay],
  ['guide', (generated: Generated) => generatedCommands.attach(generated, guide)],
  ['completions', (generated: Generated) => generatedCommands.attach(generated, completions)],
  ['serve', (generated: Generated) => generatedCommands.attach(generated, serve)],
  ['server', (generated: Generated) => server(generated)],
  ['plugins', (generated: Generated) => plugins(generated)],
  ['packs', (generated: Generated) => packs(generated)],
  ['setup', (generated: Generated) => generatedCommands.attach(generated, setup)],
  ['workspaces', (generated: Generated) => workspaces(generated)],
  ['trust', (generated: Generated) => trust(generated)],
  ['secrets', (generated: Generated) => secrets(generated)],
  ['servers', () => servers],
  ['checkpoints', (generated: Generated) => checkpoints(generated)],
  ['portals', (generated: Generated) => portals(generated)],
  ['processes', (generated: Generated) => processes(generated)],
  ['logs', () => logs],
  ['mcp', (generated: Generated) => mcp(generated)],
  ['acp', (generated: Generated) => generatedCommands.attach(generated, acp)],
  ['page', (generated: Generated) => page(generated)],
  ['tool', (generated: Generated) => generatedCommands.attach(generated, tool)],
  ['federation', (generated: Generated) => federation(generated)],
  ['share', (generated: Generated) => generatedCommands.attach(generated, share)],
  ['accept', (generated: Generated) => generatedCommands.attach(generated, accept)],
  ['identity', (generated: Generated) => generatedCommands.attach(generated, identity)],
  ['lkg', (generated: Generated) => lkg(generated)],
  ['upgrade', () => upgrade],
] as const

const handWrittenNames: ReadonlySet<string> = new Set([...builders.map(([name]) => name), ...contributedRoots])

/**
 * The top-level command an argv names, after the leading boolean settings: a hand-written name (`op` is `ops`) or the
 * first word of a generated path or alias. Anything else (a prompt, a flag with a value, `__complete`, nothing) is
 * `undefined` and gets the whole tree: an unknown first word is the root's prompt, whose help lists every command.
 */
const rootWord = (args: ReadonlyArray<string>, generated: Generated): string | undefined => {
  const word = args.find(arg => !leadingSettings.has(arg))
  if (word === undefined) return undefined
  if (word === 'op') return 'ops'
  if (handWrittenNames.has(word)) return word
  return generated.commands.some(command => command.path[0] === word || command.aliases.some(alias => alias[0] === word)) ? word : undefined
}

/**
 * The whole `mao` tree for one set of generated commands: hand-written groups merge the generated verbs under their
 * path, hand-written leaves without arguments take them as subcommands, and groups only exposure fills come last.
 * `only`: build just that top-level command (`rootWord`); its help and parse are the same as in the whole tree.
 */
const makeCli = (generated: Generated, only?: string, parsers?: Effect.Success<ReturnType<typeof contributedTree.parsers>>, coreOnly = false) => {
  const handWritten = builders.filter(([name]) => only === undefined || name === only).map(([, build]) => build(generated))
  const declared = coreOnly ? handWritten : [...handWritten, ...contributedTree.build(generated, only, parsers)]
  const onlyGenerated = only !== undefined && handWrittenNames.has(only) ? [] : generatedCommands.topLevel(generated, handWrittenNames, only)
  // `withHandler` must come before `withSubcommands`: the later combinator owns parsing, and a handler added after the
  // subcommands would be the one that always runs (effect/cli 4.1.5).
  return Command.make('mao', root, rootHandler).pipe(
    Command.withDescription(describeCommand('')),
    Command.withGlobalFlags([jsonSetting, quietSetting, noColorSetting, safeSetting, verboseSetting]),
    Command.withSubcommands(onlyGenerated.length === 0 ? declared : [...declared, { group: generatedCommands.heading, commands: onlyGenerated }]),
  )
}

/**
 * `make`: the tree for one set of generated commands; `handWritten`: the tree alone (tests, the table invariants), built
 * on call so importing this module builds no tree.
 */
export const cliTree = {
  make: makeCli,
  handWritten: () => makeCli(generatedCommands.none),
  core: () => makeCli(generatedCommands.none, undefined, undefined, true),
  rootWord,
}

const usageCodeOf = (tag: string): ErrorCode | undefined => {
  switch (tag) {
    case 'UnrecognizedOption':
      return 'unknown_option'
    case 'DuplicateOption':
    case 'InvalidValue':
    case 'ValidationError':
      return 'invalid_value'
    case 'MissingOption':
    case 'MissingArgument':
      return 'missing_required'
    case 'UnexpectedArgument':
      return 'unexpected_argument'
    case 'UnknownSubcommand':
      return 'unknown_command'
    default:
      return undefined
  }
}

/** The global flags a mistyped one may have meant: `--profile` is read before Effect CLI, the rest are global flags. */
const globalFlags = ['--json', '--quiet', '--verbose', '--no-color', '--help', '--version', '--safe', '--profile']

/** The flag the first unrecognized option probably meant, when Effect CLI found no local flag to suggest. */
const globalFlagSuggestion = (error: CliError.ShowHelp): string | undefined => {
  const [first] = error.errors
  if (first?._tag !== 'UnrecognizedOption' || first.suggestions.length > 0) return undefined
  return mistypedCommand({ words: [first.option], paths: globalFlags.map(flag => [flag]) })?.suggestion
}

/** effect/cli's parse errors become the same `CliFailure` every other error is: one renderer, exit 2. */
/**
 * The parser spells a missing word its own way (`Missing required argument: thread`); the generated commands say
 * `mao threads show needs <thread>`. One shape for one mistake: read the parser's word back into that spelling, so both
 * channels of the same command answer alike (QA 2026-11-28, 17).
 */
const missingSpelling = (message: string): string | undefined => {
  const argument = /^Missing required argument: (.+)$/u.exec(message)
  if (argument?.[1] !== undefined) return `<${argument[1]}>`
  const option = /^Missing required option: (.+)$/u.exec(message)
  return option?.[1] === undefined ? undefined : `--${option[1].replace(/^--/u, '')}`
}

const fromParseError = (error: CliError.ShowHelp) =>
  Effect.gen(function* () {
    const formatter = yield* CliOutput.Formatter
    const [first] = error.errors
    const path = error.commandPath.join(' ')
    const formatted = error.errors.map(each =>
      formatter
        .formatCliError(each)
        .replace(/^\s*(?:error:\s*)?/iu, '')
        .trim(),
    )
    const spelled = formatted.map(missingSpelling)
    const message = spelled.length > 0 && spelled.every(each => each !== undefined) ? `${path} needs ${spelled.join(', ')}` : formatted.join('; ')
    const suggestion = globalFlagSuggestion(error)
    const hint = `Run \`${path} --help\` for its arguments and flags; \`mao guide commands\` lists every command.`
    return cliErrors.failure(
      message.length === 0 ? `invalid invocation of ${path}` : message,
      suggestion === undefined ? hint : `Did you mean ${suggestion}? ${hint}`,
      usageCodeOf(first?._tag ?? '') ?? 'invalid_value',
    )
  })

/** Help and version go to stdout through `Output`; invalid invocations are rendered by `main` from the failure. */
const presenterFor = (out: typeof Output.Service) =>
  CliOutput.layerPresenter({
    present: event =>
      Effect.gen(function* () {
        const formatter = yield* CliOutput.Formatter
        if (event._tag === 'Help') return yield* out.line(formatter.formatHelpDoc(event.helpDoc))
        if (event._tag === 'Version') return yield* out.line(`${event.name} ${event.version}`)
      }),
  })

export interface RunCliOptions {
  /** Defaults: not a terminal, so no color (tests). `main.ts` passes the process's real answers. */
  readonly environment?: SettingsEnvironment
}

/** The command words of one argv: after the leading settings, up to the first flag; `undefined` for an explicit prompt (`--`, `-p`). */
const typedCommandWords = (args: ReadonlyArray<string>): ReadonlyArray<string> | undefined => {
  if (args.includes('--') || args.includes('-p') || args.includes('--print')) return undefined
  const start = args.findIndex(arg => !leadingSettings.has(arg))
  if (start === -1) return undefined
  const rest = args.slice(start)
  const end = rest.findIndex(arg => arg.startsWith('-'))
  return end === -1 ? rest : rest.slice(0, end)
}

/** The argv when it is its command path alone: no argument and no flag (`mao chat`, `mao context`). */
const bareCommand = (args: ReadonlyArray<string>): ReadonlyArray<string> | undefined => {
  const words = typedCommandWords(args)
  if (words === undefined || words.length === 0) return undefined
  const start = args.findIndex(arg => !leadingSettings.has(arg))
  return start !== -1 && args.length - start === words.length ? words : undefined
}

/**
 * The argv with its command words spelled out (`t l` → `threads list`), so the guard, the manifest's group choice, the
 * help and the parser all read the words the declarations name and no reader has to guess what a letter meant. Only the
 * run of words after the leading settings and before the first flag is touched: a flag's value, a `--` prompt and the
 * words `mao __complete` is asked about stay exactly as typed.
 */
const expandAliases = (args: ReadonlyArray<string>, table: AliasTable): ReadonlyArray<string> => {
  const start = args.findIndex(arg => !leadingSettings.has(arg))
  if (start === -1) return args
  const flag = args.findIndex((arg, index) => index >= start && arg.startsWith('-'))
  const stop = flag === -1 ? args.length : flag
  return [...args.slice(0, start), ...table.expand(args.slice(start, stop)), ...args.slice(stop)]
}

/** Every hand-written command path and group, so an unknown word can be compared to them before any runtime boots. */
const handWrittenPaths: ReadonlyArray<ReadonlyArray<string>> = [
  ['op'], // `ops` alias (`Command.withAlias`)
  ...visibleCommands.map(entry => entry.path.split(' ')),
  ...Object.keys(commandGroups).map(path => path.split(' ')),
].filter(path => (path[0] ?? '').length > 0)

/** Every path and alias of a generated command set, to judge a word once the exposed table is known. */
const generatedPathsOf = (generated: Generated): ReadonlyArray<ReadonlyArray<string>> =>
  generated.commands.flatMap(command => [command.path, ...command.aliases])

/** What the pre-boot guard knows about generated commands: their paths, whether the cached manifest is current, and where it came from. */
interface GeneratedCommandsKnown {
  readonly paths: ReadonlyArray<ReadonlyArray<string>>
  readonly current: boolean
  /** The list is the built-in snapshot: a default installation's commands, not this project's. */
  readonly fromSnapshot: boolean
  /** The letters the placed generated verbs derive (`threads list` → `l`), so an alias expands without a boot. */
  readonly aliases?: ReadonlyArray<CommandAlias>
}

const cachedGenerated = Effect.gen(function* () {
  const { exposedManifest } = yield* Effect.promise(() => import('./exposed/manifest.ts'))
  const { exposedPlan } = yield* Effect.promise(() => import('./exposed/plan.ts'))
  const manifest = yield* exposedManifest.inspect
  // The built-in snapshot lists a default installation's commands, so it lacks the group a project's config enables
  // (`dsh`, from `dsh-compat`). Only this project's own manifest may condemn a word: a snapshot-sourced list judges none.
  return {
    paths: manifest.fromSnapshot ? [] : exposedPlan.paths(manifest.operations),
    // A shorthand is a spelling, not a claim about this installation's commands: the snapshot derives them too.
    aliases: exposedPlan.aliases({ operations: manifest.operations }),
    current: manifest.fresh,
    fromSnapshot: manifest.fromSnapshot,
    manifest,
  }
}).pipe(Effect.orElseSucceed(() => ({ paths: [], aliases: [], current: false, fromSnapshot: true, manifest: undefined })))

/** What an install recorded about one plugin id, read from the config files: no boot, and nothing at all when no file names it. */
const installedPluginState = (id: string) =>
  Effect.gen(function* () {
    const { exposedManifest } = yield* Effect.promise(() => import('./exposed/manifest.ts'))
    return yield* exposedManifest.pluginState(id)
  }).pipe(Effect.orElseSucceed(() => 'absent' as const))

/** Whether this installation's config names a plugin of its own, read from the config files: no boot. */
const configNamesPlugins = Effect.gen(function* () {
  const { exposedManifest } = yield* Effect.promise(() => import('./exposed/manifest.ts'))
  return yield* exposedManifest.configNamesPlugins
}).pipe(Effect.orElseSucceed(() => false))

/**
 * A bare `mao` that names no command starts a thread with the word as its prompt; a typo must not cost a runtime boot.
 * The refusal is a usage failure (exit 2), its hint names the command that was meant and how to send the word as a prompt.
 *
 * Before a boot the guard only knows the hand-written tree plus the cached manifest. A hand-written group merges generated
 * verbs under its path (`mao threads export`), so a word below one cannot be judged unless that manifest is current:
 * defer there and `runCli` asks again with the table its boot built. Refusing on a cold or stale cache made a real
 * generated command look like a typo (`export` → `import`).
 */
const refuseMistypedCommand = <Known extends GeneratedCommandsKnown, R>(options: {
  readonly args: ReadonlyArray<string>
  /** Read only when the words are not all hand-written, so a known command never pays for the manifest. */
  readonly generated: Effect.Effect<Known, never, R>
}): Effect.Effect<Known | undefined, CliFailure, R | FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const words = typedCommandWords(options.args)
    if (words === undefined || words.length === 0) return
    if (words[0] !== undefined && isKnownCommand(words, handWrittenPaths)) return
    const generated = yield* options.generated
    const asksForACommand = words.length > 1 || options.args.some(arg => arg === '--help' || arg === '-h')
    const paths = [...handWrittenPaths, ...generated.paths]
    // A command the whole table knows (`mao hello greet Ada`, a generated command) is not judged at all; the boot's table
    // is what knows it, and it is the one that answers.
    if (isKnownCommand(words, paths)) return generated
    const mistyped = mistypedCommand({ words, paths })
    /**
     * A root word one keystroke from a command (or a prefix of one) is a typo whether or not this process has read the
     * installation's table; a looser guess waits for it, because the word may be a command a plugin adds. A word below a
     * group waits too, unless the table is current: that is where generated verbs live (`mao threads export`).
     */
    const certainTypo = mistyped !== undefined && mistyped.certain && (mistyped.index === 0 || generated.current)
    if (certainTypo) {
      const asPrompt = `${words.join(' ')}`
      return yield* Effect.fail(
        cliErrors.failure(
          `unknown command "${mistyped.word}"`,
          `Did you mean mao ${mistyped.suggestion}? To send it as a prompt anyway: mao -- ${asPrompt} (or quote it: mao "${asPrompt}"). Run mao --help for every command.`,
          'unknown_command',
        ),
      )
    }
    // A word that names no command is a prompt only when it is the whole command line (`mao "explain this"`): a second
    // word, or `--help`, asks for a command that does not exist, so name it instead of answering with the root's help.
    // Only the root word is judged here: once it names a command, the words after it are that command's arguments
    // (`mao context <threadId>`, `mao mode <thread> plan`), never command words the table has to list. A group's own
    // verbs (`mao threads list`) are the parser's business for the same reason: the table lists the operations a
    // command calls, not every subcommand a group builds.
    const [word = ''] = words
    if (!generated.current || !asksForACommand || isKnownCommand([word], paths)) return generated
    // A word the installation's config names as a plugin is a command the person expected: say which plugin and how to
    // get it back, instead of the generic line about plugins a first-run reader has no plugin in yet.
    const plugin = yield* installedPluginState(word)
    if (plugin !== 'absent')
      return yield* Effect.fail(
        cliErrors.failure(
          plugin === 'disabled'
            ? `the ${word} plugin is disabled, so mao ${word} is not a command`
            : `the ${word} plugin is installed, but its commands are not loaded`,
          plugin === 'disabled'
            ? `Enable it: mao plugins enable ${word}. If it will not load, mao plugins history says what its file did, and mao plugins update ${word} reinstalls it.`
            : `mao plugins history says what its file did; fix that file, or reinstall it with mao plugins update ${word}.`,
          'unknown_command',
        ),
      )
    // A snapshot-sourced list speaks for a default installation only, and this one names plugins of its own in its config:
    // the word may be a command they add once they load (`dsh`, from `dsh-compat`), so the snapshot's silence proves
    // nothing here and the parser answers instead of a refusal.
    if (generated.fromSnapshot) {
      const named = yield* configNamesPlugins
      if (named) return generated
    }
    const asPrompt = `${words.join(' ')}`
    return yield* Effect.fail(
      cliErrors.failure(
        `unknown command "${word}"`,
        `To send it as a prompt: mao -- ${asPrompt} (or quote it: mao "${asPrompt}"). Run mao --help for every command; a plugin's own commands appear once its plugin is installed and enabled (mao plugins list).`,
        'unknown_command',
      ),
    )
  })

/** The `mao` command line. Effect log records (plugin-load warnings, failed boot recovery) are diagnostics: stderr,
 * never results. Usage errors and help become a `CliFailure` / success here, so `main` owns every exit code.
 */
export const runCli = (argv: ReadonlyArray<string>, options: RunCliOptions = {}) => {
  const settings = settingsFromArgs(argv, options.environment ?? { stdoutIsTerminal: false, noColor: false, dumbTerminal: false })
  const leading = leadingOptions(argv)
  const safe = leading.safe
  // `mao help` is the word for the global --help flag, never a prompt: without this, a terminal opened the REPL with
  // "help" as its first message and created a thread titled after it. `mao help <group>` is the same word for
  // `<group> --help`, so the help screen's own hint works: one renderer, whichever spelling a person tries.
  const typed = normalizeBareResume(leading.args[0] === 'help' ? (leading.args.length === 1 ? ['--help'] : [...leading.args.slice(1), '--help']) : leading.args)
  const command = Effect.gen(function* () {
    // The declared aliases first: they are plain data, so `mao t l` is `mao threads list` before the guard, the manifest's
    // group choice or the parser reads a word. A generated verb's own letter arrives with the cached manifest, which is a
    // file read, not a boot.
    const cached = yield* cachedGenerated
    const known = expandAliases(typed, commandAliases.build({ derived: cached.aliases ?? [], paths: cached.paths }))
    yield* refuseMistypedCommand({ args: known, generated: Effect.succeed(cached) })
    const generated = yield* generatedFor.args(known, cached.manifest)
    // A boot may have made a table the cache did not have; expand again so its words and their letters parse either way.
    const args = expandAliases(typed, commandAliases.table({ generated }))
    // The cache was cold or stale above; the boot (when it happened) built the current table, so judge the words again.
    // An argv that booted nothing (`--help`) still reads the built-in snapshot, which is no project's own table.
    const fromSnapshot = cached.manifest?.fromSnapshot === true && !needsCurrent(args)
    yield* refuseMistypedCommand({
      args,
      generated: Effect.succeed({ paths: fromSnapshot ? [] : generatedPathsOf(generated), current: true, fromSnapshot }),
    })
    const words = typedCommandWords(args)
    const paths = [...handWrittenPaths, ...generatedPathsOf(generated)]
    const unknownBelowACommand = words !== undefined && words.length > 1 && isKnownCommand([words[0] ?? ''], paths) && !isKnownCommand(words, paths)
    const runArgs = unknownBelowACommand ? args.filter(arg => arg !== '--help' && arg !== '-h') : args
    const only = rootWord(args, generated)
    // `mao --help` prints the everyday commands and names the groups; `--all` prints the whole tree through the parser
    // below, and a group's own help is that group's. Nothing here boots: the generated plan is the cached manifest.
    if (helpTiers.request(runArgs) !== undefined) return yield* Effect.flatMap(Output, out => out.line(helpTiers.render({ generated })))
    if (args[0] === '__complete') {
      const words = args[1] === '--' ? args.slice(2) : args.slice(1)
      const parsers = yield* contributedTree.parsers(words[0])
      const command = makeCli(generated, undefined, parsers)
      const module = yield* Effect.promise(() => import('./commands/completions.ts'))
      return yield* module.completions.printCandidates({ command, words, generated })
    }
    const parsers = yield* contributedTree.parsers(only)
    const command = makeCli(generated, only, parsers)
    const out = yield* Output
    const formatter = CliOutput.defaultFormatter({ colors: settings.color })
    // A bare command whose required argument is missing prints its help first (golden rule 11): the reader sees what to
    // pass, then the usage failure. `--help` on the same tree is the one renderer for that help.
    const printHelp = (path: ReadonlyArray<string>) => Command.runWith(command, { version: versionLabel })([...path, '--help']).pipe(Effect.ignore)
    return yield* Command.runWith(command, { version: versionLabel })(runArgs).pipe(
      Effect.catchIf(CliError.isCliError, error => {
        if (error._tag !== 'ShowHelp') return Effect.fail(cliErrors.failure(error.message, 'Run `mao --help`.', 'invalid_value'))
        if (error.errors.length === 0) return Effect.void
        const path = error.commandPath.slice(1)
        const bare = bareCommand(args)
        const missingOnly = error.errors.every(each => each._tag === 'MissingArgument' || each._tag === 'MissingOption')
        const help = missingOnly && bare !== undefined && bare.join(' ') === path.join(' ') ? printHelp(bare) : Effect.void
        return Effect.flatMap(help, () => Effect.flatMap(fromParseError(error), Effect.fail))
      }),
      // Generated handlers report missing input themselves (`mao context needs <thread-id>`): same help, same exit code.
      Effect.catchIf(
        (error): error is CliFailure => error._tag === 'CliFailure' && error.code === 'missing_required',
        error => {
          const bare = bareCommand(args)
          if (bare === undefined) return Effect.fail(error)
          const usage = `mao ${bare.join(' ')}`
          // A group with a `list` verb runs it when called bare, so `mao handoff` reports `mao handoff list needs …`.
          const missingArgument = error.message.startsWith(`${usage} needs `) || error.message.startsWith(`${usage} list needs `)
          return missingArgument ? Effect.ignore(printHelp(bare)).pipe(Effect.andThen(Effect.fail(error))) : Effect.fail(error)
        },
      ),
      Effect.provide(Layer.mergeAll(presenterFor(out), CliOutput.layer(formatter), CliConfig.layer({ builtIns: [GlobalFlag.Help, GlobalFlag.Version] }))),
      Effect.provideService(CliOutput.Formatter, formatter),
    )
  }).pipe(
    Effect.provideService(Logger.LogToStderr, true),
    Effect.provideService(CliSettings, settings),
    // The build's own version, for a contributed command that names a release asset (`mao assist`'s one-liner).
    Effect.provideService(CliVersion, version),
  )
  const profile = leading.profile
  return Effect.gen(function* () {
    if (profile === '')
      return yield* Effect.fail(
        cliErrors.failure('--profile needs a name', 'Run `mao profiles list` to see them: `mao --profile <name> <command>`.', 'invalid_value'),
      )
    const current = yield* ConfigProvider.ConfigProvider
    const fromEnv: Record<string, string> = {}
    if (profile !== undefined) fromEnv['MAOCODE_PROFILE'] = profile
    if (safe) fromEnv['MAOCODE_SAFE'] = '1'
    const injected = Object.keys(fromEnv).length === 0 ? current : ConfigProvider.orElse(ConfigProvider.fromEnv({ env: fromEnv }), current)
    // `MAOCODE_SAFE` may already be in the environment (a shell, a test's provider): read it through the same provider
    // the runtime does, so `--safe` and the variable mean the same boot.
    const envSafe = Option.getOrElse(yield* Config.option(Config.String('MAOCODE_SAFE')), () => '')
    if (safe || envSafe !== '') {
      const out = yield* Output
      yield* out.status(
        'safe mode: core plugins only, no profile or project plugins (no profile settings, no project config, no plugin files). Drop --safe or unset MAOCODE_SAFE to boot normally.',
      )
    }
    return yield* command.pipe(
      Effect.provideService(ConfigProvider.ConfigProvider, injected),
      // Diagnostics stay diagnostics, and normal CLI output never shows INFO records (boot progress, plugin chatter):
      // a WARN carries the recovery command when a person must act.
      Effect.provideService(References.MinimumLogLevel, 'Warn'),
    )
  })
}

/**
 * Runs the CLI and returns the process exit code: 0, or the failure's code after rendering it on stderr — the JSON
 * envelope with `--json` (and headless json/stream-json), `error:`/`hint:` lines otherwise. stdout never holds an error.
 */
export const runMain = (args: ReadonlyArray<string>, options: RunCliOptions = {}): Effect.Effect<number, never, CliRequirements> =>
  Effect.gen(function* () {
    const settings = settingsFromArgs(args, options.environment ?? { stdoutIsTerminal: false, noColor: false, dumbTerminal: false })
    const out = yield* Output
    const exit = yield* Effect.exit(runCli(args, options))
    if (exit._tag === 'Success') return 0
    const failure = Cause.findErrorOption(exit.cause).pipe(Option.map(cliErrors.renderError))
    if (Option.isNone(failure)) {
      if (Cause.hasInterruptsOnly(exit.cause)) return errorCodes.cancelled
      yield* out.status(`error: ${Cause.pretty(exit.cause)}`)
      return 1
    }
    const error = failure.value
    if (settings.json) yield* out.status(JSON.stringify(cliErrors.envelope(error)))
    // `--verbose` adds the cause as it arrived (tag, fields, stack): a plain reader gets the sentence and the next step.
    else yield* out.status(`error: ${error.message}\nhint: ${error.hint}${settings.verbose && error.detail !== undefined ? `\ncause: ${error.detail}` : ''}`)
    return cliErrors.exitCodeOf(error)
  })
