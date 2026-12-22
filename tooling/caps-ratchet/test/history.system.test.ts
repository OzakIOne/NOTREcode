import * as NodeServices from '@effect/platform-node/NodeServices'
import { it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { expect } from 'vitest'
import { Gates } from '../../gates/gates.ts'

it.live(
  'requires a nonempty trailer on the raising commit even if a later commit lowers the cap',
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const cwd = yield* fs.makeTempDirectoryScoped()
      const run = (command: string, args: ReadonlyArray<string>) => Gates.runCommand({ command, args, cwd, timeout: '15 seconds' })
      const jj = (args: ReadonlyArray<string>) =>
        Effect.gen(function* () {
          const result = yield* run('jj', ['--config=user.name=Ratchet Test', '--config=user.email=ratchet@example.invalid', ...args])

          expect(result.code, result.stderr).toBe(0)
          return result.stdout.trim()
        })
      const commit = (revision: string) => jj(['log', '-r', revision, '--no-graph', '-T', 'commit_id'])
      yield* jj(['git', 'init', '--colocate'])
      const directory = path.join(cwd, 'tooling/knip')
      yield* fs.makeDirectory(directory, { recursive: true })
      const file = path.join(directory, 'caps.json')
      yield* fs.writeFileString(file, '{"warnings":2}')
      yield* jj(['describe', '-m', 'baseline'])
      yield* jj(['new'])
      const base = yield* commit('@-')
      yield* fs.writeFileString(file, '{"warnings":3}')
      const checker = (tip: string) => run('node', [path.resolve(import.meta.dirname, '../main.ts'), base, tip])
      yield* jj(['describe', '-m', 'raising\n\nBudget-Raise:'])
      const blank = yield* checker(yield* commit('@'))
      expect(blank.code).toBe(1)
      expect(blank.stderr).toContain('warnings 2 → 3')
      yield* jj(['describe', '-m', 'raising\n\nBudget-Raise: retained to preserve existing coverage.'])
      expect((yield* checker(yield* commit('@'))).code).toBe(0)
      yield* jj(['describe', '-m', 'raising\n\nBudget-Raise: not a trailer here\n\nMore prose.'])
      yield* jj(['new', '-m', 'lowering\n\nBudget-Raise: this cannot excuse another commit.'])
      yield* fs.writeFileString(file, '{"warnings":2}')
      const reverted = yield* checker(yield* commit('@'))
      expect(reverted.code).toBe(1)
      expect(reverted.stderr).toContain('warnings 2 → 3')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  30_000,
)
