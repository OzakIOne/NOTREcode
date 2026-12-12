import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { type CliResult, recordOutput, runCliIn, scratch } from './harness.ts'

/**
 * The DSH plugins ported natively (plans/22-dsh-ports.md) on the CLI channel: each built-in enabled, its generated
 * commands run, and the output recorded under apps/cli/artifacts/ with `NOTRECODE_SCREENSHOTS=1`.
 */
describe('mao policies, references, todos: native DSH ports', () => {
  it.live(
    'enable each port, then save, list, check, attach and read through the generated commands',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const dirs = yield* scratch
        const docs = path.join(dirs.root, 'docs')
        yield* fs.makeDirectory(docs)
        const mao = (...args: ReadonlyArray<string>) => runCliIn({ home: dirs.home, project: dirs.project, args })
        const record = (name: string, args: ReadonlyArray<string>, result: CliResult) =>
          recordOutput({
            name,
            command: `mao ${args.map(arg => (arg.includes(' ') || arg.startsWith('[') ? `'${arg}'` : arg)).join(' ')}`.replaceAll(dirs.root, '<tmp>'),
            text: `${result.output}${result.failure === undefined ? '' : `error: ${result.failure.message}\nhint: ${result.failure.hint}\n[exit ${result.exitCode}]\n`}`,
            replace: [[dirs.root, '<tmp>']],
          })
        const step = (name: string, ...args: ReadonlyArray<string>) =>
          Effect.gen(function* () {
            const result = yield* mao(...args)
            assert.isTrue(result.success, `${args.join(' ')}\n${result.output}${result.failure?.message ?? ''}`)
            yield* record(name, args, result)
            return result
          })

        yield* step('dsh-ports-enable', 'plugins', 'enable', 'policies')
        yield* mao('plugins', 'enable', 'references')
        yield* mao('plugins', 'enable', 'agent-plan')

        yield* step(
          'policies-save',
          'policies',
          'save',
          'no force push',
          '--tool',
          'shell.run',
          '--match',
          'push.*--force',
          '--reason',
          'rewrites shared history',
        )
        const listed = yield* step('policies-list', 'policies', 'list')
        assert.include(listed.output, 'no force push')
        const checked = yield* step('policies-check', 'policies', 'check', 'shell_run', '--arguments', '{"command":"git push --force"}')
        assert.include(checked.output, 'denied by no force push')

        yield* step('references-save', 'references', 'save', 'docs', docs)
        const attached = yield* step('references-attach', 'references', 'attach', 'docs', '--thread', 't1')
        assert.include(attached.output, 'attached to t1: docs')
        yield* step('references-list', 'references', 'list', '--thread', 't1')

        const written = yield* step(
          'todos-write',
          'todos',
          'write',
          '--thread',
          't1',
          '--todos',
          '[{"content":"Read the code","status":"completed"},{"content":"Fix the rounding bug","status":"in_progress"},{"content":"Add a test","status":"pending"}]',
        )
        assert.include(written.output, 'Step 2 of 3')
        const read = yield* step('todos-get', 'todos', 'get', '--thread', 't1')
        assert.include(read.output, '[>] Fix the rounding bug')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // Eleven commands, each booting the CLI runtime in-process with the ports' SQLite migrations.
    60_000,
  )
})
