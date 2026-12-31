import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@notrecode/kernel/invocation'
import { leftoversPlugin } from '@notrecode/leftovers'
import { leftoversInspect, leftoversLand, leftoversList, leftoversRemove } from '@notrecode/leftovers/contracts'
import { runsPlugin } from '@notrecode/runs'
import { makeThreadsPlugin } from '@notrecode/threads'
import { threadsArchive, threadsCreate } from '@notrecode/threads/contracts'
import { threadsMark } from '@notrecode/threads/facts'
import { workspacesCreate } from '@notrecode/workspace/contracts'
import { asThread, initRepo, services, workspaceKernel } from '@notrecode/workspace-test/harness'
import { Effect, FileSystem, Option, Path, Stream } from 'effect'
import { integrationsWatch, isSettled } from '../src/contracts.ts'
import { integrationQueuePlugin } from '../src/index.ts'

// Owner 2026-12-15: threads auto-archive keeps for their unlanded work sat in the thread list with no way to act on them.
describe('leftovers kind unlanded-thread, landed through the queue', () => {
  it.live(
    'lists a settled live thread whose workspace holds unlanded revisions, never removes it, and lands it through leftovers.land',
    () =>
      Effect.gen(function* () {
        const { root, jj } = yield* initRepo
        // No settle delay, so a thread written to just now has settled already.
        const kernel = yield* workspaceKernel({
          plugins: [
            makeThreadsPlugin({ settleAfter: '0 millis' }),
            leftoversPlugin({ kinds: ['unlanded-thread', 'workspace'] }),
            runsPlugin(),
            integrationQueuePlugin(),
          ],
        })
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const started = (title: string) =>
          Effect.gen(function* () {
            const thread = yield* kernel.invoke(threadsCreate, { title, project: root })
            const workspace = yield* kernel.invoke(workspacesCreate, { thread: thread.id, project: root }).pipe(withInvocation(asThread(thread.id)))

            return { thread, workspace }
          })
        const holding = yield* started('holds work')
        yield* fs.writeFileString(path.join(holding.workspace.path, 'work.txt'), 'unlanded\n')
        yield* jj.text(['describe', '-m', 'unlanded work'], { cwd: holding.workspace.path })
        yield* started('clean')
        const archived = yield* started('archived with work')
        yield* fs.writeFileString(path.join(archived.workspace.path, 'other.txt'), 'archived\n')
        yield* jj.text(['describe', '-m', 'archived work'], { cwd: archived.workspace.path })
        yield* kernel.invoke(threadsArchive, { thread: archived.thread.id })
        // A pinned thread never settles, so it never shows, work or not.
        const pinned = yield* started('pinned with work')
        yield* fs.writeFileString(path.join(pinned.workspace.path, 'pinned.txt'), 'pinned\n')
        yield* jj.text(['describe', '-m', 'pinned work'], { cwd: pinned.workspace.path })
        yield* kernel.invoke(threadsMark, { thread: pinned.thread.id, pinned: true })

        // The settle delay is its grace: a month of `olderThanDays` still lists a settled thread.
        const listed = yield* kernel.invoke(leftoversList, { kinds: ['unlanded-thread'], olderThanDays: 30 })
        const id = `unlanded-thread:${holding.thread.id}`
        assert.deepStrictEqual(
          listed.items.map(item => [item.id, item.kind, item.title, item.removable, item.commits, item.reasons]),
          [[id, 'unlanded-thread', 'holds work', false, 1, ['unlanded']]],
          'only the settled live thread holding work: a clean one holds nothing, an archived one is a `workspace` leftover, a pinned one never settles',
        )

        const removed = yield* kernel.invoke(leftoversRemove, { ids: [id], confirm: true, olderThanDays: 0 })
        assert.isFalse(removed.outcomes[0]?.removed, 'a live thread is never removed from leftovers')
        assert.isTrue(yield* fs.exists(holding.workspace.path))
        const inspected = yield* kernel.invoke(leftoversInspect, { ids: [id], olderThanDays: 0 })
        assert.deepStrictEqual(
          inspected.details[0]?.commits.map(commit => commit.description),
          ['unlanded work'],
          'its row opens on the commits a thread copy shows',
        )

        const landed = yield* kernel.invoke(leftoversLand, { ids: [id], confirm: true, olderThanDays: 0 })
        assert.isTrue(landed.results[0]?.done, landed.results[0]?.message)
        const settled = yield* kernel.stream(integrationsWatch, { thread: holding.thread.id }).pipe(
          Stream.filter(entry => entry.thread === holding.thread.id && isSettled(entry.status)),
          Stream.runHead,
          Effect.flatMap(Option.match({ onNone: () => Effect.die('no settled integration entry'), onSome: Effect.succeed })),
        )
        assert.strictEqual(settled.status, 'landed', settled.note ?? undefined)
        assert.deepStrictEqual((yield* kernel.invoke(leftoversList, { kinds: ['unlanded-thread'], olderThanDays: 0 })).items, [], 'landed, nothing holds it')
      }).pipe(Effect.provide(services)),
    30_000,
  )
})
