import { Effect } from 'effect'
import { type Check, type CheckContext, CheckFailure, Checks } from '../check.ts'
import { Commands } from '../command.ts'

/**
 * `plans/17-verification-debt.md` TR2, BL1 and PS1: the three plugins that talk to GitHub through the official CLI
 * (golden rule 7: the user's own login, never an extracted token) are tested against a fake `gh` — a recording of the
 * JSON `gh` prints (`plugins/{triggers,backlog,pr-steward}/test/*recorded*.test.ts`) or hand-written state. Neither
 * touches a real account, so nothing proves the wiring: the login, the flags, the shapes `gh` prints today.
 *
 * Each check below runs one of those tests with `NOTRECODE_VERIFY_GH_*` set, which switches it to the real CLI and the
 * same assertions. That is why a passing run prints `1 passed` rather than `1 skipped`: a check that let a skipped file
 * count as proof would prove nothing at all, so the run asserts the pass it expected.
 *
 * Requirements are skips with the reason, never failures: no `gh` on PATH, no login, no scratch repository named. The
 * backlog check is the only one that writes, and it writes (a comment, a close, a reopen) only to the repository
 * `NOTRECODE_VERIFY_GH_REPO` names — a scratch repository the person running it owns.
 */

/** The `gh` login every check needs: without one, `gh pr view` and `gh issue list` exit non-zero at once. */
const signedIn = Effect.gen(function* () {
  const probe = yield* Commands.run({ command: 'gh', args: ['auth', 'status'], timeoutMs: 30_000 })
  return probe.exitCode === 0 ? null : probe
})

interface LiveOptions {
  readonly testPath: string
  /** The variable the test reads to run against the real CLI, and the value that names what it reads. */
  readonly variable: string
  readonly value: string
  readonly claim: string
}

/** Runs one recorded test in its live mode; the assertion it makes is the test's, this only proves it ran and passed. */
const live = (context: CheckContext, options: LiveOptions) =>
  Effect.gen(function* () {
    const refused = yield* signedIn
    if (refused !== null)
      return Checks.skipped(
        `gh is not signed in (\`gh auth status\` exited ${refused.exitCode}): run \`gh auth login\` as the account that can read the target, then run with ${options.variable} set`,
      )
    const result = yield* Commands.run({
      command: 'pnpm',
      args: ['exec', 'vitest', 'run', options.testPath],
      cwd: context.repoRoot,
      env: { [options.variable]: options.value },
      timeoutMs: 300_000,
    })
    if (result.exitCode !== 0)
      return yield* new CheckFailure({
        message: `${options.testPath} exited ${result.exitCode} against the real gh`,
        hint: `Run \`${options.variable}=${options.value} pnpm exec vitest run ${options.testPath}\` by hand and read the failure; a gh error names the recovery (a login, a repository it can read, a PR it can see).`,
        evidence: Checks.tail(result.stdout, result.stderr),
      })
    yield* Checks.requireThat(
      /\b1 passed\b/u.test(result.stdout),
      'the run reported no passing test: the file skipped (its recording is missing and the variable did not reach it) instead of proving the live call',
      Checks.quote(result.stdout, 12),
    )
    return Checks.passed(options.claim, Checks.quote(result.stdout, 6))
  })

/**
 * TR2: "`github.pr` reads a real PR through `gh pr view` and emits `merged`". The row's proof is a merged PR that fires
 * on the **first** observation, which is what the test asserts with the wake that asks about it (a merged PR is terminal,
 * so its JSON never drifts).
 */
export const triggersGithubPr: Check = {
  id: 'triggers/github-pr',
  title: '`github.pr` reads a merged PR through the real `gh pr view` and fires `merged` on the first look',
  cost: 'none',
  ledger: 'TR2',
  requires: {
    binaries: ['gh', 'pnpm'],
    env: ['NOTRECODE_VERIFY_GH_PR'],
    note: 'needs a signed-in gh and a merged PR: NOTRECODE_VERIFY_GH_PR=owner/name#12',
  },
  run: context =>
    live(context, {
      testPath: 'plugins/triggers/test/github-pr-recorded.test.ts',
      variable: 'NOTRECODE_VERIFY_GH_PR',
      value: context.env['NOTRECODE_VERIFY_GH_PR'] ?? '',
      claim: `github.pr read ${context.env['NOTRECODE_VERIFY_GH_PR'] ?? ''} through the real gh and fired merged with its mergedAt on the first observation`,
    }),
}

/**
 * BL1: "`backlog.sync` works against the real `gh` CLI and a real repository" — import, comment, close, reopen. The test
 * writes through `gh`, so it refuses to run unless the scratch repository is named: nothing here may touch a repository
 * the person did not hand it.
 */
export const backlogGithubSync: Check = {
  id: 'backlog/github-sync',
  title: '`backlog.sync` imports a real repository through `gh`, then pushes a comment, a close and a reopen',
  cost: 'none',
  ledger: 'BL1',
  requires: {
    binaries: ['gh', 'pnpm'],
    env: ['NOTRECODE_VERIFY_GH_REPO'],
    note: 'needs a signed-in gh and a scratch repository it may write to: NOTRECODE_VERIFY_GH_REPO=owner/name',
  },
  run: context =>
    Effect.gen(function* () {
      const repo = context.env['NOTRECODE_VERIFY_GH_REPO'] ?? ''
      if (repo === '')
        return Checks.skipped(
          'no scratch repository: set NOTRECODE_VERIFY_GH_REPO=owner/name — this check comments on, closes and reopens an issue, and only ever in the repository it is given',
        )
      return yield* live(context, {
        testPath: 'plugins/backlog/test/github-recorded.test.ts',
        variable: 'NOTRECODE_VERIFY_GH_REPO',
        value: repo,
        claim: `backlog.sync imported ${repo} through the real gh, then pushed a comment, a close and a reopen`,
      })
    }),
}

/**
 * PS1: "the steward works against the real `gh` and GitHub JSON (`reviews`, `statusCheckRollup` shapes)". The test decodes
 * the PR's JSON through the steward's own `gh.ts` and asserts the decision it leads to, so a shape gh changed shows here
 * and not in production.
 */
export const prStewardCheck: Check = {
  id: 'pr-steward/check',
  title: 'the steward decodes a real PR through `gh pr view`: reviews, and a rollup mixing CheckRuns and StatusContexts',
  cost: 'none',
  ledger: 'PS1',
  requires: {
    binaries: ['gh', 'pnpm'],
    env: ['NOTRECODE_VERIFY_GH_PR'],
    note: 'needs a signed-in gh and a closed or merged PR it can see: NOTRECODE_VERIFY_GH_PR=owner/name#12',
  },
  run: context =>
    live(context, {
      testPath: 'plugins/pr-steward/test/gh-recorded.test.ts',
      variable: 'NOTRECODE_VERIFY_GH_PR',
      value: context.env['NOTRECODE_VERIFY_GH_PR'] ?? '',
      claim: `the steward read ${context.env['NOTRECODE_VERIFY_GH_PR'] ?? ''} through the real gh and decided from both rollup shapes`,
    }),
}
