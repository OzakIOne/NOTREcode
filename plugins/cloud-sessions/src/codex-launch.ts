import { agentExternalCli } from '@notrecode/agent-runtime-contracts/cli'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { Effect, FileSystem, Record, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { leaseAs } from './account-lease.ts'
import { followCodex } from './codex-follow.ts'
import { CloudSessionRefused } from './contracts.ts'
import type { CloudRecords } from './records.ts'

/** The official CLI, signed in as one account. */
interface CodexCli {
  readonly binary: string
  readonly args: ReadonlyArray<string>
  readonly environment: Record.ReadonlyRecord<string, string | undefined>
}

/** What `codex exec` needs to have; an older one is refused before anything is recorded or sent. */
const neededFlags = ['--cloud', '--env', '--json', '--skip-git-repo-check']

/** How much of what Codex says about its end is read: its last lines name the reason. */
const errorsKept = 16_000

/** The commands of one message: its text is never in them, because every user of the machine can list a process’s arguments. */
export const codexCommand = {
  start: (environment: string) => ['exec', '--cloud', '--env', environment, '--json', '--skip-git-repo-check', '-'],
  send: (remote: string) => ['exec', 'resume', remote, '--cloud', '--json', '--skip-git-repo-check', '-'],
}

/**
 * Codex signed in as exactly `account`, or a refusal: never another account and never the machine's own sign-in. An API
 * key in the environment would win over the sign-in, so none is passed on.
 */
export const codexAs = Effect.fn('cloud codex account')(function* (account: string, threadId: string) {
  const kernel = yield* Kernel
  const lease = yield* leaseAs('codex', 'CODEX_HOME', account, threadId)
  // No plugin that says which CLI to run is the same as one that has no opinion.
  const cli = yield* Effect.orElseSucceed(kernel.invoke(agentExternalCli, { agent: 'codex' }), () => null)
  const environment = { ...Record.map(lease.environment, value => value ?? undefined), OPENAI_API_KEY: undefined, CODEX_API_KEY: undefined }

  return { binary: cli?.binary ?? 'codex', args: cli?.args ?? [], environment } satisfies CodexCli
})

const make = (cli: CodexCli, args: ReadonlyArray<string>, options: ChildProcess.CommandOptions) =>
  ChildProcess.make(cli.binary, [...cli.args, ...args], { env: cli.environment, extendEnv: true, forceKillAfter: '2 seconds', ...options })

/** Reads the CLI's own help, which asks no provider anything. */
export const checkFlags = Effect.fn('cloud codex flags')(function* (cli: CodexCli) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const help = yield* spawner.string(make(cli, ['exec', '--help'], { stdin: 'ignore' })).pipe(
    Effect.timeout('20 seconds'),
    Effect.mapError(
      () => new CloudSessionRefused({ message: `\`${cli.binary} exec --help\` did not answer.`, hint: 'Install Codex, or run that command to see why.' }),
    ),
  )
  const missing = neededFlags.filter(flag => !help.includes(flag))
  if (missing.length > 0)
    return yield* new CloudSessionRefused({
      message: `The installed Codex has no ${missing.join(', ')} for \`codex exec\`, so it cannot run a cloud session from here.`,
      hint: '`notre harness plan` shows how to update it.',
    })
})

/**
 * Hands one recorded message to Codex and follows it to the end of the process. It runs in an empty folder: the
 * environment names the repository, and nothing of this machine's folders is offered. Closing the scope ends the process
 * without asking the provider to stop, so the turn then reads as not followed.
 */
export const runCodex = Effect.fn('cloud session follow')(
  function* (records: CloudRecords, session: { readonly id: string; readonly turn: number }, cli: CodexCli, args: ReadonlyArray<string>, message: string) {
    const fs = yield* FileSystem.FileSystem
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const started = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-cloud-' }).pipe(
      Effect.flatMap(cwd => spawner.spawn(make(cli, args, { cwd, stdin: Stream.make(new TextEncoder().encode(message)) }))),
      Effect.result,
    )
    if (started._tag === 'Failure') {
      yield* records.learn(session.id, session.turn, { event: 'notSent', detail: `\`${cli.binary}\` could not be started.` })
      return
    }
    const handle = started.success

    yield* followCodex(records, session, {
      lines: handle.stdout.pipe(Stream.decodeText, Stream.splitLines),
      errors: handle.stderr.pipe(
        Stream.decodeText,
        Stream.runFold(
          () => '',
          (kept, text) => `${kept}${text}`.slice(-errorsKept),
        ),
      ),
      exitCode: Effect.map(handle.exitCode, Number),
      interrupt: handle.kill({ killSignal: 'SIGINT' }),
    })
  },
  (effect, _records, session) => Effect.scoped(effect).pipe(Effect.annotateSpans({ 'cloud.session': session.id, 'cloud.turn': session.turn })),
)
