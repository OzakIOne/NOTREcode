import { assert, describe, it } from '@effect/vitest'
import { agentRun } from '@notrecode/agent-loop'
import { ModelsConfig } from '@notrecode/models'
import { messagesSend, threadsCreate } from '@notrecode/threads/contracts'
import { Effect, FileSystem, Layer, Path } from 'effect'
import { workspacesCreate, workspacesList } from '../src/contracts.ts'
import { agentWorkspaceKernel, services, workspaceKernel } from './harness.ts'

/** Enough of a repository to be a project; no command runs in it, because the disk is asked first. */
const project = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = path.join(yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-disk-low-' }), 'repo')
  yield* fs.makeDirectory(path.join(root, '.jj', 'repo'), { recursive: true })

  return { fs, root }
})

describe('a new workspace on a disk that is nearly full', () => {
  it.live('is refused under 6 GB by default, says what is free, what is needed and how to free some, and makes nothing', () =>
    Effect.gen(function* () {
      const { fs, root } = yield* project
      const kernel = yield* workspaceKernel({ disk: { freeBytes: () => Effect.succeed(5_999_000_000) } })
      const refused = yield* kernel.invoke(workspacesCreate, { thread: 'low', project: root }).pipe(Effect.flip)
      assert.strictEqual(refused._tag, 'WorkspaceDiskLow')
      if (refused._tag !== 'WorkspaceDiskLow') return
      assert.include(refused.message, '5.99 GB free')
      assert.include(refused.message, 'needs 6 GB free')
      assert.include(refused.hint, '`notre leftovers list`')
      assert.isFalse(yield* fs.exists(`${root}-threads`))
      assert.deepStrictEqual(yield* kernel.invoke(workspacesList, {}), [])
    }).pipe(Effect.scoped, Effect.provide(services)),
  )

  it.live('is refused on the automatic path too, and the turn says why', () =>
    Effect.gen(function* () {
      const { fs, root } = yield* project
      const kernel = yield* agentWorkspaceKernel(root, { freeBytes: () => Effect.succeed(1_000_000_000) })
      const thread = yield* kernel.invoke(threadsCreate, { title: 'automatic', project: root })
      yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: 'Go.' }] })
      const refused = JSON.stringify(yield* kernel.invoke(agentRun, { threadId: thread.id, wait: true }).pipe(Effect.exit))
      assert.include(refused, '1.00 GB free')
      assert.include(refused, 'notre leftovers list')
      assert.notInclude(refused, 'Fix the repository')
      assert.isFalse(yield* fs.exists(`${root}-threads`))
    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(services, Layer.succeed(ModelsConfig, {})))),
  )

  it.live('goes ahead at the limit, with the limit off, and on a disk nobody can measure', () =>
    Effect.gen(function* () {
      const { root } = yield* project
      const outcomes = yield* Effect.forEach(
        [
          { freeBytes: () => Effect.succeed(6_000_000_000) },
          { minFreeGb: 0, freeBytes: () => Effect.succeed(0) },
          { freeBytes: () => Effect.fail('no answer') },
        ],
        disk => Effect.flatMap(workspaceKernel({ disk }), kernel => kernel.invoke(workspacesCreate, { thread: 'enough', project: root }).pipe(Effect.flip)),
      )
      // The folder is no real repository, so jj is what refuses it: the disk did not.
      for (const outcome of outcomes) assert.notStrictEqual(outcome._tag, 'WorkspaceDiskLow')
    }).pipe(Effect.scoped, Effect.provide(services)),
  )
})
