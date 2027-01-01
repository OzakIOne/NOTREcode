import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Clock, Console, Duration, Effect, FileSystem, Path, Runtime, Schema, Stdio } from 'effect'
import { Gates } from '../gates/gates.ts'
import { BurstPlanner, SliceManifest } from './manifest.ts'
import { Precheck, type PrecheckCheckResult } from './receipt.ts'
import { BurstTally, TallyWriter } from './tally.ts'

/**
 * The burst kit's one command: `plan` validates a slice manifest and prints the waves the workflow template dispatches;
 * `precheck` is the command an executor runs before its single commit and writes a receipt from; `tally` renders the
 * burst's result from the integrator's rows and the landing queue's ledger.
 *
 * ```
 * node --run burst:plan -- --manifest .agents/skills/plan-and-delegate/burst/manifest.example.json
 * node --run burst:precheck -- --slice docs-sweep
 * node --run burst:tally -- --tally tally.json --ledger ledger.tsv --out tally.md
 * ```
 */

class UsageError extends Schema.TaggedError<UsageError>()('UsageError', { message: Schema.String, hint: Schema.String }) {
  override readonly [Runtime.errorExitCode] = 2
  override readonly [Runtime.errorReported] = false
}

/** A manifest or a receipt the command refuses: the message and the edit or command that fixes it. */
class BurstFailed extends Schema.TaggedError<BurstFailed>()('BurstFailed', { message: Schema.String, hint: Schema.String }) {
  override readonly [Runtime.errorExitCode] = 1
  override readonly [Runtime.errorReported] = false
}

/** A refusal said out loud: `errorReported` is off, so the message and the way forward are this program's to print. */
const refuse = Effect.fn('burst refuse')(function* (failure: BurstFailed) {
  yield* Console.error(`burst: ${failure.message}`)
  yield* Console.error(failure.hint)
  return yield* failure
})

/** The same for a misuse of the command itself, with the help one line away. */
const misuse = Effect.fn('burst usage')(function* (failure: UsageError) {
  yield* Console.error(`burst: ${failure.message}`)
  yield* Console.error(failure.hint)
  return yield* failure
})

const usage = [
  'node tooling/burst/main.ts plan --manifest <file> [--live-child-cap <n>] [--json]',
  'node tooling/burst/main.ts precheck [--slice <id>] [--base <rev>] [--out <file>]',
  'node tooling/burst/main.ts tally --tally <file> [--ledger <file>] [--out <file>]',
  '',
  'plan      validate a slice manifest (exact, disjoint touchsets) and print the waves it runs in',
  'precheck  format + lint:changed + the selected own tests, then write a receipt under .notrecode/burst/receipts',
  'tally     render the burst tally: AS-IS / FIX / DROP, landed only when the landing ledger says pushed',
  '',
  'Every command runs inside its own jj workspace and reads it, never another workspace.',
].join('\n')

/** The repository the tool lives in: a workspace is a checkout, so its own root is the tree it plans and proves. */
const rootOf = Effect.gen(function* () {
  const path = yield* Path.Path

  return path.resolve(import.meta.dirname, '..', '..')
})

/** A run flag's value (`--flag <value>` or `--flag=<value>`), with the flag's own refusal when it is missing. */
const flagOf = (input: { readonly args: ReadonlyArray<string>; readonly name: string }): string | undefined => {
  const inline = input.args.find(arg => arg.startsWith(`${input.name}=`))
  if (inline !== undefined) return inline.slice(input.name.length + 1)
  const index = input.args.indexOf(input.name)
  return index === -1 ? undefined : input.args[index + 1]
}

const hasFlag = (args: ReadonlyArray<string>, name: string) => args.includes(name)

/** One jj read: the command's stdout, trimmed; a non-zero exit is a refusal that names jj's own words. */
const jj = Effect.fn('burst jj read')(function* (input: { readonly root: string; readonly args: ReadonlyArray<string> }) {
  const result = yield* Gates.runCommand({ command: 'jj', args: ['--no-pager', '--color=never', ...input.args], cwd: input.root, timeout: '60 seconds' })
  if (result.code !== 0) {
    return yield* refuse(
      new BurstFailed({
        message: `\`jj ${input.args.join(' ')}\` failed: ${result.stderr.trim() === '' ? `exit ${String(result.code)}` : result.stderr.trim()}`,
        hint: 'Run the command inside a jj workspace (`jj status`), from the repository the bursts belong to.',
      }),
    )
  }

  return result.stdout.trim()
})

/** The working copy's commit id, and the `main@origin` tip when the repository has one. */
const trunkOf = Effect.fn('burst trunk read')(function* (root: string) {
  const sha = yield* jj({ root, args: ['log', '-r', '@', '--no-graph', '-T', 'commit_id'] })
  const trunk = yield* Gates.runCommand({
    command: 'jj',
    args: ['--no-pager', '--color=never', 'log', '-r', 'main@origin', '--no-graph', '-T', 'commit_id'],
    cwd: root,
    timeout: '60 seconds',
  })

  return { sha, trunk: trunk.code === 0 ? trunk.stdout.trim() : null }
})

/** The changed paths of `@`, as `jj diff --name-only` prints them (a deleted file stays listed). */
const changedOf = (root: string) =>
  jj({ root, args: ['diff', '-r', '@', '--name-only'] }).pipe(
    Effect.map(output =>
      output
        .split('\n')
        .map(line => line.trim())
        .filter(line => line !== ''),
    ),
  )

const decodeOrDie = <A>(input: { readonly decode: (text: string) => A; readonly text: string; readonly what: string; readonly file: string }) =>
  Effect.try({
    try: () => input.decode(input.text),
    catch: error =>
      new UsageError({
        message: `${input.file} is not a ${input.what}: ${error instanceof Error ? error.message : String(error)}`,
        hint:
          input.what === 'slice manifest'
            ? 'Compare it with `.agents/skills/plan-and-delegate/burst/manifest.example.json`: version 1, an id, a title, a base and its slices.'
            : 'Compare it with the tally shape `tooling/burst/README.md` shows: version 1, a date, an integrator and its rows.',
      }),
  })

const plan = Effect.fn('burst plan')(function* (args: ReadonlyArray<string>) {
  const root = yield* rootOf
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const file = flagOf({ args, name: '--manifest' })
  if (file === undefined) {
    return yield* misuse(
      new UsageError({
        message: 'plan needs a manifest',
        hint: 'Pass `--manifest <file>`: the JSON a lead writes, like `.agents/skills/plan-and-delegate/burst/manifest.example.json`.',
      }),
    )
  }
  const absolute = path.isAbsolute(file) ? file : path.resolve(root, file)
  if (!(yield* fs.exists(absolute))) {
    return yield* misuse(
      new UsageError({
        message: `no manifest at ${absolute}`,
        hint: 'Write the manifest first: the burst template consumes the plan this command prints, never the manifest alone.',
      }),
    )
  }
  const manifest = yield* decodeOrDie({
    decode: Schema.decodeUnknownSync(Schema.fromJsonString(SliceManifest)),
    text: yield* fs.readFileString(absolute),
    what: 'slice manifest',
    file: absolute,
  })
  const capFlag = flagOf({ args, name: '--live-child-cap' })
  const liveChildCap = capFlag === undefined ? undefined : Number(capFlag)
  const planned = BurstPlanner.planOf({ manifest, liveChildCap })
  const refusal = planned.refusal
  if (refusal !== null) {
    if (hasFlag(args, '--json')) yield* Console.log(JSON.stringify({ refusal }, null, 2))
    return yield* refuse(new BurstFailed(refusal))
  }
  const { sha, trunk } = yield* trunkOf(root)
  const hold = BurstPlanner.baseRefusalOf({ expectedBase: manifest.expectedBase, actualBase: trunk ?? sha })
  if (hold !== null) {
    if (hasFlag(args, '--json')) yield* Console.log(JSON.stringify({ refusal: hold }, null, 2))
    return yield* refuse(new BurstFailed(hold))
  }
  if (hasFlag(args, '--json')) {
    yield* Console.log(
      JSON.stringify(
        {
          version: 1,
          id: manifest.id,
          title: manifest.title,
          base: manifest.expectedBase,
          liveChildCap: liveChildCap ?? 12,
          waves: planned.waves.map(wave => wave.map(slice => slice.id)),
          slices: manifest.slices,
        },
        null,
        2,
      ),
    )
    return
  }
  yield* Console.log(
    `burst ${manifest.id}: ${String(manifest.slices.length)} slice(s) in ${String(planned.waves.length)} wave(s) on ${manifest.expectedBase ?? trunk ?? sha}`,
  )
  for (const [index, wave] of planned.waves.entries()) {
    yield* Console.log(`  wave ${String(index + 1)}: ${wave.map(slice => slice.id).join(', ')}`)
    for (const slice of wave) yield* Console.log(`    ${slice.id}: ${slice.precheck}`)
  }
})

/** One precheck command, run in the workspace with its own budget; a timeout is a result, never a throw. */
const runCheck = Effect.fn('burst precheck check')(function* (input: {
  readonly root: string
  readonly command: ReadonlyArray<string>
  readonly timeoutMs: number
  readonly id: 'fmt' | 'lint' | 'tests'
}) {
  const [command = '', ...args] = input.command
  const started = yield* Clock.currentTimeMillis
  const result = yield* Gates.runCommand({ command, args, cwd: input.root, timeout: Duration.millis(input.timeoutMs) })
  const seconds = ((yield* Clock.currentTimeMillis) - started) / 1000

  const combined = `${result.stdout}\n${result.stderr}`.trim()
  const status = result.timedOut ? ('timed-out' as const) : result.code === 0 ? ('passed' as const) : ('failed' as const)
  return {
    id: input.id,
    command: input.command.join(' '),
    status,
    exitCode: result.code,
    seconds: Math.round(seconds * 10) / 10,
    outputTail: combined.slice(-2000),
  } satisfies PrecheckCheckResult
})

const precheck = Effect.fn('burst precheck')(function* (args: ReadonlyArray<string>) {
  const root = yield* rootOf
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const slice = flagOf({ args, name: '--slice' }) ?? null
  const base = flagOf({ args, name: '--base' }) ?? '@-'
  const sha = yield* jj({ root, args: ['log', '-r', '@', '--no-graph', '-T', 'commit_id'] })
  const files = yield* changedOf(root)
  const { refusal, plan: planned } = Precheck.planOf({ root, sha, base, slice, files })
  if (refusal !== null) return yield* refuse(new BurstFailed(refusal))
  const results: Array<PrecheckCheckResult> = []
  for (const command of planned.checks) {
    yield* Console.error(`precheck: ${command.id} …`)
    const result = yield* runCheck({ root, command: command.command, timeoutMs: command.timeoutMs, id: command.id })
    results.push(result)
    yield* Console.error(`precheck: ${result.id} ${result.status} (${String(result.seconds)}s)`)
    if (result.outputTail !== '' && result.status !== 'passed') yield* Console.error(result.outputTail)
  }
  const receipt = Precheck.receiptOf({ plan: planned, results })
  // The receipt only proves the tree it read: the working copy's id must not have moved while the checks ran.
  const finalSha = yield* jj({ root, args: ['log', '-r', '@', '--no-graph', '-T', 'commit_id'] })
  const proofRefusal = Precheck.refusalOf({ receipt, finalSha })
  if (proofRefusal !== null) return yield* refuse(new BurstFailed(proofRefusal))
  const out = flagOf({ args, name: '--out' })
  if (out === undefined) {
    yield* Console.log(`receipt: ${yield* Precheck.write({ root, receipt })}`)
  } else {
    const finalPath = path.isAbsolute(out) ? out : path.resolve(root, out)
    yield* fs.makeDirectory(path.dirname(finalPath), { recursive: true })
    yield* fs.writeFileString(finalPath, `${JSON.stringify(receipt, null, 2)}\n`)
    yield* Console.log(`receipt: ${finalPath}`)
  }
  yield* Console.log(`precheck: ${receipt.checks.map(check => `${check.id} ${check.status}`).join(', ')}`)
})

const tally = Effect.fn('burst tally')(function* (args: ReadonlyArray<string>) {
  const root = yield* rootOf
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const file = flagOf({ args, name: '--tally' })
  if (file === undefined) {
    return yield* misuse(
      new UsageError({
        message: 'tally needs the integrator’s rows',
        hint: 'Pass `--tally <file>`: the JSON of rows (`commit`, `title`, `line`, `outcome`, `notes`) the integrator writes.',
      }),
    )
  }
  const tallyFile = path.isAbsolute(file) ? file : path.resolve(root, file)
  const decoded = yield* decodeOrDie({
    decode: Schema.decodeUnknownSync(Schema.fromJsonString(BurstTally)),
    text: yield* fs.readFileString(tallyFile),
    what: 'burst tally',
    file: tallyFile,
  })
  const refusal = TallyWriter.refusalOf(decoded)
  if (refusal !== null) return yield* refuse(new BurstFailed(refusal))
  const ledgerFile = flagOf({ args, name: '--ledger' })
  const entries =
    ledgerFile === undefined ? [] : TallyWriter.ledgerOf(yield* fs.readFileString(path.isAbsolute(ledgerFile) ? ledgerFile : path.resolve(root, ledgerFile)))
  const markdown = TallyWriter.markdownOf({ tally: decoded, entries })
  const out = flagOf({ args, name: '--out' })
  if (out === undefined) {
    yield* Console.log(markdown)
    return
  }
  const outFile = path.isAbsolute(out) ? out : path.resolve(root, out)
  yield* fs.makeDirectory(path.dirname(outFile), { recursive: true })
  yield* fs.writeFileString(outFile, markdown)
  yield* Console.log(`tally: ${outFile}`)
})

const program = Effect.gen(function* () {
  const args = yield* (yield* Stdio.Stdio).args
  const [command, ...rest] = args
  switch (command) {
    case 'plan':
      return yield* plan(rest)
    case 'precheck':
      return yield* precheck(rest)
    case 'tally':
      return yield* tally(rest)
    case '--help':
    case '-h':
    case undefined:
      return yield* Console.log(usage)
    default:
      return yield* misuse(
        new UsageError({
          message: `unknown burst command ${JSON.stringify(command)}`,
          hint: 'Use `plan`, `precheck` or `tally`; `node tooling/burst/main.ts --help` prints the three.',
        }),
      )
  }
})

if (import.meta.main) program.pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain)
