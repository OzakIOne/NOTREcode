import { Host } from '@maocode/host'
import { Effect } from 'effect'
import { type Check, Checks } from '../check.ts'
import { Commands } from '../command.ts'

/**
 * plans/17 DC6: "a two-step task in a thread with one reference attached, asserting a `todos.write` call and a read
 * under the reference path". `test/reference-task.system.test.ts` asserts both on the real CLI with a scripted model,
 * which decides the turns; this runs the same commands with a live model and reads the turn's own operation journal
 * (`--output-format stream-json`), so the plan and the read are the model's decisions.
 */
export const agentPlanSmokeScript = 'plugins/agent-plan/test/smoke.ts'

export const agentPlanReferences: Check = {
  id: 'agents/plan-and-references',
  title: 'A live model plans with todos_write and reads the reference attached to its thread',
  cost: 'tokens',
  ledger: 'DC6',
  requires: { env: ['DEEPSEEK_API_KEY'], note: 'needs a real DEEPSEEK_API_KEY (one turn on deepseek/deepseek-flash)' },
  run: context =>
    Effect.gen(function* () {
      const workspace = yield* Commands.tempDirectory('maocode-verify-agent-plan-')
      const result = yield* Commands.run({
        command: (yield* Host).execPath,
        args: [agentPlanSmokeScript],
        cwd: context.repoRoot,
        env: { NOTRECODE_SMOKE_AGENT_PLAN: '1', NOTRECODE_SMOKE_WORKSPACE: workspace },
        timeoutMs: 300_000,
      })
      yield* Checks.requireThat(
        result.exitCode === 0,
        `the agent-plan smoke exited ${result.exitCode}`,
        `${Checks.tail(result.stdout, result.stderr)}\n→ run: NOTRECODE_SMOKE_AGENT_PLAN=1 node ${agentPlanSmokeScript}`,
      )
      yield* Checks.requireThat(result.stdout.includes('"state": "completed"'), 'the turn did not reach completed', Checks.quote(result.stdout, 12))
      yield* Checks.requireThat(
        result.stdout.includes('"planned": true'),
        'the model never called todos_write: it answered without recording a plan',
        Checks.quote(result.stdout, 12),
      )
      yield* Checks.requireThat(
        result.stdout.includes('"readReference": true'),
        'the model never read a path under the attached reference (ref/): it answered without following the note',
        Checks.quote(result.stdout, 12),
      )
      return Checks.passed('a live model recorded a plan with todos_write and read the note under ref/', Checks.quote(result.stdout, 8))
    }),
}
