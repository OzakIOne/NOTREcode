import { assert, describe, it } from '@effect/vitest'
import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import { temporaryDatabase } from '@notrecode/kernel-test/database'
import { threadsCreate } from '@notrecode/threads/contracts'
import { threadsPlugin } from '@notrecode/threads'
import { Effect } from 'effect'
import { workspaceLabels } from '../src/workspace-labels.ts'

/**
 * The VCS graph names a workspace a thread owns by its thread's title, read through `threads.get` so the graph never
 * imports the threads plugin's logic: a `thread-<id>` workspace gets the thread's title, an id prefix resolves to the
 * same thread, and a name no thread matches falls back to a short id with the whole workspace name kept for its tooltip.
 */

const database = temporaryDatabase('workspace-labels.db')

describe('workspace labels', () => {
  it.effect('a thread workspace shows its title, resolves an id prefix, and falls back to a short id when no thread matches', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([threadsPlugin])
      const thread = yield* kernel.invoke(threadsCreate, { title: 'Fix the graph chips' })
      const prefix = thread.id.slice(0, 8)
      const gone = '4fbbaf05-6a1c-4d3e-9f2b-1c3d5e7f9a0b'

      const labels = yield* workspaceLabels({ kernel, names: [`thread-${thread.id}`, `thread-${prefix}`, 'default', `thread-${gone}`] })

      assert.deepStrictEqual(labels.get(`thread-${thread.id}`), {
        name: `thread-${thread.id}`,
        label: 'Fix the graph chips',
        thread: thread.id,
      })
      assert.strictEqual(labels.get(`thread-${prefix}`)?.label, 'Fix the graph chips', 'a unique id prefix names the same thread')
      assert.deepStrictEqual(labels.get('default'), { name: 'default', label: 'default', thread: null }, 'a workspace no thread owns keeps its name')
      assert.deepStrictEqual(
        labels.get(`thread-${gone}`),
        { name: `thread-${gone}`, label: '4fbbaf05', thread: null },
        'a thread that is gone leaves a short id, never the long raw name',
      )
    }).pipe(Effect.provide(database)),
  )
})
