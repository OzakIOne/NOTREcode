import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Config, Console, Effect, Stdio, Stream } from 'effect'
import { ChildProcess } from 'effect/process'

/**
 * `node bench/test-remote/probe.ts [name=ssh-target ...]`: what stops each worker of a `pnpm run test:remote` run,
 * checked in the order the run checks it and printed as a table with one recovery step per failure.
 *
 * The workers come from the arguments, else from `NOTRECODE_TEST_REMOTE_WORKERS` (`name=ssh-target` pairs, the shape the
 * run itself takes). Nothing is installed and no test runs: four SSH round trips per worker, seconds not minutes.
 */

/** The bootstrap's own PATH (`tooling/test-remote/main.ts`) and the tools `worker.sh` calls without a fallback. */
const workerPath = 'export PATH="$HOME/.nix-profile/bin:$HOME/.local/bin:$PATH"'
const requiredTools = ['node', 'pnpm', 'bash', 'tar', 'flock', 'sha256sum', 'mktemp', 'sort'] as const

/** A node_modules cache miss unpacks the whole workspace tree into the worker's `/tmp`; below this it dies mid-install. */
const minimumTmpMiB = 4_096

interface Worker {
  readonly workerId: string
  readonly sshTarget: string
}

type Check = { readonly _tag: 'Ok'; readonly detail: string } | { readonly _tag: 'Failed'; readonly detail: string; readonly hint: string }

const ok = (detail: string): Check => ({ _tag: 'Ok', detail })
const failed = (detail: string, hint: string): Check => ({ _tag: 'Failed', detail, hint })

const workers = (input: { readonly argv: ReadonlyArray<string>; readonly env: string }): ReadonlyArray<Worker> => {
  const entries = input.argv.length > 0 ? input.argv : input.env.split(',')
  return entries.flatMap(entry => {
    const pair = entry.trim()
    const separator = pair.indexOf('=')
    return separator === -1 ? [] : [{ workerId: pair.slice(0, separator), sshTarget: pair.slice(separator + 1) }]
  })
}

const sshArgs = (target: string, script: string) => [
  '-T',
  '-o',
  'BatchMode=yes',
  '-o',
  'ConnectTimeout=10',
  '-o',
  'ControlPath=none',
  '-o',
  'ForwardAgent=no',
  '--',
  target,
  script,
]

/** One non-interactive SSH command, both channels, and its exit code: the same channel the run's bootstrap uses. */
const ssh = (target: string, script: string) =>
  Effect.gen(function* () {
    const child = yield* ChildProcess.make('ssh', sshArgs(target, script), { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe', forceKillAfter: '2 seconds' })
    const [stdout, stderr, exitCode] = yield* Effect.all(
      [Stream.mkString(Stream.decodeText(child.stdout)), Stream.mkString(Stream.decodeText(child.stderr)), child.exitCode],
      { concurrency: 'unbounded' },
    )
    return { stdout: stdout.trim(), stderr: stderr.trim(), exitCode }
  })

/** The last line that says something: OpenSSH writes its warnings to stderr, the answer usually to stdout. */
const answer = (run: { readonly stdout: string; readonly stderr: string }) =>
  run.stdout.split('\n').filter(Boolean).at(-1) ?? run.stderr.split('\n').filter(Boolean).at(-1) ?? ''

/**
 * Step 1: the run hands the worker one multi-line POSIX script. Any of sh, bash or zsh runs it; PowerShell and cmd do
 * not, and they are what a Windows host answers with before its WSL is reached.
 */
const loginShell = (worker: Worker) =>
  ssh(worker.sshTarget, 'printf "shell=%s arithmetic=%s" "${SHELL:-unknown}" "$((1+1))"').pipe(
    Effect.map(run => {
      if (run.exitCode !== 0)
        return failed(
          `ssh exits ${run.exitCode}: ${answer(run)}`,
          `Check that \`ssh -T ${worker.sshTarget} true\` works without a password, then that the account's shell is sh, bash or zsh.`,
        )
      return run.stdout.includes('arithmetic=2')
        ? ok(run.stdout.replace('shell=', 'shell ').replace(' arithmetic=', ', arithmetic '))
        : failed(
            `it answers "${run.stdout || answer(run)}", which is not a POSIX shell`,
            `Point the account's shell, or the SSH server's default shell, at sh, bash or zsh on ${worker.sshTarget}.`,
          )
    }),
  )

/** Step 2: `worker.sh` needs GNU tar, flock, sort and mktemp on the PATH the bootstrap exports, not the BSD ones. */
const tools = (worker: Worker) =>
  ssh(worker.sshTarget, `${workerPath}\ncommand -v ${requiredTools.join(' ')}\nprintf "tar=%s\\n" "$(tar --version 2>/dev/null | head -1)"`).pipe(
    Effect.map(run => {
      if (run.exitCode !== 0) {
        const missing = requiredTools.filter(tool => !new RegExp(`(^|/)${tool}$`, 'mu').test(run.stdout))
        return failed(
          `missing on PATH: ${missing.length > 0 ? missing.join(', ') : 'a required tool'}`,
          `Install them on the PATH of ${worker.sshTarget} (a macOS worker needs GNU tar, flock and coreutils in ~/.nix-profile or ~/.local/bin).`,
        )
      }
      const version = run.stdout.split('\n').find(line => line.startsWith('tar=')) ?? 'tar=?'
      return version.includes('GNU tar')
        ? ok(version.slice(4))
        : failed(
            `${version.slice(4)}: the BSD tar cannot read the dependency cache`,
            'Put GNU tar first on the PATH: `worker.sh` extracts the cache with `--null -T -`.',
          )
    }),
  )

/** Step 3: the reverse forward binds the coordinator's port on the worker, which is impossible on the same host. */
const notLocal = (worker: Worker) =>
  Effect.gen(function* () {
    const local = yield* ChildProcess.make('hostname', [], { stdout: 'pipe', stderr: 'ignore' })
    const localName = (yield* Stream.mkString(Stream.decodeText(local.stdout))).trim()
    const remote = yield* ssh(worker.sshTarget, 'hostname')
    if (remote.exitCode !== 0) return failed(`cannot read its hostname (${remote.exitCode})`, 'Fix step 1 first: the same SSH connection answers both.')
    const remoteName = answer(remote)
    if (remoteName !== '' && (remoteName === localName || remoteName.split('.')[0] === localName.split('.')[0]))
      return failed(
        `it is this machine (${remoteName})`,
        'Use a second machine: the run forwards the coordinator port to the worker, so the worker cannot be the host the coordinator listens on.',
      )
    return ok(remoteName)
  })

/** Step 4: the bootstrap hardcodes `/tmp` on the worker, so a full or small `/tmp` fails the first shard mid-install. */
const tmpSpace = (worker: Worker) =>
  ssh(worker.sshTarget, 'df -Pk /tmp | tail -1').pipe(
    Effect.map(run => {
      const columns = run.stdout.split('\n').at(-1)?.trim().split(/\s+/u) ?? []
      const available = Number(columns.at(-3))
      if (run.exitCode !== 0 || !Number.isFinite(available)) return failed('cannot read `df /tmp`', 'Check that `df -Pk /tmp` works on the worker.')
      const mib = Math.round(available / 1024)
      return available >= minimumTmpMiB
        ? ok(`${mib} MiB free`)
        : failed(
            `${mib} MiB free of ${minimumTmpMiB} MiB needed`,
            `Free ${worker.sshTarget}'s /tmp (a node_modules cache miss unpacks 2–3 GiB there) or run the coordinator elsewhere with TMPDIR on a roomier volume.`,
          )
    }),
  )

const steps: ReadonlyArray<{ readonly name: string; readonly run: (worker: Worker) => Effect.Effect<Check> }> = [
  { name: 'posix shell', run: loginShell },
  { name: 'GNU tools', run: tools },
  { name: 'not this host', run: notLocal },
  { name: '/tmp space', run: tmpSpace },
]

const cell = (check: Check) => (check._tag === 'Ok' ? `ok: ${check.detail}` : `FAILED: ${check.detail}`)

const program = Effect.gen(function* () {
  const argv = yield* (yield* Stdio.Stdio).args
  const env = yield* Config.String('NOTRECODE_TEST_REMOTE_WORKERS').pipe(Config.withDefault(''))
  const listed = workers({ argv, env })
  if (listed.length === 0) {
    yield* Console.log('Usage: node bench/test-remote/probe.ts <name=ssh-target> ... (or set NOTRECODE_TEST_REMOTE_WORKERS)')
    return 2
  }
  let failedSteps = 0
  for (const worker of listed) {
    yield* Console.log(`\n${worker.workerId} (${worker.sshTarget})`)
    for (const step of steps) {
      const check = yield* step.run(worker)
      if (check._tag === 'Failed') failedSteps += 1
      yield* Console.log(`  ${step.name.padEnd(16)} ${cell(check)}`)
      if (check._tag === 'Failed') yield* Console.log(`  ${''.padEnd(16)} next: ${check.hint}`)
    }
  }
  yield* Console.log(
    `\n${failedSteps === 0 ? 'every worker is ready for `pnpm run test:remote`' : `${failedSteps} failing step${failedSteps === 1 ? '' : 's'} before a run can start`}`,
  )
  return failedSteps === 0 ? 0 : 1
})

NodeRuntime.runMain(
  program.pipe(
    Effect.scoped,
    Effect.tap(code =>
      Effect.sync(() => {
        process.exitCode = code
      }),
    ),
    Effect.provide(NodeServices.layer),
  ),
  { disableErrorReporting: true },
)
