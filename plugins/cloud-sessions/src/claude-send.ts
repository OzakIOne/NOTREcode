import { agentExternalCli } from '@notrecode/agent-runtime-contracts/cli'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { Duration, Effect, FileSystem, Option, Record, Schema, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { leaseAs } from './account-lease.ts'
import type { CloudRecords, CloudSessionChange } from './records.ts'

/** The official `claude` CLI, signed in as one account. */
export interface ClaudeCli {
  readonly binary: string
  readonly args: ReadonlyArray<string>
  readonly environment: Record.ReadonlyRecord<string, string | undefined>
}

/** Sign-ins and switches that would make `claude` use something other than the account's own sign-in. Removed, never passed on. */
const otherSignIns = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX']

/** How long `claude -p --cloud` may take to answer; it queues the message and exits, so a longer wait is a lost answer. */
const answerWithin = Duration.seconds(60)

/** The one command of a message: its text is never in it, because every user of the machine can list a process’s arguments. */
const claudeCommand = (remote: string) => ['-p', '--cloud', remote, '--output-format', 'json']

/**
 * Claude Code signed in as exactly `account`, from that account’s own config folder, or a refusal. The API keys and
 * Bedrock or Vertex switches of the environment are removed, so none of them can win over the account’s sign-in.
 */
export const claudeAs = Effect.fn('cloud claude account')(function* (account: string, threadId: string) {
  const kernel = yield* Kernel
  const lease = yield* leaseAs('claude', 'CLAUDE_CONFIG_DIR', account, threadId)
  // No plugin that says which CLI to run is the same as one that has no opinion.
  const cli = yield* Effect.orElseSucceed(kernel.invoke(agentExternalCli, { agent: 'claude' }), () => null)
  const environment = {
    ...Record.map(lease.environment, value => value ?? undefined),
    ...Object.fromEntries(otherSignIns.map(name => [name, undefined])),
  }

  return { binary: cli?.binary ?? 'claude', args: cli?.args ?? [], environment } satisfies ClaudeCli
})

/** The answer of `claude -p --cloud --output-format json`: the message is queued, or it was refused before it was. */
const Answer = Schema.Union([
  Schema.Struct({ ok: Schema.Literal(true), session_id: Schema.String, url: Schema.optionalKey(Schema.String) }),
  Schema.Struct({ ok: Schema.Literal(false), session_id: Schema.optionalKey(Schema.String), error: Schema.String }),
])
const decodeAnswer = Schema.decodeUnknownOption(Schema.fromJsonString(Answer))

/**
 * Configuration errors the CLI prints to stderr before any session is touched, with no JSON (the list of the official
 * docs). The line that matches is the reason the message was not sent.
 */
const configuration = [
  /^Error: Cloud sessions aren't available with .+\.$/u,
  /^Error: Cloud sessions are disabled by your organization's policy/u,
  /^Error: Couldn't verify your organization's policy for cloud sessions/u,
  /^Error: Cloud sessions aren't available:/u,
  /^Error: Attaching to an existing cloud session is not enabled for your account\./u,
  /^Error: Cloud sessions need a claude\.ai sign-in/u,
  /^Error: Unable to get organization UUID/u,
]

const lines = (text: string) =>
  text
    .split('\n')
    .map(line => line.trim())
    .filter(line => line !== '')

/**
 * What the process proves. A JSON answer decides it: queued, or refused with its error. A known configuration error is
 * not sent. Anything else may or may not have been queued, so it is `lost`, which is `unsure` and never sent again.
 */
const outcomeOf = (stdout: string, stderr: string, code: number | null): CloudSessionChange => {
  const last = lines(stdout).at(-1) ?? ''
  const answer = Option.orElse(decodeAnswer(stdout.trim()), () => decodeAnswer(last))
  if (Option.isSome(answer))
    return answer.value.ok
      ? { event: 'queued', detail: null, ...(answer.value.url === undefined ? {} : { url: answer.value.url }) }
      : { event: 'notSent', detail: answer.value.error }

  const known = lines(stderr).find(line => configuration.some(pattern => pattern.test(line)))
  if (known !== undefined) return { event: 'notSent', detail: known }

  const said = lines(stderr).at(-1)
  return {
    event: 'lost',
    detail:
      said ??
      (code === null
        ? 'claude ended without saying whether the message was queued.'
        : `claude ended with code ${code} without saying whether the message was queued.`),
  }
}

/** A kept output is read from its end: the answer is the last line, and the reason of a failure is printed last. */
const keptFrom = (stream: Stream.Stream<Uint8Array, unknown>) =>
  stream.pipe(
    Stream.decodeText,
    Stream.runFold(
      () => '',
      (kept, text) => `${kept}${text}`.slice(-65_536),
    ),
  )

/**
 * Hands one recorded message to `claude -p --cloud` and records what its answer proves. The message goes in on stdin, in
 * an empty disposable folder, and the process is killed if it does not answer within a minute. Nothing is retried: a
 * message that may have been queued is `unsure`, and only a person settles it.
 */
export const runClaude = Effect.fn('cloud claude send')(
  function* (records: CloudRecords, session: { readonly id: string; readonly turn: number }, cli: ClaudeCli, remote: string, message: string) {
    const fs = yield* FileSystem.FileSystem
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const folder = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-cloud-' }).pipe(Effect.result)
    if (folder._tag === 'Failure') {
      yield* records.learn(session.id, session.turn, { event: 'notSent', detail: 'The empty folder the message is sent from could not be made.' })
      return
    }
    const cwd = folder.success
    const started = yield* spawner
      .spawn(
        ChildProcess.make(cli.binary, [...cli.args, ...claudeCommand(remote)], {
          cwd,
          env: cli.environment,
          extendEnv: true,
          forceKillAfter: '2 seconds',
          stdin: Stream.make(new TextEncoder().encode(message)),
        }),
      )
      .pipe(Effect.result)
    if (started._tag === 'Failure') {
      yield* records.learn(session.id, session.turn, { event: 'notSent', detail: `\`${cli.binary}\` could not be started.` })
      return
    }
    const handle = started.success
    const finished = yield* Effect.all(
      {
        stdout: keptFrom(handle.stdout),
        stderr: keptFrom(handle.stderr),
        code: Effect.map(handle.exitCode, Number),
      },
      { concurrency: 'unbounded' },
    ).pipe(Effect.timeoutOption(answerWithin), Effect.result)
    if (finished._tag === 'Failure') {
      yield* records.learn(session.id, session.turn, {
        event: 'lost',
        detail: 'the answer of claude could not be read: the message may or may not have been queued.',
      })
      return
    }
    if (Option.isNone(finished.success)) {
      yield* handle.kill({ killSignal: 'SIGKILL' }).pipe(Effect.ignore)
      yield* records.learn(session.id, session.turn, {
        event: 'lost',
        detail: 'claude did not answer within a minute: the message may or may not have been queued.',
      })
      return
    }
    yield* records.learn(session.id, session.turn, outcomeOf(finished.success.value.stdout, finished.success.value.stderr, finished.success.value.code))
  },
  (effect, _records, session) => Effect.scoped(effect).pipe(Effect.annotateSpans({ 'cloud.session': session.id, 'cloud.turn': session.turn })),
)
