import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@maocode/kernel'
import { fsRead, fsWrite, workspaceReadRoots } from '@maocode/tools-core/contracts'
import { Effect, FileSystem, Path } from 'effect'
import { workspacesCreate } from '../src/contracts.ts'
import { asThread, initRepo, services, workspaceKernel } from './harness.ts'

/**
 * Owner 2026-12-12: a helper saved its screenshots in its own workspace of the repository, and the thread's links to
 * them previewed only "Use a path inside <thread folder>". Reads reach the repository's other workspaces; a folder of
 * another repository, a `.env` and writes stay refused.
 */
describe('reading a file in another workspace of the same repository', () => {
  it.live(
    'reads a sibling workspace, never an unrelated folder, a .env or a write',
    () =>
      Effect.gen(function* () {
        const { root, jj } = yield* initRepo
        const kernel = yield* workspaceKernel()
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const thread = asThread('t1')
        yield* kernel.invoke(workspacesCreate, { thread: 't1', project: root }).pipe(withInvocation(thread))
        const sibling = path.join(yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-sibling-' }), 'helper')
        yield* jj.text(['workspace', 'add', sibling, '--name', 'helper'], { cwd: root })
        yield* fs.writeFileString(path.join(sibling, 'report.txt'), 'shot taken')
        yield* fs.writeFileString(path.join(sibling, '.env'), 'SECRET=1')
        const unrelated = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-unrelated-' })
        yield* fs.writeFileString(path.join(unrelated, 'other.txt'), 'not this repository')

        const roots = (yield* kernel.invoke(workspaceReadRoots, {}).pipe(withInvocation(thread))).roots
        assert.include(roots, yield* fs.realPath(sibling))
        assert.strictEqual((yield* kernel.invoke(fsRead, { path: path.join(sibling, 'report.txt') }).pipe(withInvocation(thread))).content, '1: shot taken')
        for (const target of [path.join(unrelated, 'other.txt'), path.join(sibling, '.env')]) {
          const refused = yield* Effect.flip(kernel.invoke(fsRead, { path: target }).pipe(withInvocation(thread)))
          assert.strictEqual(refused._tag, 'PathOutsideWorkspace', target)
        }
        const write = yield* Effect.flip(kernel.invoke(fsWrite, { path: path.join(sibling, 'report.txt'), content: 'changed' }).pipe(withInvocation(thread)))
        assert.strictEqual(write._tag, 'PathOutsideWorkspace')
      }).pipe(Effect.scoped, Effect.provide(services)),
    30_000,
  )
})
