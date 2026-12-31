import { assert, describe, it } from '@effect/vitest'
import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import { temporaryDatabase } from '@notrecode/storage-test/database'
import { contribute } from '@notrecode/kernel/contribution'
import { definePlugin } from '@notrecode/kernel/plugin'
import { threadsCreate, threadsGet } from '@notrecode/threads/contracts'
import { threadsPlugin } from '@notrecode/threads'
import { Effect } from 'effect'
import { workspacesList } from '../src/contracts.ts'
import { workspaceLabels } from '../src/workspace-labels.ts'

/**
 * The VCS graph names a workspace a thread owns by its thread's title, read through `threads.titles` so the graph never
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

  it.effect('a workspace made ahead takes the title of the thread its record names, and keeps its name while it waits', () =>
    Effect.gen(function* () {
      const threadOf = new Map<string, string>()
      const records = definePlugin({
        id: 'workspace-records',
        version: '1.0.0',
        operations: [workspacesList],
        setup: Effect.succeed([
          contribute(workspacesList).impl({
            name: 'base',
            run: () =>
              Effect.succeed(
                [...threadOf].map(([name, thread]) => ({
                  name,
                  thread,
                  project: '/p',
                  path: `/p-threads/${name}`,
                  base: 'main',
                  vcs: 'jj' as const,
                  createdAt: 0,
                  repos: [],
                })),
              ),
          }),
        ]),
      })
      const kernel = yield* makeKernelWithBus([threadsPlugin, records])
      const thread = yield* kernel.invoke(threadsCreate, { title: 'Fix the graph chips' })
      threadOf.set('thread-pool-1a2b3c4d', thread.id)

      const labels = yield* workspaceLabels({ kernel, names: ['thread-pool-1a2b3c4d', 'thread-pool-5e6f7a8b'] })

      assert.deepStrictEqual(labels.get('thread-pool-1a2b3c4d'), { name: 'thread-pool-1a2b3c4d', label: 'Fix the graph chips', thread: thread.id })
      assert.deepStrictEqual(labels.get('thread-pool-5e6f7a8b'), { name: 'thread-pool-5e6f7a8b', label: 'thread-pool-5e6f7a8b', thread: null })
    }).pipe(Effect.provide(database)),
  )

  // 2026-12-23: a repository with a hundred thread workspaces cost every graph read a hundred `threads.get`, one by one.
  it.effect('names more workspaces than one read takes without a read per thread', () =>
    Effect.gen(function* () {
      const asked: Array<string> = []
      const counting = definePlugin({
        id: 'counted-reads',
        version: '1.0.0',
        setup: Effect.succeed([
          contribute(threadsGet).around({
            name: 'counted-reads',
            band: 'outermost',
            wrap: next => input =>
              Effect.suspend(() => {
                asked.push(input.thread)
                return next(input)
              }),
          }),
        ]),
      })
      const kernel = yield* makeKernelWithBus([threadsPlugin, counting])
      const threads = yield* Effect.forEach(
        Array.from({ length: 101 }, (_, index) => `Work ${index}`),
        title => kernel.invoke(threadsCreate, { title }),
      )
      asked.length = 0

      const labels = yield* workspaceLabels({ kernel, names: threads.map(thread => `thread-${thread.id}`) })

      assert.deepStrictEqual(
        [...labels.values()],
        threads.map(thread => ({ name: `thread-${thread.id}`, label: thread.title, thread: thread.id })),
      )
      assert.deepStrictEqual(asked, [])
    }).pipe(Effect.provide(database)),
  )
})
