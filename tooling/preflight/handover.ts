import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Host } from '@notrecode/host'
import { Clock, Console, Effect, FileSystem, Path, Runtime, Schema, Stdio, Stream } from 'effect'
import { ChildProcess } from 'effect/process'
import { ChildEnd } from '../land/child-end.ts'
import { GateSteps } from '../land-queue/gate-steps.ts'
import { type Fingerprint, type StaticStep, StaticDiff } from '../land-queue/static-diff.ts'
import { LintAll, type LintStep, type StepOutcome } from '../lint-all/main.ts'
import { Preflight } from './main.ts'

/**
 * What `node --run test:remote -- handover` runs on a fleet host: the one check a line with code passes before it is
 * handed over. The typecheck of what it can reach, oxlint on its changed files, the unused exports and the tree rules,
 * side by side. On 2026-12-24 the last two alone were red in 36 of 134 refused gates, and `lint:changed` sees neither.
 *
 * It judges only what the line changed. A red step runs once more on main, in this same checkout, and the gate's own
 * comparison (`tooling/land-queue/static-diff.ts`) keeps the findings main does not have. Main's are named and refuse
 * nothing. Nothing red means main is never read.
 *
 * `--base <rev>` is main (the host's snapshot is one commit on it), `--concurrency <n>` bounds the steps at once, and
 * `--lane` says that this checkout belongs to the run: comparing puts main into it, so without the flag it refuses.
 * Exit: 0 green, 1 red (a step that crashed too: `ChildEnd.crashed`), 2 not checked (a step whose output cannot be read): never a pass.
 */

interface HandoverStep {
  readonly step: Extract<StaticStep, 'typecheck' | 'lint' | 'tree'>
  readonly command: ReadonlyArray<string>
}

/** The lint-all steps in here: the others are fast, seldom red, and the gate's. */
const lintNames = ['oxlint', 'unused'] as const

/** What one change can reach. `oxlintFiles` is what oxlint reads: undefined is the whole tree, because its rules moved. */
interface Reach {
  readonly typecheck: boolean
  readonly lint: ReadonlyArray<(typeof lintNames)[number]>
  readonly oxlintFiles: ReadonlyArray<string> | undefined
}

const reachOf = (input: { readonly changed: ReadonlyArray<string>; readonly deleted: ReadonlyArray<string>; readonly oxlintMoved: boolean }): Reach => {
  const plan = GateSteps.plan(input)

  return {
    typecheck: plan.steps.includes('typecheck'),
    lint: plan.steps.includes('lint') ? lintNames.filter(name => plan.lintSteps.includes(name)) : [],
    oxlintFiles: plan.oxlintFiles,
  }
}

/**
 * The commands for that reach, on the line or (without `base`) on main. Main has no change of its own to narrow the
 * typecheck by. `oxlintList` is the file that holds the paths oxlint reads, one a line.
 */
const stepsOf = (input: { readonly reach: Reach; readonly base?: string | undefined; readonly oxlintList: string }): ReadonlyArray<HandoverStep> => {
  const { lint, oxlintFiles, typecheck } = input.reach
  const names = lint.filter(name => name !== 'oxlint' || oxlintFiles === undefined || oxlintFiles.length > 0)
  const listed = names.includes('oxlint') && oxlintFiles !== undefined ? ['--oxlint-files', input.oxlintList] : []
  const typechecks = ['node', 'tooling/typecheck/main.ts', '--allow-local']

  return [
    ...(typecheck
      ? [
          {
            step: 'typecheck' as const,
            command: input.base === undefined ? [...typechecks, '--all'] : ['env', `NOTRECODE_TYPECHECK_BASE=${input.base}`, ...typechecks],
          },
        ]
      : []),
    ...(names.length > 0
      ? [{ step: 'lint' as const, command: ['node', 'tooling/lint-all/main.ts', '--allow-local', '--crash-first', '--steps', names.join(','), ...listed] }]
      : []),
    { step: 'tree', command: ['node', 'tooling/tree-rules/main.ts'] },
  ]
}

/** What main answered for a red step: its outcome, `nothing` when it has none of the files, or why it could not be asked. */
type MainAnswer = StepOutcome | 'nothing' | { readonly unknown: string }

interface Judged {
  readonly step: string
  readonly own: ReadonlyArray<Fingerprint>
  readonly mains: ReadonlyArray<Fingerprint>
  /** The code of a step that crashed: it is red, and what it printed before is no answer. */
  readonly crashed?: number | undefined
  /** Why the step has no verdict. */
  readonly unchecked?: string | undefined
  /** Why main could not be compared: every red then counts as the line's. */
  readonly uncompared?: string | undefined
}

const textOf = (outcome: StepOutcome) => `${outcome.stdout}\n${outcome.stderr}`

/** One finished step against main's answer. Only a red step needs one. */
const judge = (input: {
  readonly step: HandoverStep['step']
  readonly line: StepOutcome
  readonly main?: MainAnswer | undefined
  readonly root: string
}): Judged => {
  const { step, line, main, root } = input
  if (ChildEnd.crashed(line.code)) return { step, own: [], mains: [], crashed: line.code }
  const scan = StaticDiff.scanOf(step, textOf(line), { root, rc: line.code })
  if (line.code === 0) return step === 'tree' && !scan.complete ? { step, own: [], mains: [], unchecked: scan.why } : { step, own: [], mains: [] }
  if (!scan.complete || scan.fingerprints.length === 0)
    return { step, own: [], mains: [], unchecked: scan.why === '' ? `it exited ${String(line.code)} and named no finding` : scan.why }
  const all = (why: string): Judged => ({ step, own: scan.fingerprints, mains: [], uncompared: why })
  if (main === undefined) return all('main was not asked')
  if (main === 'nothing') return { step, own: scan.fingerprints, mains: [] }
  if ('unknown' in main) return all(main.unknown)
  if (main.code === 0) return { step, own: scan.fingerprints, mains: [] }
  const theirs = StaticDiff.scanOf(step, textOf(main), { root, rc: main.code })
  if (!theirs.complete) return all(`main's own output could not be read: ${theirs.why}`)
  const own = StaticDiff.newOnly(theirs.fingerprints, scan.fingerprints).new

  return { step, own, mains: StaticDiff.newOnly(own, scan.fingerprints).new }
}

const shown = (row: Fingerprint) => `${row.file.replace(/^<ws>\//u, '')} ${row.rule}: ${row.message}`

/** So many of main's reds are named: the run's green end shows ten lines. */
const mostNamed = 4

interface Report {
  readonly lines: ReadonlyArray<string>
  readonly code: 0 | 1 | 2
}

/** The verdict in lines, the last one summing up, and the exit code: red wins, and a step without a verdict is never a pass. */
const report = (judged: ReadonlyArray<Judged>, host?: string): Report => {
  const crashed = judged.flatMap(each => (each.crashed === undefined ? [] : [`red: ${each.step} ${ChildEnd.crashText({ code: each.crashed, host })}`]))
  const own = judged.flatMap(each => each.own.map(row => `red: ${each.step} ${shown(row)}`))
  const mains = judged.flatMap(each => each.mains.map(row => `${each.step} ${shown(row)}`))
  const unchecked = judged.flatMap(each => (each.unchecked === undefined ? [] : [`not checked: ${each.step}: ${each.unchecked}`]))
  const uncompared = judged.flatMap(each =>
    each.uncompared === undefined ? [] : [`${each.step} could not be compared with main, so main may have some of its reds too: ${each.uncompared}`],
  )
  const code = own.length + crashed.length > 0 ? 1 : unchecked.length > 0 ? 2 : 0
  const ended = `${String(crashed.length)} step${crashed.length === 1 ? '' : 's'} crashed, not checked: run it again on another host`
  const verdict =
    code === 1
      ? own.length === 0
        ? `handover: ${ended}`
        : `handover: ${String(own.length)} red from this line; fix them all, then run it again${crashed.length === 0 ? '' : `; ${ended}`}`
      : code === 2
        ? 'handover: not checked, which is not a pass; run it again, and tell the landing lead if it stays'
        : 'handover: green'

  return {
    lines: [
      ...own,
      ...crashed,
      ...uncompared,
      ...unchecked,
      ...mains.slice(0, mostNamed).map(row => `main is red too: ${row}`),
      ...(mains.length > mostNamed ? [`main is red too: ${String(mains.length - mostNamed)} more`] : []),
      `${verdict}${mains.length === 0 ? '' : ` (${String(mains.length)} red on main already: not this line's, and no reason to wait)`}`,
    ],
    code,
  }
}

class HandoverRed extends Schema.TaggedError<HandoverRed>()('HandoverRed', { message: Schema.String, code: Schema.Int }) {
  override readonly [Runtime.errorExitCode] = this.code
  override readonly [Runtime.errorReported] = false
}

const git = Effect.fn('handover git')(function* (root: string, ...args: ReadonlyArray<string>) {
  const child = yield* ChildProcess.make('git', ['-c', 'core.quotePath=false', ...args], { cwd: root, stdin: 'ignore', stderr: 'inherit' })
  const text = yield* Stream.mkString(Stream.decodeText(child.stdout))
  const code = Number(yield* child.exitCode)
  if (code !== 0) return yield* new HandoverRed({ message: `\`git ${args.join(' ')}\` exited ${String(code)}`, code: 2 })

  return text.trim()
}, Effect.scoped)

const lines = (text: string) => text.split('\n').filter(line => line !== '')

/** The files main and the line install their packages from: when they differ, the packages here do not fit main. */
const packageFiles = ['pnpm-lock.yaml', 'pnpm-workspace.yaml'] as const

/**
 * Runs the steps at `root`, asks main about the red ones and answers what each found. `steps` replaces the commands of the
 * steps a change reaches, for a repository without these tools. The checkout is on the line again when this ends.
 */
const run = Effect.fn('handover check')(function* (input: {
  readonly root: string
  readonly base: string
  readonly concurrency: number
  readonly steps?: ReadonlyArray<HandoverStep> | undefined
}) {
  const { root, concurrency } = input
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const head = yield* git(root, 'rev-parse', '--verify', 'HEAD^{commit}')
  const base = yield* git(root, 'rev-parse', '--verify', '--end-of-options', `${input.base}^{commit}`)
  const changed = lines(yield* git(root, 'diff', '--name-only', '--no-renames', base, head))
  if (changed.length === 0) return yield* new HandoverRed({ message: 'this line changes nothing against main, so there is nothing to check', code: 2 })
  const deleted = lines(yield* git(root, 'diff', '--name-only', '--no-renames', '--diff-filter=D', base, head))
  const oxlintMoved = GateSteps.oxlintMoved({ changed, diff: yield* git(root, 'diff', '-U0', base, head, '--', ...GateSteps.oxlintVersionFiles) })
  const oxlintList = path.join(yield* fs.makeTempDirectoryScoped({ prefix: 'handover-' }), 'files')
  const reach = reachOf({ changed, deleted, oxlintMoved })
  const steps = input.steps ?? stepsOf({ reach, base, oxlintList })
  yield* fs.writeFileString(oxlintList, (reach.oxlintFiles ?? []).join('\n'))
  const runSteps = (each: ReadonlyArray<HandoverStep>) =>
    LintAll.runAll({ steps: each.map(({ step, command }): LintStep => ({ name: step, command })), concurrency, cwd: root })
  const outcomes = yield* runSteps(steps)

  const red = steps.filter(step => {
    const outcome = outcomes.find(each => each.name === step.step)
    return outcome !== undefined && outcome.code !== 0 && judge({ step: step.step, line: outcome, root }).own.length > 0
  })
  const answers = new Map<string, MainAnswer>()
  const moved = packageFiles.filter(file => changed.includes(file))
  if (red.length > 0 && moved.length > 0)
    for (const { step } of red) answers.set(step, { unknown: `the line changes ${moved.join(' and ')}, so the packages installed here are not main's` })
  else if (red.length > 0) {
    const asked = Effect.gen(function* () {
      yield* git(root, 'checkout', '-q', '--detach', base)
      const there = reach.oxlintFiles === undefined ? undefined : yield* Effect.filter(reach.oxlintFiles, file => fs.exists(path.join(root, file)))
      yield* fs.writeFileString(oxlintList, (there ?? []).join('\n'))
      const commands = input.steps ?? stepsOf({ reach: { ...reach, oxlintFiles: there }, oxlintList })
      const again = yield* runSteps(commands.filter(({ step }) => red.some(each => each.step === step)))
      // A step main has no file for does not run there: every finding is the line's.
      for (const { step } of red) answers.set(step, again.find(outcome => outcome.name === step) ?? 'nothing')
    }).pipe(
      Effect.catchTag('HandoverRed', error =>
        Effect.sync(() => {
          for (const { step } of red) answers.set(step, { unknown: error.message })
        }),
      ),
    )
    yield* asked.pipe(Effect.ensuring(git(root, 'checkout', '-q', '--detach', head).pipe(Effect.ignore)))
  }

  return {
    changed,
    outcomes,
    judged: steps.flatMap(({ step }) => {
      const line = outcomes.find(outcome => outcome.name === step)
      return line === undefined ? [] : [judge({ step, line, main: answers.get(step), root })]
    }),
  }
}, Effect.scoped)

/** The whole check: runs the steps, prints what each red one said and the verdict, and fails with the verdict's exit code. */
const check = Effect.fn('handover verdict')(function* (input: Parameters<typeof run>[0]) {
  const started = yield* Clock.currentTimeMillis
  const { changed, outcomes, judged } = yield* run(input)
  for (const outcome of outcomes) {
    const found = judged.find(each => each.step === outcome.name)
    // The tree rules answer in one line for programs; the reds below spell it out.
    if (outcome.code === 0 || (outcome.name === 'tree' && found?.unchecked === undefined && found?.crashed === undefined)) continue
    yield* Console.error(`== ${outcome.name} (exit ${String(outcome.code)})\n${Preflight.excerpt(textOf(outcome))}`)
  }
  const { lines: said, code } = report(judged, yield* (yield* Host).hostname)
  const seconds = (millis: number) => `${(millis / 1000).toFixed(1)} s`
  yield* Console.error(
    `${outcomes.map(outcome => `${outcome.name} ${seconds(outcome.millis)}`).join(', ')}; ${String(changed.length)} changed files, ${seconds((yield* Clock.currentTimeMillis) - started)} in all`,
  )
  for (const line of said) yield* Console.error(line)
  if (code !== 0) return yield* new HandoverRed({ message: said.at(-1) ?? 'handover: red', code })
})

export const Handover = { reachOf, stepsOf, judge, report, run, check }

const program = Effect.gen(function* () {
  const path = yield* Path.Path
  const args = yield* (yield* Stdio.Stdio).args
  const value = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined)
  const base = value('--base')
  if (!args.includes('--lane') || base === undefined)
    return yield* new HandoverRed({
      message: 'this runs in a checkout of its own on a fleet host, because it puts main into it. Run `node --run test:remote -- handover`',
      code: 2,
    })
  const concurrency = Math.max(1, Number(value('--concurrency') ?? 3) || 1)
  yield* check({ root: path.resolve(import.meta.dirname, '../..'), base, concurrency })
}).pipe(Effect.tapErrorTag('HandoverRed', error => (error.message.startsWith('handover: ') ? Effect.void : Console.error(`handover: ${error.message}`))))

if (import.meta.main) program.pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain)
