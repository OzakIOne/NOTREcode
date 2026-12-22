import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Console, Effect, Option, Path, Schema, Stdio } from 'effect'
import { Gates } from '../gates/gates.ts'
import { budgetFiles, increasesOf, resolveBase } from './ratchet.ts'

/**
 * Why the ratchet refused: a usage mistake, a history it cannot read, or a raised budget with no trailer. Each one is a
 * failure a person fixes, so it carries the tag, the message and what to do next.
 */
class RatchetFailure extends Schema.TaggedError<RatchetFailure>()('RatchetFailure', { message: Schema.String, hint: Schema.String }) {}

const usage = 'Usage: node tooling/caps-ratchet/main.ts <base-commit-sha-or-empty> <tip-commit-sha>'

const program = Effect.gen(function* () {
  const [baseArg, tip] = yield* (yield* Stdio.Stdio).args
  const sha = /^[0-9a-f]{40}$/u
  if (tip === undefined || !sha.test(tip)) {
    return yield* new RatchetFailure({ message: 'Two commit ids are required: a base (or an empty string) and a tip.', hint: usage })
  }
  const cwd = (yield* Path.Path).resolve('.')
  const git = (args: ReadonlyArray<string>) =>
    Effect.gen(function* () {
      const result = yield* Gates.runCommand({ command: 'git', args, cwd, timeout: '30 seconds' })
      if (result.code === 0 && !result.timedOut) return result.stdout
      return yield* new RatchetFailure({
        message: `Cannot inspect the budget history with git ${args.join(' ')}: ${result.stderr.trim()}`,
        hint: 'Fetch the full base and tip history (the CI checkout needs fetch-depth 0) and rerun the ratchet.',
      })
    })

  // An empty base (a workflow_dispatch, a schedule) compares against the parent of the tip: never "nothing to compare".
  const named = baseArg !== undefined && /^[0-9a-f]{40}$/u.test(baseArg)
  const parentOfTip = named
    ? undefined
    : yield* git(['rev-parse', `${tip}^1`]).pipe(
        Effect.map(output => output.trim()),
        Effect.option,
        Effect.map(Option.getOrUndefined),
      )
  const base = yield* Effect.try({
    try: () => resolveBase({ base: baseArg, tip, parentOfTip }),
    catch: error =>
      new RatchetFailure({
        message: `Cannot name the base to compare ${tip} with: ${error instanceof Error ? error.message : String(error)}`,
        hint: 'Pass a 40-character base sha, or run this on a commit with a parent.',
      }),
  })
  if (!named) yield* Console.log(`No base in the event: comparing against ${base}, the parent of ${tip}`)

  const failures: Array<string> = []
  const history = (yield* git(['rev-list', '--reverse', '--parents', `${base}..${tip}`])).trim()
  for (const row of history.split('\n').filter(Boolean)) {
    const [commit = '', parent] = row.split(' ')
    if (parent === undefined)
      return yield* new RatchetFailure({
        message: `Missing the parent of ${commit}.`,
        hint: 'Fetch the full base and tip history (the CI checkout needs fetch-depth 0) and rerun the ratchet.',
      })
    const changed = (yield* git(['diff', '--no-renames', '--name-only', parent, commit, '--', ...budgetFiles])).trim().split('\n').filter(Boolean)
    const increases: Array<string> = []
    for (const file of changed) {
      const before = yield* git(['show', `${parent}:${file}`])
      const after = yield* git(['show', `${commit}:${file}`])
      increases.push(
        ...(yield* Effect.try({
          try: () => increasesOf({ file, before, after }),
          catch: error =>
            new RatchetFailure({
              message: `Cannot read the budgets of ${file} at ${commit.slice(0, 12)}: ${error instanceof Error ? error.message : String(error)}`,
              hint: 'Check that the budget file still parses as the ratchet expects, then rerun it.',
            }),
        })),
      )
    }
    if (increases.length === 0) continue
    const trailer = yield* git(['show', '-s', '--format=%(trailers:key=Budget-Raise,valueonly,unfold)', commit])
    if (trailer.trim() === '') failures.push(`${commit.slice(0, 12)}: ${increases.join('; ')}`)
  }
  if (failures.length > 0) {
    return yield* new RatchetFailure({
      message: failures.join('\n'),
      hint: 'Lower the budgets, or add a non-empty Budget-Raise: <reason> trailer to each raising commit.',
    })
  }
  yield* Console.log('Budget ratchet: no unjustified increases.')
})

NodeRuntime.runMain(
  program.pipe(
    Effect.tapError(error => Console.error(`${error.message}\n${error.hint}`)),
    Effect.provide(NodeServices.layer),
  ),
  {
    disableErrorReporting: true,
  },
)
