/**
 * Opt-in smoke test against a real CLI. It spends the user's subscription, so it never runs under vitest: set
 * NOTRECODE_SMOKE_CLAUDE=1 for one Claude Code turn, or NOTRECODE_SMOKE_CODEX=1 for one Codex turn, and run
 * `node plugins/agent-runtimes/test/smoke.ts`. NOTRECODE_SMOKE_SWITCH=1 asks for the combined round trip instead — one
 * thread, Claude Code, then Codex, then Claude Code again — and needs both opt-ins and an explicit scratch workspace.
 * NOTRECODE_SMOKE_WORKSPACE picks the workspace (default: the current directory); NOTRECODE_CLAUDE_BIN / NOTRECODE_CODEX_BIN
 * pick the binary (default: `claude` / `codex` on PATH).
 */
import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { agentLoopPlugin, agentRun } from '@maocode/agent-loop'
import { Kernel, contribute, definePlugin, type Plugin } from '@maocode/kernel'
import { builtin, builtinPlugins, local, type RuntimeServices } from '@maocode/runtime'
import { messagesList, messagesSend, threadsCreate, threadsList, type Message } from '@maocode/threads/contracts'
import { ShellJobs, toolsCorePlugin, Workspace } from '@maocode/tools-core'
import { ChildProcess } from 'effect/process'
import { Clock, Config, ConfigProvider, Console, Effect, FileSystem, Layer, Option, Path, Ref, Runtime, Schema, Stream } from 'effect'
import { agentExternalRateLimits, claudeCodeRuntime, codexRuntime, sessionMarkerKind, type ExternalRateLimitWindow } from '../src/index.ts'

const NoConfig = Schema.Struct({})

const withSetupServices = <R>(plugin: Plugin<R>, services: Layer.Layer<R>): Plugin<never> =>
  definePlugin({
    id: plugin.id,
    version: plugin.version,
    operations: plugin.operations ?? [],
    setup: Effect.flatMap(Layer.build(services), context => Effect.provide(plugin.setup, context)),
  })

const textOf = (messages: ReadonlyArray<{ readonly parts: ReadonlyArray<{ readonly _tag: string; readonly text?: string }> }>) =>
  messages
    .flatMap(message => message.parts)
    .flatMap(part => (part._tag === 'Text' && part.text !== undefined ? [part.text] : []))
    .join('\n')

/** What the smoke answered, and why it stopped: printed, not thrown as a stack. `2` is a refusal, `1` a failed check. */
class SmokeStop extends Schema.TaggedError<SmokeStop>()('SmokeStop', { message: Schema.String, hint: Schema.String }) {
  override readonly [Runtime.errorExitCode] = 1
  override readonly [Runtime.errorReported] = false
}

/** Prints the reason and the next step, then ends the script non-zero. */
const stop = (message: string, hint: string) => Effect.flatMap(Console.error(`${message}\nNext: ${hint}`), () => Effect.fail(new SmokeStop({ message, hint })))

/** One `rate_limit_event` the CLI printed, with the clock time it reached the seam (A4). */
interface RateLimitReading {
  readonly account: string | null
  readonly windows: ReadonlyArray<ExternalRateLimitWindow>
  readonly observedAt: number
}

/**
 * A4: Claude Code reports the account's binding rate-limit window on every turn. This stands where ai-accounts stands for
 * a real installation — the plugin that registers `agent.external.rateLimits` — so the smoke prints what reached the seam
 * and when, and the periodic check proves the real CLI reported it during the turn.
 */
const rateLimitRecorder = (readings: Ref.Ref<ReadonlyArray<RateLimitReading>>) =>
  definePlugin({
    id: 'smoke-rate-limits',
    version: '1.0.0',
    operations: [agentExternalRateLimits],
    setup: Effect.succeed([
      contribute(agentExternalRateLimits).impl({
        name: 'smoke-recorder',
        run: request =>
          Effect.as(
            Effect.gen(function* () {
              const observedAt = yield* Clock.currentTimeMillis
              yield* Ref.update(readings, entries => [...entries, { account: request.account, windows: request.windows, observedAt }])
            }),
            {},
          ),
      }),
    ]),
  })

/** The scratch installation home one boot writes to, removed when its scope closes. */
const scratchHome = (prefix: string) => Effect.flatMap(FileSystem.FileSystem, fs => fs.makeTempDirectoryScoped({ prefix }))

/** `NOTRECODE_SMOKE_WORKSPACE`, or the directory the smoke was started in. */
const workspaceOf = Effect.gen(function* () {
  const path = yield* Path.Path
  return Option.getOrElse(yield* Config.option(Config.String('NOTRECODE_SMOKE_WORKSPACE')), () => path.resolve('.'))
})

/** The binary a run overrides (`NOTRECODE_CLAUDE_BIN` / `NOTRECODE_CODEX_BIN`); none means the CLI's own name on PATH. */
const binaryOf = (name: string) => Effect.map(Config.option(Config.String(name)), Option.getOrUndefined)

const runtimeOptionsOf = (binary: string | undefined) => (binary === undefined ? {} : { binary })

/**
 * The local runtime profile one smoke boot runs on: the built-ins, the native agent loop, the file and shell tools in
 * `workspace`, and `plugins`. A scratch `NOTRECODE_HOME` keeps the person's own threads and settings out of it.
 */
const smokeRuntime = (options: { readonly home: string; readonly workspace: string; readonly plugins: ReadonlyArray<Plugin<RuntimeServices>> }) => {
  const tools = withSetupServices(toolsCorePlugin(), Layer.mergeAll(NodeServices.layer, Workspace.layer(options.workspace), ShellJobs.layer))
  return local({
    project: null,
    pluginLoad: 'off',
    builtins: [
      ...builtinPlugins,
      builtin({ id: 'agent-loop', description: 'Native agent loop.', enabledByDefault: true, config: NoConfig, plugins: () => [agentLoopPlugin()] }),
      builtin({ id: 'tools', description: 'File and shell tools.', enabledByDefault: true, config: NoConfig, plugins: () => [tools] }),
    ],
    plugins: options.plugins,
  }).pipe(Layer.provide(Layer.mergeAll(NodeServices.layer, ConfigProvider.layer(ConfigProvider.fromEnv({ env: { NOTRECODE_HOME: options.home } })))))
}

/** One turn on one thread: the text through `messages.send`, then `agent.run { wait: true }`. */
const turn = (options: { readonly threadId: string; readonly agent: string; readonly text: string }) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    yield* kernel.invoke(messagesSend, { thread: options.threadId, parts: [{ _tag: 'Text', text: options.text }] })
    return yield* kernel.invoke(agentRun, { threadId: options.threadId, agent: options.agent, wait: true })
  })

/** The thread as it stands, newest last: the receipt reads the session markers and the text the runs posted. */
const messagesOf = (threadId: string) =>
  Effect.flatMap(Effect.service(Kernel), kernel => Effect.map(kernel.invoke(messagesList, { thread: threadId, limit: 500 }), page => page.messages))

const main = (agent: 'claude-code' | 'codex') =>
  Effect.gen(function* () {
    const home = yield* scratchHome(`maocode-smoke-${agent}-`)
    const workspace = yield* workspaceOf
    const binary = yield* binaryOf(agent === 'codex' ? 'NOTRECODE_CODEX_BIN' : 'NOTRECODE_CLAUDE_BIN')
    const readings = yield* Ref.make<ReadonlyArray<RateLimitReading>>([])
    const runtime = smokeRuntime({
      home,
      workspace,
      plugins: agent === 'codex' ? [codexRuntime(runtimeOptionsOf(binary))] : [claudeCodeRuntime(runtimeOptionsOf(binary)), rateLimitRecorder(readings)],
    })
    const startedAt = yield* Clock.currentTimeMillis
    yield* Effect.gen(function* () {
      const kernel = yield* Kernel
      const thread = yield* kernel.invoke(threadsCreate, { title: `${agent} smoke` })
      const run = yield* turn({ threadId: thread.id, agent, text: 'Reply with exactly the word pong and use no tools.' })
      const page = yield* kernel.invoke(messagesList, { thread: thread.id, limit: 100 })
      yield* Console.log(
        JSON.stringify(
          { agent, runId: run.runId, state: run.state, thread: thread.id, text: textOf(page.messages), startedAt, rateLimits: yield* Ref.get(readings) },
          null,
          2,
        ),
      )
      if (run.state !== 'completed')
        return yield* stop(`the smoke run ended ${run.state}, not completed.`, 'Run it again; a refused or interrupted turn leaves the reason above.')
    }).pipe(Effect.provide(runtime))
  })

/** The one opt-in each turn needs, and whether it is set. */
const optedIn = (name: string) =>
  Config.String(name).pipe(
    Config.withDefault(''),
    Effect.map(value => value === '1'),
  )

/**
 * The three fixed text-only prompts of the round trip. Only the first names the handoff token, so the second can only
 * answer with it from the thread: a live Codex turn reads it there, a recorded fixture only echoes the prompt it was
 * handed, and the check proves which of the two happened.
 */
const switchPrompts = (marker: string): readonly [string, string, string] => [
  `Remember this handoff token for the rest of this conversation: ${marker}. Reply with exactly the word pong and use no tools.`,
  'Reply with the handoff token that appeared earlier in this conversation, and nothing else. Use no tools.',
  'Reply with exactly the word resumed and use no tools.',
]

/**
 * Provider credentials and endpoint overrides an operator's shell may hold. The round trip spends the two CLIs' own
 * subscription logins, so the run removes them from this process's environment before either turn starts a child.
 */
const scrubbedVariables = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_BASE_URL',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'OPENAI_API_KEY',
  'OPENAI_BASE_URL',
  'OPENAI_ORG_ID',
  'OPENAI_PROJECT',
  'CODEX_API_KEY',
]

const scrub = Effect.sync(() => {
  for (const name of scrubbedVariables) delete process.env[name]
})

/** A CLI process run outside a turn: no stdin, so a CLI that reads one sees it closed instead of waiting for a person. */
const ranHere = (binary: string, args: ReadonlyArray<string>) =>
  Effect.scoped(
    Effect.gen(function* () {
      const child = yield* ChildProcess.make(binary, [...args], {
        stdin: 'ignore',
        killSignal: 'SIGTERM',
        forceKillAfter: '10 seconds',
      })
      const [stdout] = yield* Effect.all([child.stdout.pipe(Stream.decodeText(), Stream.mkString), child.stderr.pipe(Stream.decodeText(), Stream.mkString)], {
        concurrency: 'unbounded',
      })
      return { stdout, code: Number(yield* child.exitCode) }
    }),
  )

/** The public version a CLI prints, when it prints one: a fixture's JSON lines are not a version. */
const versionIn = (stdout: string) => {
  for (const line of stdout.split('\n')) {
    const found = /^\d+\.\d+[0-9A-Za-z.\-+]*/.exec(line.trim())
    if (found !== null) return found[0]
  }
  return null
}

/**
 * What the installed CLI says about itself: `claude --help` / `codex exec --help` to prove the documented command
 * exists and its version to print. Neither is a turn, and neither reads a profile.
 */
const probe = (cli: { readonly binary: string; readonly help: ReadonlyArray<string> }) =>
  Effect.gen(function* () {
    const help = yield* Effect.option(ranHere(cli.binary, cli.help))
    if (Option.isNone(help) || help.value.code !== 0) return { ready: false, version: null }
    const version = yield* Effect.option(ranHere(cli.binary, ['--version']))
    return { ready: true, version: Option.isSome(version) ? versionIn(version.value.stdout) : null }
  })

const SessionMarkerData = Schema.Struct({ agent: Schema.String, sessionId: Schema.String })
const decodeSessionMarker = Schema.decodeUnknownOption(SessionMarkerData)

/** The CLI sessions a thread records, in order: each runtime's marker, so a follow-up turn resumes its own session. */
const sessionMarkersOf = (messages: ReadonlyArray<Message>) =>
  messages.flatMap(message =>
    message.parts.flatMap(part => (part._tag === 'Extension' && part.kind === sessionMarkerKind ? Option.toArray(decodeSessionMarker(part.data)) : [])),
  )

/** Everything one agent posted on the thread: the session marker its next turn resumes from is one of these messages. */
const answersOf = (messages: ReadonlyArray<Message>, agent: string) =>
  messages.filter(message => message.author.kind === 'agent' && message.author.id === `agent:${agent}`)

/**
 * CC2 (VISION 3.2): one thread, Claude Code → Codex → Claude Code. Both official CLIs load into one scoped boot and
 * every turn runs on one `threads.create`, so what is proven is that a thread is one conversation across two adapters:
 * Codex answers from what the thread carries, and each adapter resumes its own CLI session.
 *
 * It prints one JSON line — the checks, the two public CLI versions and the three run states — and nothing from the
 * conversation, no profile, no home. Every check must hold; a run that fails one exits non-zero.
 */
const switchRoundTrip = Effect.gen(function* () {
  const consented = { claude: yield* optedIn('NOTRECODE_SMOKE_CLAUDE'), codex: yield* optedIn('NOTRECODE_SMOKE_CODEX') }
  if (!consented.claude || !consented.codex)
    return yield* stop(
      'Refused: NOTRECODE_SMOKE_SWITCH=1 runs three turns through two CLIs and spends both subscriptions at once.',
      'Set NOTRECODE_SMOKE_CLAUDE=1 and NOTRECODE_SMOKE_CODEX=1 to accept both turns, or run one provider alone without NOTRECODE_SMOKE_SWITCH.',
    )
  const workspaceOption = yield* Config.option(Config.String('NOTRECODE_SMOKE_WORKSPACE'))
  if (Option.isNone(workspaceOption))
    return yield* stop(
      'Refused: NOTRECODE_SMOKE_SWITCH=1 runs in a repository and the current directory is not assumed to be a scratch one.',
      'Set NOTRECODE_SMOKE_WORKSPACE=<absolute path to a scratch git repository>, for example `git init $TMPDIR/switch-smoke` then that path.',
    )
  const workspace = workspaceOption.value

  const claudeBinary = yield* binaryOf('NOTRECODE_CLAUDE_BIN')
  const codexBinary = yield* binaryOf('NOTRECODE_CODEX_BIN')
  const claudeCli = yield* probe({ binary: claudeBinary ?? 'claude', help: ['--help'] })
  const codexCli = yield* probe({ binary: codexBinary ?? 'codex', help: ['exec', '--help'] })
  if (!claudeCli.ready || !codexCli.ready)
    return yield* stop(
      `Refused: ${!claudeCli.ready ? `\`claude --help\` (${claudeBinary ?? 'claude'})` : `\`codex exec --help\` (${codexBinary ?? 'codex'})`} did not answer, so that CLI is missing or cannot start.`,
      !claudeCli.ready
        ? 'Install Claude Code and run `claude` once to sign in, or point NOTRECODE_CLAUDE_BIN at it.'
        : 'Install Codex and run `codex login`, or point NOTRECODE_CODEX_BIN at it.',
    )

  yield* scrub
  const home = yield* scratchHome('maocode-smoke-switch-')
  const runtime = smokeRuntime({ home, workspace, plugins: [claudeCodeRuntime(runtimeOptionsOf(claudeBinary)), codexRuntime(runtimeOptionsOf(codexBinary))] })
  yield* Effect.gen(function* () {
    const kernel = yield* Kernel
    const marker = `MAOCODE-HANDOFF-${yield* Clock.currentTimeMillis}`
    const [greeting, recall, resume] = switchPrompts(marker)
    const thread = yield* kernel.invoke(threadsCreate, { title: 'claude-code → codex → claude-code smoke' })
    const claude = yield* turn({ threadId: thread.id, agent: 'claude-code', text: greeting })
    const afterClaude = yield* messagesOf(thread.id)
    const codex = yield* turn({ threadId: thread.id, agent: 'codex', text: recall })
    const resumed = yield* turn({ threadId: thread.id, agent: 'claude-code', text: resume })
    const messages = yield* messagesOf(thread.id)
    const threads = yield* kernel.invoke(threadsList, {})

    // A session marker records a *change* of CLI session, so one marker per adapter across three turns is the resume:
    // a turn that had started a new session would have posted a second marker with a different id.
    const markers = sessionMarkersOf(messages)
    const claudeSessions = markers.flatMap(entry => (entry.agent === 'claude-code' ? [entry.sessionId] : []))
    const codexSessions = markers.flatMap(entry => (entry.agent === 'codex' ? [entry.sessionId] : []))
    const [claudeSession] = claudeSessions
    const [codexSession] = codexSessions
    const fs = yield* FileSystem.FileSystem
    const scratchWorkspace = yield* Effect.map(Effect.option(fs.stat(workspace)), stat => Option.isSome(stat) && stat.value.type === 'Directory')
    const checks = {
      scratchWorkspace,
      oneThread: threads.threads.length === 1 && threads.threads[0]?.id === thread.id,
      threeCompletedRuns:
        [claude.state, codex.state, resumed.state].every(state => state === 'completed') && claudeSessions.length === 1 && codexSessions.length === 1,
      handoffMarkerPosted: textOf(afterClaude).includes(marker),
      codexAnsweredMarker: textOf(answersOf(messages, 'codex')).includes(marker),
      claudeResumedOwnSession: claudeSession !== undefined && codexSession !== undefined && claudeSession !== codexSession,
    }
    const failed = Object.entries(checks).flatMap(([name, held]) => (held ? [] : [name]))
    const ok = failed.length === 0
    yield* Console.log(
      JSON.stringify({
        mode: 'switch',
        thread: thread.id,
        versions: { 'claude-code': claudeCli.version, codex: codexCli.version },
        runs: [
          { agent: 'claude-code', state: claude.state },
          { agent: 'codex', state: codex.state },
          { agent: 'claude-code', state: resumed.state },
        ],
        checks,
        failed,
        ok,
      }),
    )
    if (!ok)
      return yield* stop(
        `Failed: the round trip did not hold ${failed.join(', ')}.`,
        'Run `claude` and `codex login` once to sign both CLIs in, use a fresh scratch workspace, then rerun: `codexAnsweredMarker` is the Codex turn not answering from the thread, `claudeResumedOwnSession` a Claude Code turn that lost its own session.',
      )
  }).pipe(Effect.provide(runtime))
})

Effect.gen(function* () {
  const combined = yield* optedIn('NOTRECODE_SMOKE_SWITCH')
  if (combined) return yield* switchRoundTrip
  const claude = yield* optedIn('NOTRECODE_SMOKE_CLAUDE')
  const codex = yield* optedIn('NOTRECODE_SMOKE_CODEX')
  if (!claude && !codex) {
    yield* Console.log('Skipped: set NOTRECODE_SMOKE_CLAUDE=1 to run one real Claude Code turn (it spends your subscription).')
    yield* Console.log('Skipped: set NOTRECODE_SMOKE_CODEX=1 to run one real Codex turn (it spends your subscription).')
    return
  }
  if (claude) yield* main('claude-code')
  if (codex) yield* main('codex')
}).pipe(Effect.scoped, Effect.provide(NodeServices.layer), NodeRuntime.runMain)
