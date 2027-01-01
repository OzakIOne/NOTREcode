import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import { withInvocation } from '@notrecode/kernel/invocation'
import { leftoversPlugin } from '@notrecode/leftovers'
import { leftoversList } from '@notrecode/leftovers/contracts'
import { threadsPlugin } from '@notrecode/threads'
import { threadsArchive, threadsCreate } from '@notrecode/threads/contracts'
import { toolsCorePlugin } from '@notrecode/tools-core'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import type { KernelShape } from '@notrecode/kernel/kernel-service'
import { workspacesCreate } from '../src/contracts.ts'
import { workspacePlugin } from '../src/index.ts'
import { asThread, executable, initRepo, jjEnvironment, publishOrigin, services } from './harness.ts'

/**
 * What the leftovers list pays to count each workspace's unlanded work (`unlandedCount`), and when it pays it.
 *
 * The count is kept under a key of the workspace's own revisions. It must change on anything the count depends on — a
 * revision above the base, the base itself, a remote bookmark that makes a revision pushed — and on nothing else: a write
 * in ANOTHER workspace of the same repository is not this workspace's business.
 */

/** A jj that writes one line per run into a file and hands over to the real one: the processes a listing starts. */
const countingJj = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const real = yield* executable('jj')
  const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-counted-jj-' })
  const runs = path.join(directory, 'runs')
  const command = path.join(directory, 'jj')
  yield* fs.writeFileString(runs, '')
  yield* fs.writeFileString(command, `#!/bin/sh\nprintf 'jj\\n' >> "${runs}"\nexec "${real}" "$@"\n`)
  yield* fs.chmod(command, 0o755)

  return {
    command,
    started: Effect.map(fs.readFileString(runs), text => text.split('\n').filter(line => line.length > 0).length),
    forget: fs.writeFileString(runs, ''),
  }
})

/** Threads, workspaces and the leftovers plugin over one scratch repository; every `jj` it runs goes through `command`. */
const kernelWith = (command: string) =>
  Effect.gen(function* () {
    const git = yield* executable('git')

    return yield* makeKernelWithBus([
      threadsPlugin,
      workspacePlugin({ command, git: { command: git }, environment: jjEnvironment }),
      toolsCorePlugin(),
      leftoversPlugin({ kinds: ['workspace'] }),
    ])
  })

/** An archived thread whose workspace holds one revision above main; the leftover the list counts. */
const archivedWorkspace = (kernel: KernelShape, jj: Effect.Success<typeof initRepo>['jj'], root: string, text: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const thread = yield* kernel.invoke(threadsCreate, { title: text, project: root })
    const workspace = yield* kernel.invoke(workspacesCreate, { thread: thread.id, project: root }).pipe(withInvocation(asThread(thread.id)))
    yield* fs.writeFileString(path.join(workspace.path, 'work.txt'), `${text}\n`)
    yield* jj.text(['describe', '-m', `${text} work`], { cwd: workspace.path })
    yield* kernel.invoke(threadsArchive, { thread: thread.id })

    return { path: workspace.path, id: `workspace:${thread.id}` }
  })

/** Another workspace of the same repository whose thread stays open, so the leftovers list never draws it. */
const openWorkspace = (kernel: KernelShape, root: string, text: string) =>
  Effect.gen(function* () {
    const thread = yield* kernel.invoke(threadsCreate, { title: text, project: root })

    return yield* kernel.invoke(workspacesCreate, { thread: thread.id, project: root }).pipe(withInvocation(asThread(thread.id)))
  })

const listing = (kernel: KernelShape) => kernel.invoke(leftoversList, { kinds: ['workspace'], olderThanDays: 0, refresh: true })
type Listed = Effect.Success<ReturnType<typeof listing>>
const commitsOf = (listed: Listed) => new Map(listed.items.map(item => [item.id, item.commits]))

describe.concurrent('the leftovers list counts unlanded work per workspace', () => {
  // Measured on 2027-01-01: thread f5a683ca read the cache key in the code.
  it.live(
    'recounts a workspace whose own revisions moved, and not one that stood still',
    () =>
      Effect.gen(function* () {
        const { root, jj } = yield* initRepo
        const counted = yield* countingJj
        const kernel = yield* kernelWith(counted.command)

        const workspaces: Array<string> = []
        for (const title of ['first', 'second', 'third']) workspaces.push((yield* archivedWorkspace(kernel, jj, root, title)).path)

        yield* counted.forget
        const first = yield* listing(kernel)
        const firstRuns = yield* counted.started
        // Nothing moved: the operation heads stand still, so nothing is counted again.
        yield* counted.forget
        const quiet = yield* listing(kernel)
        const quietRuns = yield* counted.started

        // One jj write, in the first workspace: its own revisions change, the other two stand still.
        yield* jj.text(['describe', '-m', 'rewritten in place'], { cwd: workspaces[0] ?? root })

        yield* counted.forget
        const one = yield* listing(kernel)
        const oneRuns = yield* counted.started

        // A write in each of the other two: now every workspace's own revisions moved.
        for (const folder of workspaces.slice(1)) yield* jj.text(['describe', '-m', 'rewritten too'], { cwd: folder })

        yield* counted.forget
        const every = yield* listing(kernel)
        const everyRuns = yield* counted.started

        console.log(
          `[recount] first listing: ${firstRuns} jj processes; nothing changed: ${quietRuns}; ` +
            `one write elsewhere: ${oneRuns}; a write in every workspace: ${everyRuns}`,
        )
        // The work is the same on every listing: this measures the cost, never a change of answer.
        assert.lengthOf(first.items, 3)
        assert.deepStrictEqual(commitsOf(quiet), commitsOf(first))
        assert.deepStrictEqual(commitsOf(one), commitsOf(first))
        assert.deepStrictEqual(commitsOf(every), commitsOf(first))
        // A write in one workspace is not a count of the others (2027-01-01: one listing recounted all three after one
        // write, 18 processes against 3 for the workspace that stood still, so the two answered at the price of five).
        const [oneCost, everyCost] = [oneRuns - quietRuns, everyRuns - quietRuns]
        assert.isBelow(oneCost, everyCost * 0.75, `one workspace's write cost ${String(oneCost)} jj processes of a count that every workspace's write costs (${String(everyCost)})`)
      }).pipe(Effect.provide(services)),
    60_000,
  )

  // 2027-01-01: `jj git push` moves neither `@` nor the base, so a key of those stood while `jjUnpushed` dropped the work.
  it.live(
    'counts a revision as landed when a bookmark on it is pushed, with no new revision',
    () =>
      Effect.gen(function* () {
        const repo = yield* initRepo
        const counted = yield* countingJj
        yield* publishOrigin(repo)
        const kernel = yield* kernelWith(counted.command)
        const workspace = yield* archivedWorkspace(kernel, repo.jj, repo.root, 'pushed work')

        const listed = yield* listing(kernel)
        assert.deepStrictEqual(commitsOf(listed), new Map([[workspace.id, 1]]), 'one revision main does not hold')

        // The push runs in the workspace itself: `@` and `main` stay where they are, only a remote bookmark moves.
        yield* repo.jj.text(['bookmark', 'create', 'l-pushed', '-r', '@'], { cwd: workspace.path })
        yield* repo.jj.text(['git', 'push', '--bookmark', 'l-pushed'], { cwd: workspace.path })

        const after = yield* listing(kernel)
        assert.deepStrictEqual(commitsOf(after), new Map([[workspace.id, 0]]), 'the revision a remote bookmark reaches is pushed, not unlanded')
      }).pipe(Effect.provide(services)),
    60_000,
  )

  // 2027-01-01: `jjUnpushed` drops every revision under a remote bookmark, not only the one a bookmark names.
  it.live(
    'counts a revision pushed by a workspace stacked on it, and counts it again when that bookmark is deleted',
    () =>
      Effect.gen(function* () {
        const repo = yield* initRepo
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const counted = yield* countingJj
        yield* publishOrigin(repo)
        const kernel = yield* kernelWith(counted.command)
        const under = yield* archivedWorkspace(kernel, repo.jj, repo.root, 'under')

        assert.deepStrictEqual(commitsOf(yield* listing(kernel)), new Map([[under.id, 1]]), 'one revision main does not hold')

        // A second workspace of the repository keeps its own revision on top of that one and pushes that tip: the bookmark
        // names its revision, and the one below it is under the same remote bookmark.
        const stacked = yield* openWorkspace(kernel, repo.root, 'stacking')
        const tip = yield* repo.jj.text(['log', '--no-graph', '-r', '@', '-T', 'commit_id'], { cwd: under.path })
        yield* repo.jj.text(['new', tip.trim()], { cwd: stacked.path })
        yield* fs.writeFileString(path.join(stacked.path, 'stacked.txt'), 'stacked\n')
        yield* repo.jj.text(['describe', '-m', 'stacked work'], { cwd: stacked.path })
        yield* repo.jj.text(['bookmark', 'create', 'l-stacked', '-r', '@'], { cwd: stacked.path })
        yield* repo.jj.text(['git', 'push', '--bookmark', 'l-stacked'], { cwd: stacked.path })
        assert.deepStrictEqual(
          commitsOf(yield* listing(kernel)),
          new Map([[under.id, 0]]),
          "the first workspace's revision stands under that remote bookmark",
        )

        // The bookmark goes, locally and on the remote: no remote holds that work any more.
        yield* repo.jj.text(['bookmark', 'delete', 'l-stacked'], { cwd: stacked.path })
        yield* repo.jj.text(['git', 'push', '--deleted'], { cwd: stacked.path })
        assert.deepStrictEqual(
          commitsOf(yield* listing(kernel)),
          new Map([[under.id, 1]]),
          'a work nobody pushed holds its own revisions again',
        )
      }).pipe(Effect.provide(services)),
    60_000,
  )
})
