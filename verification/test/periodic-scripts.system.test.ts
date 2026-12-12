import * as NodeServices from '@effect/platform-node/NodeServices'
import { describe, expect, it } from '@effect/vitest'
import { Host } from '@maocode/host'
import { Effect, FileSystem, Path, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { claudeTurnScript, warmNoOrphansScript } from '../src/checks/clis.ts'

/**
 * A periodic check that spawns a script nobody moved with it is dead weight: it still lists, still skips on the same
 * missing requirement, and fails only on the machine that has the requirement (C3's `agent-runtimes/claude-turn` spent
 * a subscription on `plugins/agent-runtimes/smoke.ts`, which had moved to `test/`). These prove the script each check
 * spawns exists and boots, without the CLI or the token the check itself needs.
 */
describe('the scripts the periodic checks spawn', () => {
  it.effect(
    '`agent-runtimes/claude-turn` and `agent-runtimes/codex-turn` point at a script that exists and skips without its opt-in',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
        const root = path.resolve(import.meta.dirname, '..', '..')
        const script = path.join(root, claudeTurnScript)
        expect(yield* fs.exists(script), `${claudeTurnScript} is the path both turn checks spawn`).toBe(true)
        // The script skips unless it is opted in: no `claude` or `codex` on PATH and no byte of the subscription spent.
        const handle = yield* spawner.spawn(
          ChildProcess.make((yield* Host).execPath, [script], {
            cwd: root,
            env: { NOTRECODE_SMOKE_CLAUDE: '', NOTRECODE_SMOKE_CODEX: '' },
            extendEnv: true,
            stdin: 'ignore',
          }),
        )
        const [code, stdout, stderr] = yield* Effect.all(
          [handle.exitCode, Stream.mkString(Stream.decodeText(handle.stdout)), Stream.mkString(Stream.decodeText(handle.stderr))],
          { concurrency: 'unbounded' },
        )
        expect(`${stdout}${stderr}`).toContain('Skipped: set NOTRECODE_SMOKE_CLAUDE=1')
        expect(`${stdout}${stderr}`).toContain('Skipped: set NOTRECODE_SMOKE_CODEX=1')
        expect(Number(code)).toBe(0)
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // Justified: one Node process importing the agent loop, the runtime and this plugin's turns.
    20_000,
  )

  it.effect('`agent-runtimes/no-orphans` points at a script that exists and skips without its opt-in', () =>
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const path = yield* Path.Path
      const root = path.resolve(import.meta.dirname, '..', '..')
      const handle = yield* spawner.spawn(
        ChildProcess.make('bash', [warmNoOrphansScript], { cwd: root, env: { NOTRECODE_SMOKE_CLAUDE: '' }, extendEnv: true, stdin: 'ignore' }),
      )
      const [code, stdout] = yield* Effect.all([handle.exitCode, Stream.mkString(Stream.decodeText(handle.stdout))], { concurrency: 'unbounded' })
      expect(stdout).toContain('Skipped: set NOTRECODE_SMOKE_CLAUDE=1')
      expect(Number(code)).toBe(0)
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
