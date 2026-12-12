import { Effect, Path } from 'effect'
import { type Check, CheckFailure, Checks } from '../check.ts'
import { Commands } from '../command.ts'

/**
 * `plans/03-harness.md` "Cold CLI start": `< 200 ms`. `plans/17` T14 records why nothing has proved it yet — the CI
 * acceptance job sets `NOTRECODE_BOOT_BUDGET=off` (a shared 4-vCPU runner is not the machine the claim is about: one hit the
 * file's own 60 s timeout while still sampling, another measured `threads list` best 353 ms pinned to one CPU), so the
 * number has to be measured on a reference machine, which is what this periodic check is for.
 *
 * It runs `acceptance/test/01-minimal-local-cli-boots-fast.test.ts` unchanged and reads the report the file logs before
 * it asserts — `ops best … / threads list best …`, with every sample — so the check and the acceptance suite cannot
 * disagree on what "booted" means. `NOTRECODE_BOOT_BUDGET` is pinned to `on` for the child: the file enforces its budget
 * unless the variable is exactly `off` (`off` is the CI job's setting, and this check exists only to hold the number).
 *
 * Why a check and not the test's assertion alone: a periodic run reports on the machine it ran on, with the load it ran
 * under, and a failure names both numbers in the report rather than inside a vitest run nobody reads.
 */

/** plans/03's cold-start target, the number `acceptance/test/01` asserts against too. */
const budgetMs = 200

/** What the acceptance file logs: the best and median boot of each command, in ms, out of every sample it took. */
export interface BootReport {
  readonly opsBestMs: number
  readonly opsMedianMs: number
  readonly threadsListBestMs: number
  readonly threadsListMedianMs: number
}

/** One command's numbers against the budget, plus the one-line summary a report or a failure quotes. */
export interface BootVerdict {
  readonly report: BootReport
  readonly passed: boolean
  /** One line per command over the budget, each naming the measured number and the budget. */
  readonly over: ReadonlyArray<string>
  readonly line: string
}

/**
 * The parser and the comparator, as one seam the check and its test share: a log in, a verdict out, no process needed to
 * decide whether a number plans/03 states is met.
 */
export class BootBudget {
  /** The budget `plans/03` states for a cold start, in ms. */
  static readonly budgetMs = budgetMs

  /**
   * The two numbers the acceptance file logs, or `undefined` when it logged none (it died before sampling, so there is
   * nothing to judge). The last report wins: a retried run logs more than one. Colour codes and the runner's own lines are
   * tolerated, since the report arrives inside a vitest log.
   */
  static parse(output: string): BootReport | undefined {
    const read = (name: string) => {
      const matches = [...output.matchAll(new RegExp(`${name} best (\\d+) / median (\\d+) ms`, 'gu'))]
      const last = matches.at(-1)
      return last === undefined ? undefined : { bestMs: Number(last[1]), medianMs: Number(last[2]) }
    }
    const ops = read('ops')
    const threads = read('threads list')
    if (ops === undefined || threads === undefined) return undefined
    return { opsBestMs: ops.bestMs, opsMedianMs: ops.medianMs, threadsListBestMs: threads.bestMs, threadsListMedianMs: threads.medianMs }
  }

  /**
   * The comparator: `plans/03` states the budget as `< 200 ms`, so a best at the budget is already over it. Both numbers
   * are always quoted, which is what a missed budget has to say (`plans/17` T14: report the number).
   */
  static judge(options: { readonly report: BootReport; readonly budgetMs: number }): BootVerdict {
    const measurements = [
      { metric: 'mao ops', bestMs: options.report.opsBestMs, medianMs: options.report.opsMedianMs },
      { metric: 'mao threads list', bestMs: options.report.threadsListBestMs, medianMs: options.report.threadsListMedianMs },
    ]
    const over = measurements
      .filter(measurement => !(measurement.bestMs < options.budgetMs))
      .map(
        measurement =>
          `${measurement.metric}: best ${measurement.bestMs} ms, median ${measurement.medianMs} ms, against a cold-start budget of < ${options.budgetMs} ms`,
      )
    return {
      report: options.report,
      passed: over.length === 0,
      over,
      line: measurements
        .map(measurement => `${measurement.metric}: best ${measurement.bestMs} ms, median ${measurement.medianMs} ms (budget < ${options.budgetMs} ms)`)
        .join('; '),
    }
  }
}

/** The acceptance file this check runs, relative to the repository root: the only timing assertion of the suite. */
const acceptanceFile = 'acceptance/test/01-minimal-local-cli-boots-fast.test.ts'

export const bootBudgetCheck: Check = {
  id: 'acceptance/boot-budget',
  title: '`mao ops` and `mao threads list` boot under the 200 ms cold budget on this machine, with the assertion on',
  cost: 'machine',
  slow: true,
  ledger: 'T14',
  requires: {
    binaries: ['vitest'],
    note: 'builds the CLI bundle with rolldown and boots it up to 53 times, so it needs a machine nothing else is loading',
  },
  run: context =>
    Effect.gen(function* () {
      const path = yield* Path.Path
      const ran = yield* Commands.run({
        command: path.join(context.repoRoot, 'node_modules', '.bin', 'vitest'),
        args: ['run', '--project', 'acceptance', acceptanceFile],
        cwd: context.repoRoot,
        // The file enforces its budget unless the variable is exactly `off`, which is the CI job's setting.
        env: { NOTRECODE_BOOT_BUDGET: 'on', NODE_NO_WARNINGS: '1' },
        timeoutMs: 240_000,
      })
      // The load the numbers were taken under: a loaded machine is a rerun, not a measurement (`plans/17` T14).
      const load = yield* Commands.run({ command: 'uptime', args: [] }).pipe(
        Effect.map(result => result.stdout.trim()),
        Effect.orElseSucceed(() => 'load average unavailable'),
      )
      const parsed = BootBudget.parse(`${ran.stdout}\n${ran.stderr}`)
      if (parsed === undefined)
        return yield* new CheckFailure({
          message: `the acceptance boot file logged no \`ops best … / threads list best …\` report (it exited ${ran.exitCode})`,
          hint: `Run \`pnpm exec vitest run --project acceptance ${acceptanceFile}\` by hand; a failure before the first sample is a boot that never happened.`,
          evidence: `${load}\n${Checks.tail(ran.stdout, ran.stderr, 20)}`,
        })
      const verdict = BootBudget.judge({ report: parsed, budgetMs })
      if (!verdict.passed)
        return yield* new CheckFailure({
          message: `${verdict.over.length} command(s) over the cold-start budget on this machine: ${verdict.over.join('; ')}`,
          hint: '`plans/03` states the budget; find what the boot loads before the command runs. If this machine was loaded, re-run it quiet — a loaded run is not a number.',
          evidence: `${load}\n${verdict.line}`,
        })
      return Checks.passed(`\`ops\` and \`threads list\` boot under ${budgetMs} ms with the assertion on`, `${load}\n${verdict.line}`)
    }),
}
