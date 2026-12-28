import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Array, Clock, Console, Effect, FileSystem, Path, Runtime, Schema, Stdio, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { treeGuardsIn } from '@notrecode/project-checks/tree-guards'
import { ChildEnd } from '../land/child-end.ts'
import { Orchestrator } from '../test-remote/orchestrator.ts'

/**
 * `node --run lint`: every lint step runs to its end and one summary names each red step.
 *
 * The script was an `&&` chain, so a red oxlint hid a red knip cap, a cycle and a stale plan index behind it: on
 * 2026-12-13 one landing line was refused four times in a row at `lint`, each time for the next step of the chain. The
 * steps are independent, so they run side by side (at most three at a time: oxlint and knip each use several cores) and
 * their output is printed whole, in step order, as the chain printed it.
 */

const steps: ReadonlyArray<LintStep> = [
  // Every rule is error or off (rule-severity.test.ts), so a finding of any kind fails; --deny-warnings is the backstop.
  // The format is named: in an agent's shell oxlint picks another one, which neither the file count nor `static-diff.ts` reads.
  { name: 'oxlint', command: ['node_modules/.bin/oxlint', '--deny-warnings', '--format=default'], mustReadFiles: true },
  { name: 'cycles', command: ['node', '--run', 'lint:cycles'] },
  { name: 'unused', command: ['node', '--run', 'lint:unused'] },
  { name: 'boundaries', command: ['node', '--run', 'lint:boundaries'] },
  { name: 'toolchain-pin', command: ['node', 'tooling/toolchain-pin/main.ts'] },
  { name: 'dependency-pins', command: ['node', 'tooling/dependency-pins/main.ts'] },
  { name: 'plans', command: ['node', '--run', 'plans:check'] },
  // `apps/cli` holds only the bootstrap commands: a tree rule, so it runs as a lint step instead of a vitest file.
  { name: 'commands', command: ['node', '--run', 'commands:check'] },
]

export interface LintStep {
  readonly name: string
  readonly command: ReadonlyArray<string>
  /**
   * The step is red when its tool says it read no file. oxlint obeys every .gitignore above the checkout, also outside a
   * git repository, so a checkout under an ignored folder (a home .gitignore listing `/.cache`) lints nothing and passes.
   */
  readonly mustReadFiles?: boolean
}

export interface StepOutcome {
  readonly name: string
  readonly code: number
  readonly millis: number
  readonly stdout: string
  readonly stderr: string
  readonly filesRead?: number | undefined
}

const noFilesRead =
  'lint read no files: an ignore file above the checkout hides it (oxlint obeys every parent .gitignore, also outside a git repository). Move the checkout out from under that folder, or remove the pattern that covers it.'

/** The file count of oxlint's last line, `Finished in 9s on 6612 files with 512 rules using 10 threads.` */
const filesReadIn = (output: string): number | undefined => {
  const match = /\bon (\d+) files?\b/u.exec(output)
  return match?.[1] === undefined ? undefined : Number(match[1])
}

const checkFilesRead = (outcome: StepOutcome): StepOutcome => {
  const filesRead = filesReadIn(`${outcome.stdout}\n${outcome.stderr}`)
  if (filesRead !== 0) return { ...outcome, filesRead }
  return { ...outcome, filesRead, code: outcome.code === 0 ? 1 : outcome.code, stderr: [noFilesRead, outcome.stderr].filter(text => text !== '').join('\n') }
}

const runStep = (step: LintStep, cwd?: string) =>
  Effect.scoped(
    Effect.gen(function* () {
      const started = yield* Clock.currentTimeMillis
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const [command = 'node', ...args] = step.command
      const direct = yield* ChildEnd.direct({ command, args, cwd: cwd ?? '.' })
      const handle = yield* spawner.spawn(ChildProcess.make(direct.command, direct.args, cwd === undefined ? {} : { cwd }))
      const [code, stdout, stderr] = yield* Effect.all(
        [ChildEnd.code(handle), Stream.mkString(Stream.decodeText(handle.stdout)), Stream.mkString(Stream.decodeText(handle.stderr))],
        { concurrency: 'unbounded' },
      )

      const outcome = { name: step.name, code, millis: (yield* Clock.currentTimeMillis) - started, stdout, stderr } satisfies StepOutcome

      return step.mustReadFiles === true ? checkFilesRead(outcome) : outcome
    }),
  )

/** Every step to its end, `concurrency` at a time, outcomes in step order; `cwd` is this directory unless given. The preflight runs its steps through it too. */
const runAll = (input: { readonly steps: ReadonlyArray<LintStep>; readonly concurrency: number; readonly cwd?: string | undefined }) =>
  Effect.forEach(input.steps, step => runStep(step, input.cwd), { concurrency: input.concurrency })

/** The last line of the run: `lint: 2 of 6 steps red: oxlint, unused`, or the all-green count. */
const summaryLine = (outcomes: ReadonlyArray<StepOutcome>): string => {
  const red = outcomes.filter(outcome => outcome.code !== 0).map(outcome => outcome.name)
  const counts = outcomes.flatMap(outcome => (outcome.filesRead === undefined ? [] : [`; ${outcome.name} read ${outcome.filesRead} files`])).join('')
  return Array.isReadonlyArrayEmpty(red)
    ? `lint: all ${outcomes.length} steps green${counts}`
    : `lint: ${red.length} of ${outcomes.length} steps red: ${red.join(', ')}. Each red step's own findings are above; fix them all before landing.`
}

class LintStepsRed extends Schema.TaggedError<LintStepsRed>()('LintStepsRed', { message: Schema.String, code: Schema.Int }) {
  /** 1 for findings; the host's own code when it killed every red step, so the gate runs the lint again. `--crash-first` changes it. */
  override readonly [Runtime.errorExitCode] = this.code
  override readonly [Runtime.errorReported] = false
}

/**
 * The landing gate's narrowing (`tooling/land-queue/gate-steps.ts`): `names` keeps only those steps and `files` hands
 * oxlint those paths instead of the tree. A changed file oxlint ignores reads 0 files and is green, so a scoped oxlint
 * drops the read-nothing guard. Neither given is every step over the whole tree.
 */
const selectSteps = (input: { readonly names: ReadonlyArray<string> | undefined; readonly files: ReadonlyArray<string> }): ReadonlyArray<LintStep> =>
  steps
    .filter(step => input.names === undefined || input.names.includes(step.name))
    .map(step => (step.name === 'oxlint' && input.files.length > 0 ? { ...step, command: [...step.command, ...input.files], mustReadFiles: false } : step))

/** The folders `lint:boundaries` tests (package.json). */
const boundaryTests = ['tooling/plugin-boundaries/test', 'tooling/tree-rules/test'] as const

/** What `lint:boundaries` prints when it leaves files to the gate's floor; land-git.sh reads the names after the colon. */
const leftToFloor = 'lint: boundaries left to the unit floor:'

/**
 * `--floor-runs-guards`: the landing gate runs every tree guard in its unit floor beside this lint, so `boundaries` leaves
 * them out. `tree-rules.test.ts` alone took 17 to 64 s here and 11 to 18 s more in the floor of the same gate (2026-12-23).
 * The gate runs a file named here itself when its floor did not (`boundaries_owed`).
 */
const withoutGuards = (input: { readonly steps: ReadonlyArray<LintStep>; readonly tests: ReadonlyArray<string> }) => {
  const left = input.steps.some(step => step.name === 'boundaries') ? treeGuardsIn(input.tests) : []
  const kept = input.tests.filter(file => !left.includes(file))
  if (left.length === 0 || kept.length === 0) return { steps: input.steps, left: [] }
  const command = ['node_modules/.bin/vitest', 'run', '--project', 'unit', ...kept]

  return { steps: input.steps.map(step => (step.name === 'boundaries' ? { ...step, command } : step)), left }
}

export const LintAll = { steps, runAll, summaryLine, selectSteps, withoutGuards, leftToFloor }

/** The steps that read the whole tree: oxlint with no file list, and knip. The others are light. */
const wholeTree = (selected: ReadonlyArray<LintStep>) =>
  selected.some(step => step.name === 'unused' || (step.name === 'oxlint' && step.mustReadFiles === true))

const testsOfBoundaries = Effect.fn('lint boundary tests')(function* () {
  const fs = yield* FileSystem.FileSystem
  const listed = yield* Effect.forEach(boundaryTests, folder =>
    fs.readDirectory(folder).pipe(Effect.map(names => names.filter(name => name.endsWith('.test.ts')).map(name => `${folder}/${name}`))),
  )

  return listed.flat().toSorted()
})

/** `--crash-first`: ends with the code of a step that crashed even when another has findings, for the preflight and the handover check. */
const endOf = (input: { readonly codes: ReadonlyArray<number>; readonly crashFirst: boolean }) =>
  (input.crashFirst ? ChildEnd.crashOf(input.codes) : undefined) ?? ChildEnd.combine(input.codes)

/** `--steps <a,b>`, `--oxlint-files <file>` (one path per line), `--floor-runs-guards`, `--crash-first` and `--allow-local`. */
const stepsFromArgs = Effect.fn('lint steps select')(function* (args: ReadonlyArray<string>) {
  const fs = yield* FileSystem.FileSystem
  const value = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined)
  const listed = value('--oxlint-files')
  const files = listed === undefined ? [] : (yield* fs.readFileString(listed)).split('\n').filter(file => file.trim() !== '')

  return selectSteps({
    names: value('--steps')
      ?.split(',')
      .filter(name => name !== ''),
    files,
  })
})

const program = Effect.gen(function* () {
  const args = yield* (yield* Stdio.Stdio).args
  const named = yield* stepsFromArgs(args)
  const split = args.includes('--floor-runs-guards') ? withoutGuards({ steps: named, tests: yield* testsOfBoundaries() }) : { steps: named, left: [] }
  const selected = split.steps
  if (wholeTree(selected))
    yield* Orchestrator.refuseWholeRepo({
      cwd: (yield* Path.Path).resolve(import.meta.dirname, '..', '..'),
      what: 'lint',
      fleet: 'node --run test:remote -- preflight --full',
      scoped: 'node --run lint:changed',
      allowLocal: args.includes('--allow-local'),
    })
  const outcomes = yield* runAll({ steps: selected, concurrency: 3 })
  for (const outcome of outcomes) {
    if (outcome.stdout.trim() !== '') yield* Console.log(outcome.stdout.trimEnd())
    if (outcome.stderr.trim() !== '') yield* Console.error(outcome.stderr.trimEnd())
  }
  // Each step's seconds, so a gate log says which step a narrowing would save (tooling/land-queue/gate-steps.ts).
  yield* Console.log(`lint steps: ${outcomes.map(outcome => `${outcome.name} ${(outcome.millis / 1000).toFixed(1)} s`).join(', ')}`)
  if (split.left.length > 0) yield* Console.log(`${leftToFloor} ${split.left.join(' ')}`)
  const summary = summaryLine(outcomes)
  if (outcomes.every(outcome => outcome.code === 0)) return yield* Console.log(summary)
  yield* Console.error(summary)
  return yield* new LintStepsRed({
    message: summary,
    code: endOf({ codes: outcomes.map(outcome => outcome.code), crashFirst: args.includes('--crash-first') }),
  })
})

if (import.meta.main) program.pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain)
