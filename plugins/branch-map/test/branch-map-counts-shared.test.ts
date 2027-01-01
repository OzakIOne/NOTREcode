import { contribute } from '@notrecode/kernel/contribution'
import { makeKernel } from '@notrecode/kernel/kernel'
import { definePlugin } from '@notrecode/kernel/plugin'
import { whenLoaded } from '@notrecode/kernel/when-loaded'
import { vcsLog, workspacesGet } from '@notrecode/workspace/contracts'
import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { TestClock } from 'effect/testing'
import { branchMapCounts } from '../src/contracts.ts'
import { branchMapPlugin } from '../src/index.ts'

/**
 * The counts describe the repository, not a thread: `vcs.log` reads every workspace's branch of it, and `countsOf` filters
 * none of them by the thread that asked. So two threads whose folders are workspaces of one repository have one answer
 * between them, and the second must not read the repository again.
 *
 * This fixture stands in for the workspace plugin (`workspaces.get` names the project a thread's workspace branched) and
 * for `vcs.log` (each read answers the folder it was asked for, so an answer says which thread's read filled it).
 */

const hour = 3_600_000
const now = 400 * hour

type LogOutput = typeof vcsLog.output.Type
type Revision = LogOutput['revisions'][number]

const graph = { lane: 0, color: 0, laneCount: 1, incoming: [], passing: [], outgoing: [] }

/** The folder a call reads: the folder it named, else the thread's workspace in the repository's `-threads` folder. */
const folderOf = (input: { readonly root?: string | undefined; readonly thread?: string | undefined }) =>
  input.root ?? (input.thread === undefined ? '/repo' : `/repo-threads/${input.thread}`)

const revision = (commitId: string, parent: string, hours: number, fields: Partial<Revision> = {}): Revision => ({
  changeId: `change-${commitId}`,
  shortId: commitId.slice(0, 4),
  uniquePrefix: commitId.slice(0, 2),
  commitId,
  description: `feat: ${commitId}`,
  empty: false,
  author: 'agent',
  timestamp: hours * hour,
  parents: [parent],
  bookmarks: [],
  tags: [],
  workspaces: [],
  workingCopy: false,
  conflict: false,
  immutable: false,
  graph,
  ...fields,
})

const log = (input: typeof vcsLog.input.Type): LogOutput => ({
  root: folderOf(input),
  vcs: 'jj',
  revset: input.revset ?? 'work',
  truncated: false,
  landmarks: [{ id: 'trunk', label: 'main', changeId: 'change-aa01' }],
  checkout: { kind: 'workspace', name: `thread-${input.thread ?? ''}`, repository: '/repo' },
  workspaceRemoved: null,
  // Two threads' workspaces of the one repository, each holding a revision above main.
  revisions:
    input.revset === undefined
      ? [
          revision('aa01', 'root', 300, { immutable: true, bookmarks: [{ name: 'main', remote: null }] }),
          revision('ab01', 'aa01', 390, { workspaces: [{ name: 'thread-t-twin-a', label: 'First twin', thread: 't-twin-a' }] }),
          revision('ac01', 'aa01', 395, { workspaces: [{ name: 'thread-t-twin-b', label: 'Second twin', thread: 't-twin-b' }] }),
        ]
      : [],
})

/** The two threads of one repository, as the workspace plugin records them: one project, two workspace folders. */
const workspace = (thread: string) => ({
  thread,
  project: '/repo',
  name: `thread-${thread}`,
  path: `/repo-threads/${thread}`,
  base: 'main',
  vcs: 'jj' as const,
  createdAt: now,
  repos: [],
})

/** The owners of the two reads; every `vcs.log` input it answered is kept, so a read can be told from another. */
const ownersPlugin = (options: { readonly asked: Array<typeof vcsLog.input.Type> }) =>
  definePlugin({
    id: 'branch-map-counts-owners',
    version: '1.0.0',
    operations: [vcsLog, workspacesGet],
    setup: Effect.sync(() => [
      whenLoaded(
        contribute(vcsLog).impl({
          name: 'fixture',
          run: input =>
            Effect.sync(() => {
              options.asked.push(input)
              return log(input)
            }),
        }),
      ),
      whenLoaded(
        contribute(workspacesGet).impl({
          name: 'fixture',
          run: input =>
            input.thread === 't-twin-a' || input.thread === 't-twin-b'
              ? Effect.succeed(workspace(input.thread))
              : Effect.die(new Error(`no workspace for ${input.thread}`)),
        }),
      ),
    ]),
  })

/** The reads of the map itself, which is the one read the card's counts pay for. */
const workReads = (asked: ReadonlyArray<typeof vcsLog.input.Type>) => asked.filter(input => input.revset === undefined).length

describe('branchMap.counts', () => {
  // 2026-12-27: each thread's folder was its own cache key, so every opened thread of one repository read it again.
  it.effect('answers two threads whose folders are workspaces of one repository from one read', () =>
    Effect.gen(function* () {
      const asked: Array<typeof vcsLog.input.Type> = []
      yield* TestClock.setTime(now)
      const kernel = yield* makeKernel([ownersPlugin({ asked }), branchMapPlugin()])

      const first = yield* kernel.invoke(branchMapCounts, { thread: 't-twin-a' })
      assert.strictEqual(workReads(asked), 1)
      const second = yield* kernel.invoke(branchMapCounts, { thread: 't-twin-b' })

      assert.strictEqual(workReads(asked), 1, 'the second thread answers from the first thread of its repository')
      assert.deepStrictEqual(second, first)
      assert.strictEqual(second.root, folderOf({ thread: 't-twin-a' }), "the answer is the read that filled it, another workspace of the repository")
      // Both threads' branches are counted, whatever thread asked: nothing in the answer is per thread.
      assert.strictEqual(second.parked, 2)
    }),
  )

  it.effect('reads again for a thread of another repository', () =>
    Effect.gen(function* () {
      const asked: Array<typeof vcsLog.input.Type> = []
      yield* TestClock.setTime(now)
      const kernel = yield* makeKernel([ownersPlugin({ asked }), branchMapPlugin()])

      yield* kernel.invoke(branchMapCounts, { thread: 't-twin-a' })
      // A folder named outright is not the workspace record of these threads: it keeps its own key rather than the
      // repository's answer, which would be another repository's branches.
      yield* kernel.invoke(branchMapCounts, { root: '/elsewhere' }).pipe(Effect.exit)
      assert.strictEqual(workReads(asked), 2)
    }),
  )
})
