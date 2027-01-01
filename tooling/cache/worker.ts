#!/usr/bin/env node
import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Host, layerNode } from '@notrecode/host'
import { Clock, Console, Effect, Layer, Option, Path, Schema, Stdio, Stream } from 'effect'
import { Digest, SecureRandom, Signature } from 'effect/crypto'
import { FetchHttpClient } from 'effect/http'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import type { CacheContext } from './cache.ts'
import { type Gate, Gates } from '../gates/gates.ts'
import { openCache } from '../gates/cache.ts'

/**
 * One trusted worker's lane: a provisioned Linux account runs `node tooling/cache/worker.ts <sha> <typecheck|fmt|unit>`
 * on a reviewed checkout, and what it earns is the pass a land reads back — the same key, the same store, the same
 * `trusted-keys.json` — so a gate that passed on the worker is not run again on the machine that lands, or the reverse.
 *
 * Three things happen in this order, and nothing before the third touches the cache or starts a task. The launcher's own
 * location must be the root of the Git checkout it holds, that checkout must be at exactly the reviewed full SHA, and its
 * tree must be clean, tracked and untracked alike: a lane that keyed a tree nobody reviewed would fill the store with
 * passes no land can use, and one that keyed a dirty tree would hand a green to bytes nobody saw.
 *
 * The menu is fixed. `typecheck` and `fmt` are the land's own gates (`typecheck:all`, `fmt:check`), run through
 * `Gates.runGate` against `openCache`, so the key a worker writes is the key a land computes. `unit` is the cache CLI's
 * own `vitest --project unit --trust signed`: the same per-file manifests, the same `unit`-only restriction, and the same
 * verdict (`vitestOk`: no failed file and no unhandled error). A cache miss, a red task or a cache this machine cannot use
 * all fall through to running the task cold — nothing here turns a red into a pass, and there is no argv a caller can add.
 *
 * Vitest loads the project's code in this process, so this lane is for trusted, reviewed checkouts only: it is not a
 * sandbox. Credentials stay where a service manager put them (the 0600 key file named by `NOTRECODE_CACHE_SIGNER_FILE`, the
 * scoped `NOTRECODE_CACHE_TOKEN`), never in argv, in a task payload or in a log; `fleet.run`, `fleet.exec`, an agent, a PR
 * and a VCS-free snapshot must not be handed them either.
 */

const workerTasks = ['typecheck', 'fmt', 'unit'] as const

type WorkerTask = (typeof workerTasks)[number]

const usage = `node tooling/cache/worker.ts <reviewed-full-git-sha> <task>

  typecheck   the land's typecheck:all, earned or read back from the shared store
  fmt         the land's fmt:check, earned or read back from the same store
  unit        the unit project through the cache CLI: only the files without a signed pass run

Refuses, before it opens the cache or starts a task, unless this file's own checkout is the root of its Git work
tree, is at exactly that full SHA, and holds a clean tree (tracked and untracked).

Environment: the same NOTRECODE_CACHE_* a land reads (see tooling/cache/README.md). Nothing is passed on the command line.`

/** A worker that refused to start: a usage error, a checkout nobody reviewed, a tree that is not the pin. */
class WorkerRefused extends Schema.TaggedError<WorkerRefused>()('WorkerRefused', {
  message: Schema.String,
  hint: Schema.String,
}) {}

/** What one lane earned, as the one JSON line a launcher and its coordinator read. */
interface WorkerReceipt {
  readonly task: WorkerTask
  readonly sha: string
  readonly ok: boolean
  /** `earned`, `cached <key> from <machine>`, or the unit lane's `hits:<n>,ran:<n>`: what the verdict rests on. */
  readonly detail: string
  readonly millis: number
}

/** The cache CLI's own report line, which says how much of a unit run the store carried. */
const VitestReport = Schema.Struct({ task: Schema.Literal('vitest'), hits: Schema.Number, ran: Schema.Number })

const decodeVitestReport = Schema.decodeUnknownOption(Schema.fromJsonString(VitestReport))

/** The last report line a unit child printed, so the receipt can say `hits:1,ran:0` rather than only an exit code. */
const vitestReportOf = (stdout: string) => {
  const lines = stdout
    .split('\n')
    .map(line => line.trim())
    .filter(line => line.startsWith('{'))
  for (const line of [...lines].reverse()) {
    const decoded = decodeVitestReport(line)
    if (Option.isSome(decoded)) return decoded
  }
  return Option.none<typeof VitestReport.Type>()
}

const gitOf = (cwd: string, args: ReadonlyArray<string>) => Gates.runCommand({ command: 'git', args, cwd, timeout: '30 seconds' })

const amount = (text: string, limit = 12) =>
  text
    .split('\n')
    .map(line => line.trim())
    .filter(line => line.trim().length > 0)
    .slice(-limit)
    .join('\n')

/**
 * The reviewed checkout, or the refusal that stops the lane. Every check reads the checkout as a land would key it: the
 * same Git, the same tree, the same dirty and untracked files, because those are exactly what a task key hashes.
 */
const checkout = Effect.fn('cache checkout')(function* (input: { readonly root: string; readonly sha: string }) {
  const path = yield* Path.Path
  if (!path.isAbsolute(input.root)) {
    return yield* new WorkerRefused({
      message: `the checkout root ${input.root} is not absolute`,
      hint: 'Run this file from the checkout it was provisioned in; it derives its root from its own location.',
    })
  }
  if (!/^[0-9a-f]{40}$/u.test(input.sha)) {
    return yield* new WorkerRefused({
      message: `${input.sha} is not a full 40-character Git SHA`,
      hint: 'Pass the SHA a reviewer named: the full `git rev-parse HEAD` of the pin, never a branch or a short id.',
    })
  }
  const top = yield* gitOf(input.root, ['rev-parse', '--show-toplevel'])
  if (top.code !== 0) {
    return yield* new WorkerRefused({
      message: `${input.root} is not inside a Git work tree`,
      hint: `Provision the worker with a full checkout, not an export: ${amount(top.stderr)}`,
    })
  }
  const resolved = path.resolve(top.stdout.trim())
  if (resolved !== path.resolve(input.root)) {
    return yield* new WorkerRefused({
      message: `the checkout root ${input.root} is not the root of its Git work tree (${resolved})`,
      hint: 'Point the service at the checkout itself, so the tree this lane keys is the tree a land keys.',
    })
  }
  const head = yield* gitOf(input.root, ['rev-parse', 'HEAD'])
  const at = head.stdout.trim()
  if (head.code !== 0 || at !== input.sha) {
    return yield* new WorkerRefused({
      message: `the checkout is at ${at === '' ? 'no commit' : at}, not at the reviewed ${input.sha}`,
      hint: 'Fetch the reviewed pin and `git checkout` it in this work tree; never run a lane on a moving branch.',
    })
  }
  const status = yield* gitOf(input.root, ['status', '--porcelain', '--untracked-files=all'])
  const dirty = amount(status.stdout, 8)
  if (status.code !== 0 || dirty !== '') {
    return yield* new WorkerRefused({
      message: `the checkout has uncommitted changes:\n${dirty === '' ? amount(status.stderr) : dirty}`,
      hint: 'A lane proves the reviewed bytes only: commit or remove them, or `git clean -fd` an untracked build output.',
    })
  }
})

/** The land's own gate of that name, so a worker writes the key a land reads. */
const gateOf = (input: { readonly task: WorkerTask; readonly sha: string; readonly gates: ReadonlyArray<Gate> | undefined }) => {
  const gates = input.gates ?? Gates.gateList({ regen: true, budgetRange: { base: input.sha, tip: input.sha } })
  return gates.find(gate => gate.name === input.task)
}

/**
 * The unit lane, through the cache CLI itself: it globs the `unit` project, looks every file up in the shared store under
 * `--trust signed`, runs only the files without a passed manifest for their current imports, and exits nonzero on a failed
 * file or an unhandled error. The caller has installed from the frozen lockfile, as `installFrozen` does for the CLI. The
 * child's own report line reaches this process's output, and its exit status is the receipt's.
 */
const unit = (input: { readonly root: string; readonly environment: Readonly<Record<string, string | undefined>> }) =>
  Effect.scoped(
    Effect.gen(function* () {
      const path = yield* Path.Path
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const handle = yield* spawner.spawn(
        ChildProcess.make('node', [path.join(input.root, 'tooling/cache/main.ts'), 'vitest', '--project', 'unit', '--trust', 'signed', '--frozen-install'], {
          cwd: input.root,
          env: input.environment,
          extendEnv: true,
          stdin: 'ignore',
        }),
      )
      const finished = yield* Effect.all(
        [handle.exitCode, Stream.mkString(Stream.decodeText(handle.stdout)), Stream.mkString(Stream.decodeText(handle.stderr))],
        { concurrency: 'unbounded' },
      ).pipe(Effect.timeoutOption('1800 seconds'))

      return Option.match(finished, {
        onNone: () => ({ code: -1, stdout: '', stderr: 'the unit run did not finish within 30 minutes' }),
        onSome: ([code, stdout, stderr]) => ({ code: Number(code), stdout, stderr }),
      })
    }),
  )

/**
 * One lane on one checkout: the receipt, or the refusal. `root` is the checkout the worker holds, `sha` the pin its
 * launcher named. The three optional fields exist for a test that must not run the repository's static gates in full and
 * cannot rewrite this machine's trust list; a launcher sets none of them.
 */
export const workerRun = Effect.fn('worker run')(function* (input: {
  readonly root: string
  readonly sha: string
  readonly task: WorkerTask
  /** The land's gate list. Absent: `Gates.gateList`, the exact definitions a land runs. */
  readonly gates?: ReadonlyArray<Gate> | undefined
  /** The cache this lane reads and writes. Absent: `openCache`, the `NOTRECODE_CACHE_*` this machine configures. */
  readonly cache?: CacheContext | undefined
  /** What a gate process and the unit child see. Absent: this worker's own environment. */
  readonly environment?: Readonly<Record<string, string | undefined>> | undefined
}) {
  const started = yield* Clock.currentTimeMillis
  yield* checkout({ root: input.root, sha: input.sha })
  const environment = input.environment ?? (yield* (yield* Host).env)
  if (input.task === 'unit') {
    const ran = yield* unit({ root: input.root, environment })
    yield* Console.log(ran.stdout)
    if (ran.stderr.trim() !== '') yield* Console.error(ran.stderr)
    const report = vitestReportOf(ran.stdout)
    return {
      task: input.task,
      sha: input.sha,
      ok: ran.code === 0,
      detail: Option.match(report, {
        onNone: () => `exit ${ran.code}`,
        onSome: outcome => `hits:${outcome.hits},ran:${outcome.ran}`,
      }),
      millis: (yield* Clock.currentTimeMillis) - started,
    } satisfies WorkerReceipt
  }
  const gate = gateOf({ task: input.task, sha: input.sha, gates: input.gates })
  if (gate === undefined) {
    return yield* new WorkerRefused({
      message: `no gate named ${input.task} in the land's gate list`,
      hint: `Use one of: ${workerTasks.join(', ')}.`,
    })
  }
  // A cache this machine cannot use (no readable `trusted-keys.json`) is not a failure: the lane runs cold and stores
  // nothing, which is what `openCache` answers `None` for.
  const cache = input.cache ?? Option.getOrUndefined(yield* openCache({ cwd: input.root }))
  const outcome = yield* Gates.runGate({ gate, cwd: input.root, env: environment, cache })

  return {
    task: input.task,
    sha: input.sha,
    ok: outcome.ok,
    detail: outcome.detail === '' ? 'earned' : outcome.detail,
    millis: (yield* Clock.currentTimeMillis) - started,
  } satisfies WorkerReceipt
})

/** The run's own frozen install: its passes serve other machines, so it does not take the folder it finds on trust. */
const installFrozen = Effect.fn('worker install')(function* (root: string) {
  const args = ['install', '--frozen-lockfile', '--prefer-offline']
  const result = yield* Gates.runCommand({ command: 'pnpm', args, cwd: root, timeout: '900 seconds' })
  if (result.code !== 0) {
    return yield* new WorkerRefused({
      message: `pnpm ${args.join(' ')} failed:\n${amount(result.stderr === '' ? result.stdout : result.stderr)}`,
      hint: 'Run it in this checkout by hand and fix what it names.',
    })
  }
})

const program = Effect.gen(function* () {
  const host = yield* Host
  const path = yield* Path.Path
  const args = (yield* (yield* Stdio.Stdio).args).filter(arg => arg !== '--')
  const [sha, name, ...rest] = args
  if (sha === undefined || name === undefined || rest.length > 0) {
    return yield* new WorkerRefused({
      message: sha === undefined ? 'missing the reviewed SHA' : name === undefined ? 'missing the task' : `unexpected argument ${rest[0]}`,
      hint: usage,
    })
  }
  const task = workerTasks.find(candidate => candidate === name)
  if (task === undefined) {
    return yield* new WorkerRefused({ message: `unknown task ${name}`, hint: `Use one of: ${workerTasks.join(', ')}.\n\n${usage}` })
  }
  const root = path.resolve(import.meta.dirname, '../..')
  // Asked before the install too: a checkout nobody reviewed gets a refusal, not a changed `node_modules`.
  yield* checkout({ root, sha })
  if (task === 'unit') yield* installFrozen(root)
  const receipt = yield* workerRun({ root, sha, task })
  yield* Console.log(JSON.stringify(receipt))
  if (!receipt.ok) yield* host.setExitCode(1)
})

const crypto = Layer.mergeAll(Digest.layerWebCrypto, Signature.layerWebCrypto.pipe(Layer.provide(SecureRandom.layerWebCrypto)))

program.pipe(
  Effect.catchTag('WorkerRefused', error =>
    Effect.gen(function* () {
      yield* Console.error(`${error.message}\n${error.hint}`)
      yield* (yield* Host).setExitCode(8)
    }),
  ),
  Effect.provide(Layer.mergeAll(NodeServices.layer, layerNode, FetchHttpClient.layer, crypto)),
  NodeRuntime.runMain,
)
