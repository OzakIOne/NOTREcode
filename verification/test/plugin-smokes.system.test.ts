import * as NodeServices from '@effect/platform-node/NodeServices'
import { describe, expect, it } from '@effect/vitest'
import { Host } from '@maocode/host'
import { Effect, FileSystem, Path, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { agentPlanReferences, agentPlanSmokeScript } from '../src/checks/agent-plan.ts'
import { artifactsSmokeScript, artifactsVisionLive } from '../src/checks/artifacts.ts'
import { goalsLiveRound, goalsSmokeScript } from '../src/checks/goals.ts'
import { handoffExternalCli, handoffSmokeScript } from '../src/checks/handoff.ts'

/**
 * A periodic check that spawns a script nobody moved with it is dead weight: it still lists, still skips on the same
 * missing requirement, and fails only on the machine that has the requirement — which is the machine that pays for it
 * (C3's `agent-runtimes/claude-turn` spent a subscription on a path the script had left).
 *
 * GO2, HF1, AT1 and DC6 each spawn an opt-in smoke under a plugin's `test/`. These prove every path exists and boots
 * without the key or the CLI the check needs, and without one byte of a subscription — and that each check still names
 * the row of plans/17 it closes and the requirement that keeps it from spending on a machine that cannot prove it.
 */
const smokes = [
  { check: goalsLiveRound, script: goalsSmokeScript, optIn: 'NOTRECODE_SMOKE_GOALS', ledger: 'GO2', key: 'DEEPSEEK_API_KEY' },
  { check: handoffExternalCli, script: handoffSmokeScript, optIn: 'NOTRECODE_SMOKE_HANDOFF', ledger: 'HF1', binary: 'claude' },
  { check: artifactsVisionLive, script: artifactsSmokeScript, optIn: 'NOTRECODE_SMOKE_ARTIFACTS', ledger: 'AT1', key: 'ANTHROPIC_API_KEY' },
  { check: agentPlanReferences, script: agentPlanSmokeScript, optIn: 'NOTRECODE_SMOKE_AGENT_PLAN', ledger: 'DC6', key: 'DEEPSEEK_API_KEY' },
] as const

/** Every opt-in of the four smokes, empty: an exported `NOTRECODE_SMOKE_GOALS=1` must not spend a turn either. */
const noOptIn = {
  NOTRECODE_SMOKE_GOALS: '',
  NOTRECODE_SMOKE_HANDOFF: '',
  NOTRECODE_SMOKE_ARTIFACTS: '',
  NOTRECODE_SMOKE_AGENT_PLAN: '',
}

describe('the opt-in smokes the periodic checks spawn', () => {
  it.effect(
    'each smoke exists, prints its skip line and exits 0 without its opt-in',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
        const root = path.resolve(import.meta.dirname, '..', '..')
        const node = (yield* Host).execPath
        for (const smoke of smokes) {
          // The check and the row it closes stay paired: a renamed ledger row must not leave the report pointing nowhere.
          expect(smoke.check.ledger).toBe(smoke.ledger)
          expect(smoke.check.cost).toBe('tokens')
          // A missing requirement skips with the reason, so the check names what it cannot do without.
          const requirement = 'key' in smoke ? smoke.check.requires.env : smoke.check.requires.binaries
          expect(requirement).toContain('key' in smoke ? smoke.key : smoke.binary)
          const script = path.join(root, smoke.script)
          expect(yield* fs.exists(script), `${smoke.check.id} spawns ${smoke.script}`).toBe(true)
          const handle = yield* spawner.spawn(ChildProcess.make(node, [script], { cwd: root, env: noOptIn, extendEnv: true, stdin: 'ignore' }))
          const [code, stdout, stderr] = yield* Effect.all(
            [handle.exitCode, Stream.mkString(Stream.decodeText(handle.stdout)), Stream.mkString(Stream.decodeText(handle.stderr))],
            { concurrency: 'unbounded' },
          )
          expect(`${stdout}${stderr}`).toContain(`Skipped: set ${smoke.optIn}=1`)
          expect(Number(code), `${smoke.script} exits 0 when it skips`).toBe(0)
        }
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // Justified: four cold Node processes, each importing the runtime graph it would need if it were opted in.
    60_000,
  )
})
