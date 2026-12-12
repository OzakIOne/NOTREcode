import { Host } from '@maocode/host'
import { Effect } from 'effect'
import { type Check, Checks } from '../check.ts'
import { Commands } from '../command.ts'

/**
 * `plugins/handoff/README.md` Design 7: a `summarize` handoff writes the deterministic brief as the first message of the
 * new thread, "so an external runtime reads it as its prompt like any first message". That is proven against the fake
 * CLI in `test/external.system.test.ts`; HF1 asks for the real `claude`. The token the source thread carries is random,
 * so a brief built from the wrong thread, or from a summary, cannot name it by accident.
 */
export const handoffSmokeScript = 'plugins/handoff/test/smoke.ts'

export const handoffExternalCli: Check = {
  id: 'handoff/external-cli',
  title: 'A summarize handoff to the real Claude Code CLI reaches it as the prompt',
  cost: 'tokens',
  ledger: 'HF1',
  requires: { binaries: ['claude'], note: 'needs the Claude Code CLI, signed in (one cheap turn for the subscription)' },
  run: context =>
    Effect.gen(function* () {
      const workspace = yield* Commands.tempDirectory('maocode-verify-handoff-')
      const result = yield* Commands.run({
        command: (yield* Host).execPath,
        args: [handoffSmokeScript],
        cwd: context.repoRoot,
        env: { NOTRECODE_SMOKE_HANDOFF: '1', NOTRECODE_SMOKE_WORKSPACE: workspace },
        timeoutMs: 240_000,
      })
      yield* Checks.requireThat(
        result.exitCode === 0,
        `the handoff smoke exited ${result.exitCode}`,
        `${Checks.tail(result.stdout, result.stderr)}\n→ run: NOTRECODE_SMOKE_HANDOFF=1 node ${handoffSmokeScript}`,
      )
      yield* Checks.requireThat(result.stdout.includes('"state": "completed"'), 'the Claude Code turn did not reach completed', Checks.quote(result.stdout, 12))
      yield* Checks.requireThat(
        result.stdout.includes('"namesToken": true'),
        'Claude Code answered without naming the token the source thread carried: the brief did not reach its prompt',
        Checks.quote(result.stdout, 12),
      )
      return Checks.passed('the real Claude Code CLI answered with the benchmark token its summarize brief carried', Checks.quote(result.stdout, 8))
    }),
}
