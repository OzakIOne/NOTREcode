import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { agentContext, agentRun } from '@notrecode/agent-loop'
import { Host } from '@notrecode/host'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { runsGet, runsResume } from '@notrecode/runs'
import { WallClock } from '@notrecode/runtime-contracts/wall-clock'
import { Effect, FileSystem } from 'effect'
import { KeeperTurns } from '../src/keeper/turns.ts'
import { accountIn, keeperOf, scratch, session, threadWith } from './harness.ts'

describe('a codex exec turn across a serve handover', () => {
  it.live(
    'the next server reads the size of its requests where the first one started it',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const host = yield* Host
        const fs = yield* FileSystem.FileSystem
        const runId = WallClock.randomId()
        const gate = `${dirs.workspace}/gate`
        const options = {
          ...dirs,
          mode: 'codex',
          keepers: true,
          plugins: [
            accountIn({
              runtime: 'codex',
              account: 'codex-work',
              profileDir: `${dirs.home}/codex-work`,
              environment: profile => ({ CODEX_HOME: profile, FAKE_CLI_GATE: gate }),
            }),
          ],
        } as const
        const started = yield* session(
          options,
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const threadId = yield* threadWith('work')
            yield* kernel.invoke(agentRun, { threadId, agent: 'codex', runId })
            const record = yield* keeperOf(dirs.home, runId)
            KeeperTurns.handOver()

            return { threadId, cli: record.childPid ?? 0 }
          }).pipe(Effect.scoped),
        )
        yield* Effect.addFinalizer(() => host.signalGroup({ pid: started.cli, signal: 'SIGKILL' }).pipe(Effect.ignore))
        // The CLI answers, and writes its size, only once the first server is gone.
        yield* fs.writeFileString(gate, '')
        yield* session(
          options,
          Effect.gen(function* () {
            const kernel = yield* Kernel
            yield* kernel.invoke(runsResume, { runId })
            const run = yield* kernel.invoke(runsGet, { runId })
            assert.strictEqual(run.state, 'completed', run.reason ?? '')
            const { window } = yield* kernel.invoke(agentContext, { threadId: started.threadId, model: 'openai/gpt-5', summary: true })
            assert.deepInclude(window, { size: 258_400, used: 152_967 })
          }),
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    40_000,
  )
})
