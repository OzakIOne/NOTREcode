import { assert, describe, it } from '@effect/vitest'
import { threadsCreate } from '@notrecode/threads/contracts'
import { Effect, FileSystem } from 'effect'
import { workspacesCreate } from '../src/contracts.ts'
import { vcsLog, vcsUndo } from '../src/vcs-contracts.ts'
import { autoWorkspaceKernel, initRepo, services } from './harness.ts'

/**
 * A thread whose workspace folder was removed: the graph reads the thread's project instead of failing on a folder that is
 * no repository (owner ask00050), says which folder is gone, and never lets a write land in the project's checkout.
 */

const removedWorkspace = Effect.gen(function* () {
  const { root } = yield* initRepo
  const kernel = yield* autoWorkspaceKernel()
  const fs = yield* FileSystem.FileSystem
  const thread = yield* kernel.invoke(threadsCreate, { title: 'Removed workspace', project: root })
  const workspace = yield* kernel.invoke(workspacesCreate, { thread: thread.id })
  yield* fs.remove(workspace.path, { recursive: true, force: true })

  return { fs, kernel, root, thread: thread.id, workspace }
})

describe('vcs history of a thread whose workspace folder was removed', () => {
  it.live(
    'vcs.log answers from the project and names the removed folder',
    () =>
      Effect.gen(function* () {
        const { fs, kernel, root, thread, workspace } = yield* removedWorkspace
        const log = yield* kernel.invoke(vcsLog, { thread })

        assert.strictEqual(log.root, yield* fs.realPath(root), "the graph is the project's")
        assert.strictEqual(log.workspaceRemoved, workspace.path, 'the answer names the folder that is gone')
        assert.isAbove(log.revisions.length, 0, 'the project lists its revisions')
        assert.isTrue(
          log.revisions.some(revision => revision.bookmarks.some(ref => ref.name === 'main')),
          'the project holds main',
        )
      }).pipe(Effect.scoped, Effect.provide(services)),
    60_000,
  )

  it.live(
    'a write refuses instead of running in the project checkout',
    () =>
      Effect.gen(function* () {
        const { kernel, thread, workspace } = yield* removedWorkspace
        const refused = yield* kernel.invoke(vcsUndo, { thread }).pipe(Effect.flip)

        assert.strictEqual(refused._tag, 'VcsWorkspaceRemoved')
        assert.include(refused.message, workspace.path, 'the refusal names the removed folder')
        assert.include(refused.hint, 'workspace', 'the refusal names the way back')
      }).pipe(Effect.scoped, Effect.provide(services)),
    60_000,
  )
})
