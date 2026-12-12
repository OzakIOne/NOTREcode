#!/usr/bin/env node
import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Host, layerNode } from '@maocode/host'
import { Console, Effect, FileSystem, Layer, Schema, Stdio } from 'effect'

/**
 * The evidence that two trusted workers read and write one shared result cache. Each enrolled worker saves one receipt:
 * the reviewed commit and toolchain it ran, its own home and signer, the coordinator it spoke to, the GET/PUT counts its
 * store saw, and the rows the cache CLI printed for the static gates and the unit project. A pair of receipts is the
 * proof only when nothing else explains the hits: two homes, two keys, one commit, one toolchain, every run green, and
 * each hit answered by the *other* worker's signed pass while the reader's own local store was empty. Anything weaker
 * is refused with the fix, because a rollout that looks live with one home or one key has proved nothing about the
 * shared lane — and the pinned cache CLI can report an unhandled error in `notes` while still exiting 0.
 */

const sha = Schema.String.check(Schema.isPattern(/^[0-9a-f]{40}$/u))
const cacheKey = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/u))

/** What a result key depends on besides the tree: the Node binary, the platform and the installed dependency tree. */
const Toolchain = Schema.Struct({
  node: Schema.String.check(Schema.isMinLength(1)),
  platform: Schema.String.check(Schema.isMinLength(1)),
  installed: Schema.String.check(Schema.isMinLength(1)),
})

const Signer = Schema.Struct({
  name: Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9._-]{0,63}$/u)),
  publicKey: Schema.String.check(Schema.isMinLength(32)),
})

/**
 * A gate or a task the cache CLI reported: `hit` names the signer whose entry the store served, and an absent `hit`
 * means the worker ran the process itself. `exit` is the process's own status, never the CLI's opinion of it.
 */
const GateRow = Schema.Struct({
  task: Schema.String.check(Schema.isMinLength(1)),
  key: cacheKey,
  ok: Schema.Boolean,
  hit: Schema.optional(Schema.String),
  exit: Schema.Int,
})

/** `node tooling/cache/main.ts vitest --project unit --trust signed`, as the CLI reports it. */
const UnitRow = Schema.Struct({
  files: Schema.Int,
  hits: Schema.Int,
  ran: Schema.Int,
  failed: Schema.Array(Schema.String),
  stored: Schema.Int,
  exit: Schema.Int,
  notes: Schema.Array(Schema.String),
})

export const WorkerReceipt = Schema.Struct({
  version: Schema.Literal(1),
  worker: Schema.Struct({
    /** A hash of the worker's home directory, never the path: the receipt is committed next to the feature. */
    home: Schema.String.check(Schema.isPattern(/^sha256:[0-9a-f]{16,64}$/u)),
    signer: Signer,
    /** Entries in this worker's own local store before the run: zero is what makes a hit a shared read. */
    localEntries: Schema.Int,
  }),
  base: Schema.Struct({ sha, toolchain: Toolchain }),
  /** The one coordinator every worker reads: an R2 Worker or `mao serve`, never a value holding a token. */
  remote: Schema.Struct({
    endpoint: Schema.String.check(Schema.isMinLength(1)),
    team: Schema.String.check(Schema.isMinLength(1)),
    credential: Schema.Literals(['read-write', 'read', 'none']),
  }),
  /** The requests this worker's store made: a hit needs a `200` GET, a refused read is never one. */
  wire: Schema.Struct({ gets: Schema.Int, hits: Schema.Int, misses: Schema.Int, refused: Schema.Int, puts: Schema.Int }),
  gates: Schema.Array(GateRow),
  unit: UnitRow,
})

type Receipt = typeof WorkerReceipt.Type

interface Expected {
  readonly sha?: string | undefined
  readonly toolchain?: typeof Toolchain.Type | undefined
}

interface Verdict {
  readonly ok: boolean
  readonly problems: ReadonlyArray<string>
}

const toolchainLine = (toolchain: typeof Toolchain.Type) => `${toolchain.node} on ${toolchain.platform} (${toolchain.installed})`

const signerLine = (signer: typeof Signer.Type) => `${signer.name}/${signer.publicKey.slice(0, 12)}`

const matchesEveryNote = (notes: ReadonlyArray<string>) => notes.filter(note => /unhandled/iu.test(note))

/**
 * The pair's problems, in the order a rollout would hit them: are these two workers at all, was it one reviewed commit
 * and one toolchain, is every run green, and does the wire prove that the reader's hits were the writer's passes?
 */
const problemsOf = (receipts: ReadonlyArray<Receipt>, expected: Expected): ReadonlyArray<string> => {
  const problems: Array<string> = []
  if (receipts.length < 2) {
    problems.push(
      `${String(receipts.length)} receipt(s) given: one per enrolled worker is needed, because a single home cannot show that a hit crossed machines. Save worker A's receipt and worker B's, then pass both: \`node tooling/cache/worker-receipts.ts a.json b.json --sha <full sha>\`.`,
    )
    return problems
  }

  const homes = receipts.map(receipt => receipt.worker.home)
  if (new Set(homes).size !== homes.length) {
    const shared = homes.find((home, index) => homes.indexOf(home) !== index) ?? homes[0]
    problems.push(
      `both receipts name the worker home ${shared}, so one store answered both of them: a hit then came from the writer's own directory, not from the coordinator. Give each worker its own NOTRECODE_CACHE_DIR (or its own HOME) and record the run again.`,
    )
  }

  const signers = receipts.map(receipt => `${receipt.worker.signer.name} ${receipt.worker.signer.publicKey}`)
  if (new Set(signers).size !== signers.length) {
    problems.push(
      'the receipts share one signer, so one key signed both workers: a reader that trusts its own key proves nothing about the other machine. Give each worker its own 0600 signer file (`node tooling/cache/main.ts keygen`) and enrol both public keys in tooling/cache/trusted-keys.json.',
    )
  }

  const commits = [...new Set(receipts.map(receipt => receipt.base.sha))]
  if (commits.length !== 1) {
    problems.push(
      `the receipts were recorded on different commits (${commits.join(', ')}): keys include the tree, so a pass from one commit can never answer for another. Check both workers out on one full commit (\`git -c advice.detachedHead=false checkout <sha>\`) and record them again, not a branch tip.`,
    )
  }
  const expectedSha = expected.sha
  if (expectedSha !== undefined && !receipts.some(receipt => receipt.base.sha === expectedSha)) {
    problems.push(
      `the receipts name ${commits.join(', ')}, not the reviewed commit ${expectedSha}: record them on the exact commit under review, because a tip that moved since review is a different tree.`,
    )
  }

  const toolchains = [...new Set(receipts.map(receipt => toolchainLine(receipt.base.toolchain)))]
  if (toolchains.length !== 1) {
    problems.push(
      `the workers ran different toolchains (${toolchains.join(' vs ')}): a key includes the Node binary, the platform and the installed dependency tree, so the reader would miss whatever the writer stored. Install with \`pnpm install --frozen-lockfile\` at the reviewed commit on both workers, then record them again.`,
    )
  }
  const expectedToolchain = expected.toolchain
  if (expectedToolchain !== undefined && !receipts.some(receipt => toolchainLine(receipt.base.toolchain) === toolchainLine(expectedToolchain))) {
    problems.push(
      `the receipts name ${toolchains.join(', ')}, not the recorded toolchain ${toolchainLine(expectedToolchain)}: a different toolchain keys different bytes. Record the receipts on the toolchain the rollout pins in .node-version and the lockfile.`,
    )
  }

  const coordinators = [...new Set(receipts.map(receipt => `${receipt.remote.endpoint} ${receipt.remote.team}`))]
  if (coordinators.length !== 1) {
    problems.push(
      `the workers spoke to different coordinators (${coordinators.join(' vs ')}): point one NOTRECODE_CACHE_URL and NOTRECODE_CACHE_TEAM at a single coordinator on both workers.`,
    )
  }

  for (const receipt of receipts) {
    const worker = `${receipt.worker.home} (${signerLine(receipt.worker.signer)})`
    const readers = receipts.filter(other => other !== receipt).map(other => other.worker.signer.name)
    if (receipt.unit.files === 0) {
      problems.push(
        `worker ${worker} reports an empty unit project: zero test files ran, so the run proves nothing about the unit lane. Pass \`--project unit\` and the project's include paths, and confirm with \`pnpm exec vitest list --project unit | wc -l\` that files exist.`,
      )
    }
    if (receipt.unit.files < receipt.unit.hits) {
      problems.push(
        `worker ${worker} reports ${String(receipt.unit.hits)} unit hits over ${String(receipt.unit.files)} files: more served files than the run collected is a count from another run.`,
      )
    }
    for (const row of receipt.gates) {
      if (row.exit !== 0 || !row.ok) {
        problems.push(
          `worker ${worker} reports gate ${row.task} at exit ${String(row.exit)}: a red gate is never a pass, so fix it before recording the receipt.`,
        )
      }
    }
    if (receipt.unit.exit !== 0) {
      problems.push(`worker ${worker} reports the unit run at exit ${String(receipt.unit.exit)}: record a green run, or fix the failing files.`)
    }
    if (receipt.unit.failed.length > 0) {
      problems.push(
        `worker ${worker} reports ${String(receipt.unit.failed.length)} failed unit file(s) (${receipt.unit.failed.slice(0, 3).join(', ')}): the rollout proves the lane on a green run, so fix or quarantine them by name first.`,
      )
    }
    const unhandled = matchesEveryNote(receipt.unit.notes)
    if (unhandled.length > 0) {
      problems.push(
        `worker ${worker} reports an unhandled error (${unhandled[0] ?? ''}) even at exit ${String(receipt.unit.exit)}: the pinned cache CLI stores nothing from a run with unhandled errors, so its hits mean nothing. Fix the error the note names and record the run again.`,
      )
    }
    if (receipt.wire.hits > receipt.wire.gets) {
      problems.push(
        `worker ${worker} reports ${String(receipt.wire.hits)} hits from ${String(receipt.wire.gets)} GETs: a hit needs a GET that answered, so the counts cannot be right.`,
      )
    }
    if (receipt.remote.credential === 'none') {
      problems.push(
        `worker ${worker} read under credential none: without a read credential every lookup falls back cold, so no hit in this receipt can exist. Set NOTRECODE_CACHE_URL and NOTRECODE_CACHE_TOKEN (or NOTRECODE_CACHE_READ_TOKEN) on the worker and record it again.`,
      )
    }
    if (receipt.remote.credential !== 'read-write' && receipt.wire.puts > 0) {
      problems.push(
        `worker ${worker} PUT ${String(receipt.wire.puts)} entr(ies) under the ${receipt.remote.credential}-only credential: a write needs the write credential, so this receipt mixes two runs. Record the writer with NOTRECODE_CACHE_TOKEN set to the write token.`,
      )
    }
    for (const row of receipt.gates) {
      if (row.hit === undefined) continue
      if (!readers.includes(row.hit)) {
        problems.push(
          `worker ${worker} says ${row.task} came from ${row.hit}, which is not another worker's signer: a pass this worker wrote itself (or one no receipt names) is a local read, not the shared lane. Enrol both keys and record the consumer with an empty local store.`,
        )
      }
      if (receipt.wire.gets < 1 || receipt.wire.hits < 1) {
        problems.push(
          `worker ${worker} claims ${row.task} as a hit while its store answered ${String(receipt.wire.gets)} GET(s) with ${String(receipt.wire.hits)} hit(s): a miss printed as a hit is a rerun. Record the receipt from the CLI's own report, not by hand.`,
        )
      }
      if (receipt.wire.refused > 0) {
        problems.push(
          `worker ${worker} had ${String(receipt.wire.refused)} read(s) refused and still reports a hit for ${row.task}: a wrong or absent read credential must fall back cold. Fix NOTRECODE_CACHE_TOKEN on the worker and record the run again.`,
        )
      }
    }
  }

  const consumed = receipts.filter(receipt => receipt.unit.hits > 0 || receipt.gates.some(row => row.hit !== undefined))
  if (consumed.length === 0) {
    problems.push(
      'no receipt shows one worker reading what another earned: both workers only wrote. Record the second worker again after the first has stored its passes (same commit, same toolchain, empty local store).',
    )
  } else if (!consumed.some(receipt => receipt.worker.localEntries === 0)) {
    problems.push(
      'every receipt that hit something already held entries in its own local store, so the hit may have been its own write: start the consumer on an empty local store (`rm -rf "$HOME/.cache/maocode/task-cache"`) and record that run.',
    )
  }

  return problems
}

/** The verdict on a receipt pair: `ok` only when nothing above fired. */
export const checkReceipts = (input: { readonly receipts: ReadonlyArray<Receipt>; readonly expected?: Expected | undefined }): Verdict => {
  const problems = problemsOf(input.receipts, input.expected ?? {})
  return { ok: problems.length === 0, problems }
}

const usage = `node tooling/cache/worker-receipts.ts <receipt.json>... [--sha <full commit sha>]

Checks the receipts two enrolled workers saved for the shared result cache. Exit 0 means one reviewed commit, one
toolchain and one coordinator, every gate and unit run green, and every hit answered by another worker's signed pass
while the reader's local store was empty. Anything weaker exits 1 with each problem and the step that fixes it.
Receipts live next to the rollout plan (plans/work/cache-worker-rollout.md); they hold no token, no seed and no path.`

class ReceiptInvalid extends Schema.TaggedError<ReceiptInvalid>()('ReceiptInvalid', { message: Schema.String, hint: Schema.String }) {}

const readReceipt = (file: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const text = yield* fs.readFileString(file).pipe(
      Effect.mapError(
        () =>
          new ReceiptInvalid({
            message: `cannot read the receipt ${file}`,
            hint: 'Save the receipt JSON a worker printed to a file on this machine, then pass that path; the file is JSON, one object per worker.',
          }),
      ),
    )
    return yield* Schema.decodeUnknownEffect(Schema.fromJsonString(WorkerReceipt))(text).pipe(
      Effect.mapError(
        error =>
          new ReceiptInvalid({
            message: `the receipt ${file} is not a worker receipt: ${error.message}`,
            hint: 'Record the receipt from the fields the plan names (worker home hash, signer, base, remote, wire, gates, unit); a hand-edited receipt is refused here rather than trusted later.',
          }),
      ),
    )
  })

const flag = (args: ReadonlyArray<string>, name: string) => {
  const at = args.indexOf(name)
  return at === -1 ? undefined : args[at + 1]
}

const program = Effect.gen(function* () {
  const host = yield* Host
  const args = (yield* (yield* Stdio.Stdio).args).filter(arg => arg !== '--')
  const files = args.filter((arg, index) => !arg.startsWith('--') && args[index - 1] !== '--sha')
  if (files.length === 0) return yield* new ReceiptInvalid({ message: 'no receipt given', hint: usage })
  const receipts = yield* Effect.forEach(files, file => readReceipt(file))
  const verdict = checkReceipts({ receipts, expected: { sha: flag(args, '--sha') } })
  for (const problem of verdict.problems) yield* Console.error(problem)
  yield* Console.log(JSON.stringify({ ok: verdict.ok, receipts: receipts.length, problems: verdict.problems.length }))
  if (!verdict.ok) yield* host.setExitCode(1)
})

if (import.meta.main) {
  program.pipe(
    Effect.catchTag('ReceiptInvalid', failure =>
      Effect.gen(function* () {
        yield* Console.error(`${failure.message}\n${failure.hint}`)
        yield* (yield* Host).setExitCode(8)
      }),
    ),
    Effect.provide(Layer.mergeAll(NodeServices.layer, layerNode)),
    NodeRuntime.runMain,
  )
}
