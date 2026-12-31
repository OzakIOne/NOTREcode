import { assert, describe, it } from '@effect/vitest'
import { Deferred, Effect, Fiber, FileSystem, Layer, Path, Tracer } from 'effect'
import { ChildProcessSpawner } from 'effect/process'
import { vcsDiff, vcsLog, vcsShow } from '../src/vcs-contracts.ts'
import { workspacesBranch, workspacesChanges, workspacesCreate, workspacesStartOptions, workspacesStatus } from '../src/contracts.ts'
import type { Jj } from '../src/jj.ts'
import { executable, initRepo, services, workspaceKernel } from './harness.ts'

/**
 * Which `jj` reads take a working-copy snapshot, counted in a repository's operation log. The rule (owner, 2026-12-07): a
 * read that does not need the working copy as it is on disk takes `--ignore-working-copy`; a read that must see the edits
 * keeps the snapshot, and a request with several of those records the working copy once.
 *
 * A snapshot writes an operation only when there is something to record, so every measurement below dirties the working
 * copy first: that is the case the owner measured (each row's read wrote its own operation, serialized on the repository
 * lock, and the Workspaces panel took 5.9 s; 0.44 s with `--ignore-working-copy`).
 *
 * The counter runs `jj op log --ignore-working-copy` itself. A counting read that snapshotted would record the very
 * operation the read under test then skips, and every assertion below would read zero.
 */
const operationCount = (jj: Jj, cwd: string) =>
  Effect.map(
    jj.text(['op', 'log', '--no-graph', '-T', 'id ++ "\\n"'], { cwd, ignoreWorkingCopy: true }),
    output => output.split('\n').filter(line => line.trim().length > 0).length,
  )

/** How many operations one effect wrote, and what it answered. */
const operationsWritten = <A, E>(jj: Jj, cwd: string, effect: Effect.Effect<A, E>) =>
  Effect.gen(function* () {
    const before = yield* operationCount(jj, cwd)
    const value = yield* effect
    const after = yield* operationCount(jj, cwd)

    return { written: after - before, value }
  })

/** The real spawner, counting the processes it starts: what a read costs in `jj` and `git` commands. */
const countingSpawner = (counter: { count: number }) =>
  Layer.effect(
    ChildProcessSpawner.ChildProcessSpawner,
    Effect.map(ChildProcessSpawner.ChildProcessSpawner, spawner =>
      ChildProcessSpawner.make(command => {
        counter.count += 1
        return spawner.spawn(command)
      }),
    ),
  )

/** The real spawner, keeping the arguments of every command it starts. */
const commandsSpawner = (commands: Array<ReadonlyArray<string>>) =>
  Layer.effect(
    ChildProcessSpawner.ChildProcessSpawner,
    Effect.map(ChildProcessSpawner.ChildProcessSpawner, spawner =>
      ChildProcessSpawner.make(command => {
        if (command._tag === 'StandardCommand') commands.push(command.args.map(String))
        return spawner.spawn(command)
      }),
    ),
  )

/** The real spawner, keeping whether each `jj log` it starts skips the working copy, in order. */
const loggingSpawner = (skipped: Array<boolean>) =>
  Layer.effect(
    ChildProcessSpawner.ChildProcessSpawner,
    Effect.map(ChildProcessSpawner.ChildProcessSpawner, spawner =>
      ChildProcessSpawner.make(command => {
        if (command._tag === 'StandardCommand' && command.args.includes('log')) skipped.push(command.args.includes('--ignore-working-copy'))
        return spawner.spawn(command)
      }),
    ),
  )

const makeJjThatSleepsOnBookmarkList = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const jj = yield* executable('jj')
  const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-slow-branch-' })
  const command = path.join(directory, 'jj')
  yield* fs.writeFileString(
    command,
    String.raw`#!/bin/sh
case " $* " in
  *" bookmark list "*) exec sleep 60 ;;
  *) exec "${jj}" "$@" ;;
esac
`,
  )
  yield* fs.chmod(command, 0o755)

  return command
})

describe('jj reads', () => {
  it.live('a recorded graph starts the trunk titles while reading the revisions', () =>
    Effect.gen(function* () {
      const { root } = yield* initRepo
      const kernel = yield* workspaceKernel()
      const spans: Array<Tracer.NativeSpan> = []
      const tracer = Tracer.make({
        span: options => {
          const span = new Tracer.NativeSpan(options)
          if (span.name === 'jj base titles' || span.name === 'vcs log jj') {
            if (spans.some(other => other.status._tag === 'Started')) overlap = true
            spans.push(span)
          }
          return span
        },
      })
      let overlap = false
      yield* kernel.invoke(vcsLog, { root, recordedOnly: true }).pipe(Effect.provideService(Tracer.Tracer, tracer))
      assert.isTrue(overlap, 'the two independent reads start before either ends')
    }).pipe(Effect.provide(services)),
  )

  it.live(
    'vcs.log records the working copy with its first command only, also when it reads again past the landed copies',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const { root, jj } = yield* initRepo
        const skipped: Array<boolean> = []
        const kernel = yield* workspaceKernel().pipe(Effect.provide(loggingSpawner(skipped)))
        // The same change twice: on a bookmark, and landed on main under a new commit id.
        yield* jj.text(['new', 'main', '-m', 'alone'], { cwd: root })
        yield* fs.writeFileString(path.join(root, 'alone.txt'), 'alone\n')
        yield* jj.text(['bookmark', 'create', 'alone', '-r', '@'], { cwd: root })
        yield* jj.text(['new', 'main', '-m', 'alone'], { cwd: root })
        yield* fs.writeFileString(path.join(root, 'alone.txt'), 'alone\n')
        yield* jj.text(['bookmark', 'set', 'main', '-r', '@'], { cwd: root })
        yield* jj.text(['new', 'main'], { cwd: root })
        yield* fs.writeFileString(path.join(root, 'edit.txt'), 'edit\n')

        // The copy, main's head and the working copy are one more than the limit; without the copy they fit, so it reads on.
        const read = yield* kernel.invoke(vcsLog, { root, limit: 2 })
        assert.lengthOf(read.revisions, 2)
        assert.isFalse(read.revisions.find(revision => revision.workingCopy)?.empty, 'the edit no command had recorded shows')
        assert.deepStrictEqual(skipped.slice(0, 1), [false], 'the first command records it')
        assert.notInclude(skipped.slice(1), false, 'and no later one takes the lock')
      }).pipe(Effect.provide(services)),
    30_000,
  )

  it.live(
    'workspaces.branch answers the parent bookmark with one command that ignores the working copy, like workspaces.changes',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const { root, jj } = yield* initRepo
        const commands: Array<ReadonlyArray<string>> = []
        const kernel = yield* workspaceKernel().pipe(Effect.provide(commandsSpawner(commands)))
        const workspace = yield* kernel.invoke(workspacesCreate, { thread: 'b1', project: root })
        yield* fs.writeFileString(path.join(workspace.path, 'a.txt'), 'a\n')
        yield* jj.text(['new'], { cwd: workspace.path })
        yield* jj.text(['bookmark', 'create', 'topic', '-r', '@-'], { cwd: workspace.path })
        commands.length = 0

        const answer = yield* kernel.invoke(workspacesBranch, { thread: 'b1' })
        assert.strictEqual(answer.branch, 'topic')
        assert.lengthOf(commands, 1, 'one jj command answers the branch')
        const args = commands[0] ?? []
        assert.include(args, 'bookmark')
        assert.include(args, 'list')
        assert.include(args, '--ignore-working-copy')

        const changes = yield* kernel.invoke(workspacesChanges, { thread: 'b1' })
        assert.strictEqual(answer.branch, changes.branch, 'the same branch as workspaces.changes')
      }).pipe(Effect.provide(services)),
    30_000,
  )

  it.live(
    'a slow branch read is stopped when its caller leaves',
    () =>
      Effect.gen(function* () {
        const real = yield* ChildProcessSpawner.ChildProcessSpawner
        const slowCommand = yield* makeJjThatSleepsOnBookmarkList
        const captured = yield* Deferred.make<ChildProcessSpawner.ChildProcessHandle>()
        const watching = ChildProcessSpawner.make(command =>
          real
            .spawn(command)
            .pipe(
              Effect.tap(handle =>
                command._tag === 'StandardCommand' && command.command === slowCommand && command.args.includes('bookmark') && command.args.includes('list')
                  ? Deferred.succeed(captured, handle).pipe(Effect.asVoid)
                  : Effect.void,
              ),
            ),
        )
        const kernel = yield* workspaceKernel({ command: slowCommand }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, watching))
        const { root } = yield* initRepo
        yield* kernel.invoke(workspacesCreate, { thread: 'b2', project: root })

        const reading = yield* Effect.forkChild(kernel.invoke(workspacesBranch, { thread: 'b2' }))
        const handle = yield* Deferred.await(captured)
        yield* Fiber.interrupt(reading)

        assert.isFalse(yield* handle.isRunning, 'the slow jj command stopped with its caller')
      }).pipe(Effect.provide(services)),
    30_000,
  )

  it.live(
    'the Changes card of an unchanged workspace reads its revisions and nothing else, and an edit reads it all again',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const { root } = yield* initRepo
        const spawned = { count: 0 }
        const kernel = yield* workspaceKernel().pipe(Effect.provide(countingSpawner(spawned)))
        const workspace = yield* kernel.invoke(workspacesCreate, { thread: 'r1', project: root })
        yield* fs.writeFileString(path.join(workspace.path, 'a.txt'), 'a\n')

        const first = yield* kernel.invoke(workspacesChanges, { thread: 'r1' })
        assert.strictEqual(first.files, 1)

        spawned.count = 0
        const second = yield* kernel.invoke(workspacesChanges, { thread: 'r1' })
        assert.strictEqual(spawned.count, 1, 'one snapshotting read; the files and the forge come from the last card')
        assert.deepStrictEqual(second, first)

        yield* fs.writeFileString(path.join(workspace.path, 'b.txt'), 'b\n')
        const third = yield* kernel.invoke(workspacesChanges, { thread: 'r1' })
        assert.strictEqual(third.files, 2, 'the edit gave the working copy a new commit, so the files are counted again')
      }).pipe(Effect.provide(services)),
    30_000,
  )

  it.live(
    'the Changes card keeps its file count while another workspace writes, and never past an edit, a bookmark or a base of its own',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const { root, jj } = yield* initRepo
        const commands: Array<ReadonlyArray<string>> = []
        const kernel = yield* workspaceKernel().pipe(Effect.provide(commandsSpawner(commands)))
        const workspace = yield* kernel.invoke(workspacesCreate, { thread: 'r1', project: root })
        const read = kernel.invoke(workspacesChanges, { thread: 'r1' })
        const counted = () => commands.filter(args => args.includes('--summary')).length
        // The repository's own folder is another workspace: what it records moves the operation heads they share.
        const neighbourWrites = (name: string) =>
          Effect.andThen(fs.writeFileString(path.join(root, name), `${name}\n`), jj.text(['log', '--no-graph', '-r', '@', '-T', 'commit_id'], { cwd: root }))

        yield* fs.writeFileString(path.join(workspace.path, 'a.txt'), 'a\n')
        commands.length = 0
        const first = yield* read
        assert.strictEqual(first.files, 1)
        assert.lengthOf(
          commands.filter(args => !args.includes('--ignore-working-copy')),
          1,
          'one command records the folder',
        )

        commands.length = 0
        yield* neighbourWrites('other-1.txt')
        assert.deepStrictEqual(yield* read, first)
        assert.strictEqual(counted(), 0, 'the files are not counted again for the work of another workspace')

        // The thread's own edits show at once, whatever was kept while the neighbour wrote.
        yield* neighbourWrites('other-2.txt')
        yield* fs.writeFileString(path.join(workspace.path, 'b.txt'), 'b\n')
        assert.strictEqual((yield* read).files, 2, 'a new file counts')
        yield* fs.remove(path.join(workspace.path, 'a.txt'))
        yield* neighbourWrites('other-3.txt')
        assert.strictEqual((yield* read).files, 1, 'a removed one no longer does')

        // A bookmark moves without any revision of the thread.
        const parent = yield* jj.text(['log', '--no-graph', '-r', '@-', '-T', 'commit_id'], { cwd: workspace.path, ignoreWorkingCopy: true })
        const { branch } = yield* read
        yield* jj.text(['bookmark', 'create', 'second', '-r', parent], { cwd: root, ignoreWorkingCopy: true })
        assert.notStrictEqual((yield* read).branch, branch, 'a bookmark set on the parent shows')
        yield* jj.text(['bookmark', 'delete', 'second'], { cwd: root, ignoreWorkingCopy: true })
        assert.strictEqual((yield* read).branch, branch, 'and so does its removal')

        // The base takes the thread's work in.
        yield* jj.text(['new'], { cwd: workspace.path })
        assert.strictEqual((yield* read).files, 1)
        yield* jj.text(['bookmark', 'set', 'main', '-r', '@-'], { cwd: workspace.path })
        assert.strictEqual((yield* read).files, 0, 'work the base holds is no longer changed')
      }).pipe(Effect.provide(services)),
    30_000,
  )

  it.live(
    'a frozen revision, a bookmark or another workspace is read without a snapshot; the working-copy row still takes one',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const { root, jj } = yield* initRepo
        const kernel = yield* workspaceKernel()
        const dirty = (name: string) => fs.writeFileString(path.join(root, name), `${name}\n`)

        // The refresh that names `@` is the one read that must record the working copy: exactly one operation, not one per
        // command it runs (the log lists revisions and asks which workspace this is), and never more than one.
        yield* dirty('first.txt')
        const refreshed = yield* operationsWritten(jj, root, kernel.invoke(vcsLog, { root }))
        assert.strictEqual(refreshed.written, 1, 'vcs.log writes exactly one operation')
        const frozen = refreshed.value.revisions.find(revision => !revision.workingCopy && revision.empty === false)
        assert.isDefined(frozen, 'the log lists the base revision')
        assert.isDefined(
          refreshed.value.revisions.find(revision => revision.workingCopy),
          'and the working copy',
        )
        if (frozen === undefined) return

        // A row of the graph names a frozen revision: showing it and patching it write nothing, and answer the same.
        yield* dirty('second.txt')
        const shown = yield* operationsWritten(jj, root, kernel.invoke(vcsShow, { root, revision: frozen.changeId }))
        assert.strictEqual(shown.written, 0, 'vcs.show of a frozen revision writes no operation')
        assert.strictEqual(shown.value.description.trim(), 'base', 'and answers the same revision')
        yield* dirty('third.txt')
        const patched = yield* operationsWritten(jj, root, kernel.invoke(vcsDiff, { root, revision: frozen.changeId }))
        assert.strictEqual(patched.written, 0, 'vcs.diff of a frozen revision writes no operation')
        assert.notInclude(patched.value.patch, 'third.txt', 'and patches only that revision')

        // The New Thread sheet lists bookmarks and the project's other workspaces: neither moves with an edit.
        yield* dirty('fourth.txt')
        const start = yield* operationsWritten(jj, root, kernel.invoke(workspacesStartOptions, { project: root }))
        assert.strictEqual(start.written, 0, 'the start sheet writes no operation')
        assert.include(
          start.value.bases.map(entry => entry.base),
          'main',
          'and still lists the bookmark',
        )

        // The working-copy row is the exception the rule is written around: an edit no command has recorded is only
        // visible after a snapshot, so this read keeps one.
        yield* dirty('fifth.txt')
        const working = yield* operationsWritten(jj, root, kernel.invoke(vcsShow, { root, revision: '@' }))
        assert.strictEqual(working.written, 1, 'vcs.show of @ records the edit it must see')
        assert.include(
          working.value.files.map(file => file.path),
          'fifth.txt',
          'and lists the uncommitted file',
        )
      }).pipe(Effect.provide(services)),
    30_000,
  )

  it.live(
    'vcs.log with recordedOnly records nothing, and lists an edit once another jj command recorded it',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const { root, jj } = yield* initRepo
        const kernel = yield* workspaceKernel()
        const current = (log: typeof vcsLog.output.Type) => log.revisions.find(revision => revision.workingCopy)?.commitId
        const before = current(yield* kernel.invoke(vcsLog, { root }))
        assert.isDefined(before, 'the work view lists the working copy')

        // Both ways a view is read: the work view, and a named revset.
        yield* fs.writeFileString(path.join(root, 'edit.txt'), 'edit\n')
        const work = yield* operationsWritten(jj, root, kernel.invoke(vcsLog, { root, recordedOnly: true }))
        const named = yield* operationsWritten(jj, root, kernel.invoke(vcsLog, { root, revset: '@', recordedOnly: true }))
        assert.deepStrictEqual([work.written, named.written], [0, 0], 'neither read writes an operation')
        assert.deepStrictEqual([current(work.value), current(named.value)], [before, before], 'the edit is not recorded yet')

        const recorded = current(yield* kernel.invoke(vcsLog, { root }))
        assert.notStrictEqual(recorded, before, 'a plain read records it')
        assert.strictEqual(current(yield* kernel.invoke(vcsLog, { root, recordedOnly: true })), recorded, 'and then the recorded view has it')
      }).pipe(Effect.provide(services)),
    30_000,
  )

  it.live(
    'vcs.log with recordedOnly lists nothing again until the repository moves',
    () =>
      Effect.gen(function* () {
        const { root, jj } = yield* initRepo
        const skipped: Array<boolean> = []
        const kernel = yield* workspaceKernel().pipe(Effect.provide(loggingSpawner(skipped)))
        const views = [
          { root, recordedOnly: true },
          { root, revset: 'bookmarks()', recordedOnly: true },
        ]
        const read = Effect.gen(function* () {
          const from = skipped.length
          const answers = yield* Effect.forEach(views, view => kernel.invoke(vcsLog, view))

          return { answers, listings: skipped.length - from }
        })
        const first = yield* read
        assert.isAbove(first.listings, 0)
        assert.deepStrictEqual(yield* read, { answers: first.answers, listings: 0 }, 'both views answer from the last read')

        // Another jj command, not this kernel's: the bookmark must be in the next answer of both.
        yield* jj.text(['bookmark', 'create', 'moved', '-r', '@'], { cwd: root })
        const moved = yield* read
        const named = moved.answers.map(log => log.revisions.some(revision => revision.bookmarks.some(bookmark => bookmark.name === 'moved')))
        assert.deepStrictEqual(named, [true, true])

        const dated = { root, revset: 'committer_date(after:"2 days ago")', recordedOnly: true }
        yield* kernel.invoke(vcsLog, dated)
        const from = skipped.length
        yield* kernel.invoke(vcsLog, dated)
        assert.isAbove(skipped.length - from, 0, 'a date that moves on its own is always read')
      }).pipe(Effect.provide(services)),
    30_000,
  )

  it.live(
    'workspaces.status records a repository once for its three reads, and nothing when the working copy did not change',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const { root, jj } = yield* initRepo
        const kernel = yield* workspaceKernel()
        const workspace = yield* kernel.invoke(workspacesCreate, { thread: 'r1', project: root })
        yield* fs.writeFileString(path.join(workspace.path, 'a.txt'), 'a\n')

        const first = yield* operationsWritten(jj, workspace.path, kernel.invoke(workspacesStatus, { thread: 'r1' }))
        assert.strictEqual(first.written, 1, 'status, revisions and files share one recorded working copy')
        assert.deepStrictEqual(
          first.value.files.map(file => file.path),
          ['a.txt'],
          'the changed file still shows',
        )
        assert.strictEqual(first.value.revisions.length, 1, 'and the revision above the base still shows')
        assert.include(first.value.status, 'a.txt', 'and the status text still names it')

        const second = yield* operationsWritten(jj, workspace.path, kernel.invoke(workspacesStatus, { thread: 'r1' }))
        assert.strictEqual(second.written, 0, 'a read of an unchanged working copy writes nothing')
        assert.deepStrictEqual(second.value, first.value, 'and answers the same')
      }).pipe(Effect.provide(services)),
    30_000,
  )
})
