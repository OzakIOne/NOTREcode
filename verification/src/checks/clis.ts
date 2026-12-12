import { Host } from '@maocode/host'
import { Effect } from 'effect'
import { type Check, Checks } from '../check.ts'
import { Commands } from '../command.ts'

/**
 * Goal rule 7 (subscriptions through the official CLIs) and `plugins/agent-runtimes/README.md`: "no test calls the real
 * CLIs (they spend the user's subscription)". These checks spend the cheapest possible turn — a haiku model, one
 * sentence, no tools — to prove the binary, the flags and the account wiring still work.
 */

export const claudeProbe: Check = {
  id: 'clis/claude-probe',
  title: '`claude -p` answers on the cheap haiku model',
  cost: 'tokens',
  ledger: 'C1',
  requires: { binaries: ['claude'], note: 'needs the Claude Code CLI, signed in' },
  run: () =>
    Effect.gen(function* () {
      const result = yield* Commands.run({
        command: 'claude',
        args: ['-p', 'Reply with exactly: pong', '--model', 'claude-haiku-4-5'],
        timeoutMs: 120_000,
      })
      yield* Checks.requireThat(result.exitCode === 0, `claude -p exited ${result.exitCode}`, Checks.tail(result.stdout, result.stderr))
      yield* Checks.requireThat(
        result.stdout.toLowerCase().includes('pong'),
        'the answer did not contain pong: the CLI answered, but not this prompt',
        Checks.quote(result.stdout),
      )
      return Checks.passed('claude -p answered "pong" on claude-haiku-4-5', Checks.quote(result.stdout, 3))
    }),
}

export const codexProbe: Check = {
  id: 'clis/codex-probe',
  title: '`codex exec` answers in a read-only sandbox',
  cost: 'tokens',
  ledger: 'C2',
  requires: { binaries: ['codex'], note: 'needs the Codex CLI, signed in' },
  run: () =>
    Effect.gen(function* () {
      const directory = yield* Commands.tempDirectory('maocode-verify-codex-')
      const result = yield* Commands.run({
        command: 'codex',
        args: ['exec', '--skip-git-repo-check', '--sandbox', 'read-only', 'Reply with exactly: pong'],
        cwd: directory,
        timeoutMs: 180_000,
      })
      yield* Checks.requireThat(result.exitCode === 0, `codex exec exited ${result.exitCode}`, Checks.tail(result.stdout, result.stderr))
      yield* Checks.requireThat(result.stdout.toLowerCase().includes('pong'), 'the answer did not contain pong', Checks.quote(result.stdout))
      return Checks.passed('codex exec answered "pong" in a read-only sandbox', Checks.quote(result.stdout, 3))
    }),
}

/**
 * The repository path of the opt-in script these checks spawn, named once so the checks, `plans/17` and
 * `verification/test/periodic-scripts.system.test.ts` cannot drift from the file it points at. One script, one opt-in per
 * CLI: each turn is its own check.
 */
export const claudeTurnScript = 'plugins/agent-runtimes/test/smoke.ts'

/** A number the smoke printed under `key`, in its one JSON object. */
const numberIn = (stdout: string, key: string) => {
  const match = new RegExp(`"${key}": (\\d+)`).exec(stdout)
  return match === null ? null : Number(match[1])
}

/** Every `observedAt` a rate-limit reading carries: the clock times the CLI's events reached the seam. */
const observedAtOf = (stdout: string) => [...stdout.matchAll(/"observedAt": (\d+)/g)].map(match => Number(match[1]))

/**
 * The integration, not just the binary: a whole turn through `@maocode/agent-runtimes` on the real CLI, which is what
 * that script writes (the tool path and the stored session included). A4 rides along: the script registers the account
 * seam the CLI's per-turn `rate_limit_event` reaches, so the reading it prints must come from this turn.
 */
export const claudeRuntimeTurn: Check = {
  id: 'agent-runtimes/claude-turn',
  title: 'A thread turn runs on the real Claude Code CLI',
  cost: 'tokens',
  ledger: 'C3',
  requires: { binaries: ['claude'], note: 'needs the Claude Code CLI, signed in' },
  run: context =>
    Effect.gen(function* () {
      const directory = yield* Commands.tempDirectory('maocode-verify-claude-turn-')
      const result = yield* Commands.run({
        command: (yield* Host).execPath,
        args: [claudeTurnScript],
        cwd: context.repoRoot,
        env: { NOTRECODE_SMOKE_CLAUDE: '1', NOTRECODE_SMOKE_WORKSPACE: directory },
        timeoutMs: 180_000,
      })
      yield* Checks.requireThat(result.exitCode === 0, `the Claude Code turn exited ${result.exitCode}`, Checks.tail(result.stdout, result.stderr))
      yield* Checks.requireThat(result.stdout.includes('"state": "completed"'), 'the turn did not reach completed', Checks.quote(result.stdout))
      const startedAt = numberIn(result.stdout, 'startedAt')
      yield* Checks.requireThat(startedAt !== null, 'the turn printed no start time to compare its rate-limit reading with', Checks.quote(result.stdout))
      const observed = observedAtOf(result.stdout)
      yield* Checks.requireThat(
        observed.length > 0,
        'the turn reported no rate_limit_event to agent.external.rateLimits: the quantity Claude Code prints each turn reached no seam',
        Checks.quote(result.stdout),
      )
      yield* Checks.requireThat(
        Math.max(...observed) >= (startedAt ?? 0),
        'the rate-limit reading predates the turn, so it came from stored state rather than this turn',
        Checks.quote(result.stdout),
      )
      return Checks.passed(
        `a real Claude Code turn reached completed with its output posted and ${observed.length} rate-limit reading(s) reported during it`,
        Checks.quote(result.stdout, 6),
      )
    }),
}

/** The script `agent-runtimes/no-orphans` spawns, named once for the check and `periodic-scripts.system.test.ts`. */
export const warmNoOrphansScript = 'plugins/agent-runtimes/test/warm-no-orphans.sh'

/**
 * plans/work/runtime-hardening.md R9 and invariant A: a warm Claude Code session (`agent-runtimes.claudeSessions`) on a
 * scratch `mao serve` answers one haiku turn, its keeper ends it after `claudeIdleMs`, and no process naming the scratch
 * home runs 30 s after the server stopped.
 */
export const warmNoOrphans: Check = {
  id: 'agent-runtimes/no-orphans',
  title: 'A warm Claude Code session is reaped when idle and leaves no process after `serve` stops',
  cost: 'tokens',
  ledger: 'C9',
  requires: { binaries: ['claude', 'bash', 'pgrep', 'git'], note: 'needs the Claude Code CLI, signed in' },
  run: context =>
    Effect.gen(function* () {
      const result = yield* Commands.run({
        command: 'bash',
        args: [warmNoOrphansScript],
        cwd: context.repoRoot,
        env: { NOTRECODE_SMOKE_CLAUDE: '1' },
        timeoutMs: 300_000,
      })
      yield* Checks.requireThat(
        result.exitCode === 0 && result.stdout.includes('"ok":true'),
        `the warm session check exited ${result.exitCode}`,
        Checks.tail(result.stdout, result.stderr),
      )
      return Checks.passed(
        'a warm Claude Code turn completed, its idle keeper ended it, and no process of the scratch home outlived `serve`',
        Checks.quote(result.stdout, 2),
      )
    }),
}

/** C4: the same integration on the Codex CLI, which reports no plan windows, so only the turn's outcome is asserted. */
export const codexRuntimeTurn: Check = {
  id: 'agent-runtimes/codex-turn',
  title: 'A thread turn runs on the real Codex CLI',
  cost: 'tokens',
  ledger: 'C4',
  requires: { binaries: ['codex'], note: 'needs the Codex CLI, signed in' },
  run: context =>
    Effect.gen(function* () {
      const directory = yield* Commands.tempDirectory('maocode-verify-codex-turn-')
      const result = yield* Commands.run({
        command: (yield* Host).execPath,
        args: [claudeTurnScript],
        cwd: context.repoRoot,
        env: { NOTRECODE_SMOKE_CODEX: '1', NOTRECODE_SMOKE_WORKSPACE: directory },
        timeoutMs: 180_000,
      })
      yield* Checks.requireThat(result.exitCode === 0, `the Codex turn exited ${result.exitCode}`, Checks.tail(result.stdout, result.stderr))
      yield* Checks.requireThat(result.stdout.includes('"state": "completed"'), 'the turn did not reach completed', Checks.quote(result.stdout))
      return Checks.passed('a real Codex turn reached completed with its output posted', Checks.quote(result.stdout, 6))
    }),
}
