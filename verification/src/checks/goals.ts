import { Host } from '@maocode/host'
import { Effect } from 'effect'
import { type Check, Checks } from '../check.ts'
import { Commands } from '../command.ts'

/**
 * `plugins/goals/README.md` "Agent tools": "the round prompt tells it to load them with `tools_search …` when they are not
 * loaded". Proven with a scripted model only (`test/goals.test.ts` decides the turns), so plans/17 GO2 keeps asking
 * whether a real model reads that prompt: it loads the goal tools, then completes the goal with evidence, in a two-round
 * goal (its own round budget is the cap).
 */
export const goalsSmokeScript = 'plugins/goals/test/smoke.ts'

export const goalsLiveRound: Check = {
  id: 'goals/live-round',
  title: 'A live model reads the goal round prompt, loads the goal tools and completes with evidence',
  cost: 'tokens',
  ledger: 'GO2',
  requires: { env: ['DEEPSEEK_API_KEY'], note: 'needs a real DEEPSEEK_API_KEY (two goal rounds on deepseek/deepseek-flash)' },
  run: context =>
    Effect.gen(function* () {
      const result = yield* Commands.run({
        command: (yield* Host).execPath,
        args: [goalsSmokeScript],
        cwd: context.repoRoot,
        env: { NOTRECODE_SMOKE_GOALS: '1' },
        timeoutMs: 300_000,
      })
      yield* Checks.requireThat(
        result.exitCode === 0,
        `the goals smoke exited ${result.exitCode}`,
        `${Checks.tail(result.stdout, result.stderr)}\n→ run: NOTRECODE_SMOKE_GOALS=1 node ${goalsSmokeScript}`,
      )
      yield* Checks.requireThat(
        result.stdout.includes('"phase": "complete"'),
        'the goal never completed: the model did not call goals_complete with evidence inside its rounds',
        Checks.quote(result.stdout, 12),
      )
      yield* Checks.requireThat(
        result.stdout.includes('"toolsSearch": 1'),
        'the round asked for one tools_search and the turn made another number of them',
        Checks.quote(result.stdout, 12),
      )
      return Checks.passed('a live model loaded the goal tools with one tools_search and completed the goal with evidence', Checks.quote(result.stdout, 8))
    }),
}
