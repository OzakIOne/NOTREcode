import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@maocode/kernel'
import { Effect, FileSystem, Path, Schema, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import type { IntegrationEntry } from '../../../plugins/integration-queue/src/contracts.ts'
import type { ArchiveHold } from '../../../plugins/threads/src/contracts.ts'
import { threadsArchiveHolds } from '../../../plugins/threads/src/contracts.ts'
import { workspacesCreate, workspacesList, workspacesRemove, workspacesSnapshot, workspacesStatus } from '../../../plugins/workspace-jj/src/contracts.ts'
import { asThread, autoWorkspaceKernel, initRepo, services } from '../../../plugins/workspace-jj/test/harness.ts'
import { minIdleMillis, type RetentionObservation, RetentionReport, retentionOf } from '../retention-preview.ts'

/**
 * Which native workspaces a person may retire, judged only from observations someone else already read.
 *
 * The shell fleet decided this from a branch's existence: a `gm*` branch on `origin` looked published, and an idle folder
 * looked finished. Both lied — a landed queue entry does not prove its push reached the authoritative origin, and an idle
 * workspace still holds what `jj` ignores. So the matrix below is the whole point of the tool: a verified ancestry, a
 * settled run, an exact native thread, no hold and a clean inventory retire; every other reading keeps, and says which.
 *
 * The second half is the step after a `retire`: the removal a person runs must itself refuse unintegrated work, so a
 * preview that read a stale folder cannot lose anything. That is `workspaces.remove` on a real scratch repository.
 */

const now = 1_800_000_000_000
const published = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678'
const otherTip = 'b1b2c3d4e5f60718293a4b5c6d7e8f9012345678'
const threadId = 'thread-published-01'
const workspaceName = `thread-${threadId}`
const workspacePath = `/srv/workspaces/${workspaceName}`

/** The queue entry a landing left behind: settled `landed`, decided on the gate receipt that ran on the pushed tree. */
const entryOf = (overrides: Partial<IntegrationEntry> = {}): IntegrationEntry => ({
  id: 'entry-landed-01',
  thread: threadId,
  project: '/srv/project',
  base: 'main',
  target: '/srv/project#main',
  status: 'landed',
  attempts: 1,
  runId: 'run-integration-01',
  description: 'the published work',
  requestedBy: { id: 'alice', kind: 'human', installation: null },
  enqueuedAt: now - 3 * 60 * 60 * 1000,
  startedAt: now - 3 * 60 * 60 * 1000,
  settledAt: now - 2 * 60 * 60 * 1000,
  checkRunId: 'receipt-landed-01',
  conflicts: [],
  failedChecks: [],
  note: null,
  phases: { queued: 10, rebase: 20, gates: { 'gate:1': 1_000 }, push: 40 },
  ...overrides,
})

/** A thread still holding unfinished work, as `threads.archiveHolds` reports it. */
const snapshotHold: ArchiveHold = {
  by: 'workspace-jj',
  reason: '1 unlanded revision in /srv/workspaces/thread-published-01',
  hint: 'Land them with workspaces.integrate, or drop them with workspaces.remove (force: true), then archive.',
}

const reviewHold: ArchiveHold = { by: 'pull-requests', reason: 'an open review on the published branch', hint: 'Close or merge the review, then archive.' }

type ObservationInput = {
  readonly entry?: Partial<IntegrationEntry>
  readonly publish?: Partial<RetentionObservation['publish']>
  readonly origin?: Partial<RetentionObservation['origin']>
  readonly run?: Partial<RetentionObservation['run']>
  readonly workspace?: Partial<RetentionObservation['workspace']>
  readonly holds?: ReadonlyArray<ArchiveHold>
  readonly inventory?: Partial<RetentionObservation['inventory']>
  readonly observedAt?: number
}

/** One candidate, as an operator writes it down after reading the five queries the seam names. */
const observationOf = (input: ObservationInput = {}): RetentionObservation => ({
  version: 1,
  entry: entryOf(input.entry),
  publish: { source: published, reported: published, ...input.publish },
  origin: { host: 'alpha', authoritativeHost: 'alpha', ref: 'origin/main', ancestor: true, ...input.origin },
  run: { runId: 'run-integration-01', threadId, state: 'completed', ...input.run },
  workspace: { thread: threadId, name: workspaceName, path: workspacePath, ...input.workspace },
  holds: input.holds ?? [],
  inventory: { clean: true, conflicted: false, untracked: [], ignored: [], lastActivityAt: now - 45 * 60 * 1000, ...input.inventory },
  observedAt: input.observedAt ?? now,
})

describe('retention from bounded observations', () => {
  it('retires a settled, clean, exact native workspace whose published commit origin carries', () => {
    const report = retentionOf(observationOf())
    assert.strictEqual(report.verdict, 'retire')
    assert.isNull(report.reason, 'a retire has nothing to keep')
    assert.include(report.hint ?? '', 'workspaces.status', 'a retire still asks for one fresh read before anything removes it')
    assert.strictEqual(report.thread, threadId, 'the report names the thread, which is what a person acts on')
    assert.strictEqual(report.workspace.name, workspaceName)
    assert.strictEqual(report.published, published, 'the commit every reading agreed on')
    assert.strictEqual(report.idleMinutes, 45)
    assert.include(report.detail, 'origin/main', 'the evidence names the ref it checked')
    assert.include(report.detail, published)
  })

  it('keeps the exact idle threshold, and never retires a workspace that moved a minute ago', () => {
    assert.strictEqual(retentionOf(observationOf({ inventory: { lastActivityAt: now - minIdleMillis } })).verdict, 'retire')
    const recent = retentionOf(observationOf({ inventory: { lastActivityAt: now - minIdleMillis + 60_000 } }))
    assert.strictEqual(recent.verdict, 'keep')
    assert.strictEqual(recent.reason, 'recent-activity')
  })

  it('keeps every reading that does not agree, and says which one', () => {
    const cases: ReadonlyArray<{ readonly what: string; readonly observation: RetentionObservation; readonly reason: string }> = [
      {
        what: 'an entry that never landed',
        observation: observationOf({ entry: { status: 'queued', settledAt: null } }),
        reason: 'entry-not-landed',
      },
      {
        what: 'an entry parked on its push',
        observation: observationOf({ entry: { phases: { queued: 10, parkedIn: 'push' } } }),
        reason: 'entry-parked',
      },
      {
        what: 'an entry whose rebase conflicted',
        observation: observationOf({ entry: { conflicts: ['abc123 a conflicted revision'] } }),
        reason: 'entry-conflicted',
      },
      {
        what: 'an entry nothing gated',
        observation: observationOf({ entry: { checkRunId: null } }),
        reason: 'no-gate-receipt',
      },
      {
        what: 'the workspace of another thread',
        observation: observationOf({ workspace: { thread: 'thread-other', name: 'thread-thread-other' } }),
        reason: 'not-native-thread',
      },
      {
        what: 'a checked tree that is not the tree the queue says it pushed',
        observation: observationOf({ publish: { reported: otherTip } }),
        reason: 'publish-disagrees',
      },
      {
        what: 'an ancestry read on a host that does not own the authoritative origin',
        observation: observationOf({ origin: { host: 'worker-2' } }),
        reason: 'unknown-host',
      },
      {
        what: 'a push nothing read back from origin',
        observation: observationOf({ origin: { ancestor: false } }),
        reason: 'unverified-push',
      },
      {
        what: 'a landing run that is still working',
        observation: observationOf({ run: { state: 'running' } }),
        reason: 'run-active',
      },
      {
        what: 'a landing run of another thread',
        observation: observationOf({ run: { threadId: 'thread-other' } }),
        reason: 'run-not-native',
      },
      {
        what: 'an unlanded snapshot holding the thread',
        observation: observationOf({ holds: [snapshotHold] }),
        reason: 'held',
      },
      {
        what: 'an active review holding the thread',
        observation: observationOf({ holds: [reviewHold] }),
        reason: 'held',
      },
      {
        what: 'a conflicted working copy',
        observation: observationOf({ inventory: { clean: false, conflicted: true } }),
        reason: 'work-conflicted',
      },
      {
        what: 'an untracked file',
        observation: observationOf({ inventory: { clean: false, untracked: ['scratch.log'] } }),
        reason: 'untracked-files',
      },
      {
        what: 'a file `jj` ignores, which deleting the folder would lose',
        observation: observationOf({ inventory: { ignored: ['node_modules/'] } }),
        reason: 'ignored-files',
      },
      {
        what: 'a dirty working copy nobody could name',
        observation: observationOf({ inventory: { clean: false } }),
        reason: 'work-dirty',
      },
      {
        what: 'a last activity in the future',
        observation: observationOf({ inventory: { lastActivityAt: now + 60_000 } }),
        reason: 'recent-activity',
      },
    ]

    for (const one of cases) {
      const report = retentionOf(one.observation)
      assert.strictEqual(report.verdict, 'keep', `${one.what}: expected keep, got ${report.verdict}`)
      assert.strictEqual(report.reason, one.reason, `${one.what}: the keep names the reading that disagreed`)
      assert.isNull(report.published, `${one.what}: nothing agreed, so the report claims no published commit`)
      assert.isNotNull(report.hint, `${one.what}: a keep always says what to do next`)
      assert.include(report.detail, report.workspace.path, `${one.what}: the keep names the folder a person rechecks`)
    }
  })

  it('reports the ignored files it kept, so the person can move them instead of guessing', () => {
    const report = retentionOf(observationOf({ inventory: { ignored: ['cache/', 'node_modules/'] } }))
    assert.strictEqual(report.reason, 'ignored-files')
    assert.include(report.detail, 'cache/')
    assert.include(report.detail, 'node_modules/')
  })
})

interface Ran {
  readonly stdout: string
  readonly stderr: string
  readonly exitCode: number
}

const repository = new URL('../../../', import.meta.url)

/** The tool exactly as an operator runs it: `node tooling/fleet-lead/retention-preview.ts <observations.json>`. */
const runTool = (input: string, home: string) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const tool = yield* path.fromFileUrl(new URL('tooling/fleet-lead/retention-preview.ts', repository))
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const child = yield* spawner.spawn(
          ChildProcess.make(process.execPath, [tool, input], {
            cwd: home,
            env: { ...process.env, NOTRECODE_HOME: home },
            extendEnv: true,
            stdin: 'ignore',
          }),
        )
        const [stdout, stderr, exitCode] = yield* Effect.all(
          [Stream.mkString(Stream.decodeText(child.stdout)), Stream.mkString(Stream.decodeText(child.stderr)), child.exitCode],
          { concurrency: 'unbounded' },
        )
        return { stdout, stderr, exitCode: Number(exitCode) } satisfies Ran
      }),
    )
  })

/** A file the tool must read as one candidate: the observations, or a body that is deliberately only half of them. */
type ObservationFile = RetentionObservation | { readonly version: 1; readonly entry: IntegrationEntry }

/** The file an operator writes: one candidate, the five readings it was taken from, and when they were taken. */
const inputFile = (home: string, body: ObservationFile) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const file = path.join(home, 'observations.json')
    yield* fs.writeFileString(file, JSON.stringify(body))
    return file
  })

describe('retention preview as an operator runs it', () => {
  it.live(
    'prints one report and names the thread, never a command to paste',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const home = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-retention-' })
        const file = yield* inputFile(home, observationOf())

        const ran = yield* runTool(file, home)
        assert.strictEqual(ran.exitCode, 0, `expected a report, got ${ran.exitCode} (${ran.stderr})`)
        assert.strictEqual(ran.stderr, '', 'a report says nothing on stderr')

        const report = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(RetentionReport))(ran.stdout)
        assert.strictEqual(report.verdict, 'retire')
        assert.strictEqual(report.thread, threadId)
        assert.strictEqual(report.published, published)
        assert.notInclude(ran.stdout.trim(), '\n', 'one line, so a caller reads it as JSON')
        // The trap this tool exists for: a shell command is an authorization nobody granted.
        assert.notInclude(ran.stdout, 'rm -rf')
        assert.notInclude(ran.stdout, 'workspaces.remove')
        assert.notInclude(ran.stdout, '--force')
        assert.deepStrictEqual(yield* fs.readDirectory(home), ['observations.json'], 'the preview wrote nothing')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  )

  it.live(
    'refuses a file that is not one candidate, with a way to write it',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const home = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-retention-' })
        const file = yield* inputFile(home, { version: 1, entry: entryOf() })

        const ran = yield* runTool(file, home)
        assert.strictEqual(ran.exitCode, 3, 'an input missing the readings is not an observation')
        assert.strictEqual(ran.stdout, '', 'a refusal prints no report')
        assert.include(ran.stderr, 'is not a retention observation')
        assert.include(ran.stderr, 'hint:')
        assert.deepStrictEqual(yield* fs.readDirectory(home), ['observations.json'])
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  )
})

describe('the removal a retire leads to protects unintegrated work', () => {
  it.live(
    'refuses to delete a workspace that holds a snapshot no landing covers, and keeps it on disk',
    () =>
      Effect.gen(function* () {
        const { root } = yield* initRepo
        const kernel = yield* autoWorkspaceKernel()
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const workspace = yield* kernel.invoke(workspacesCreate, { thread: 'retained', project: root }).pipe(withInvocation(asThread('retained')))
        const held = path.join(workspace.path, 'held.txt')
        yield* fs.writeFileString(held, 'work no landing covers\n')
        yield* kernel.invoke(workspacesSnapshot, { thread: 'retained', message: 'held work' }).pipe(withInvocation(asThread('retained')))

        // The inventory the preview is pointed at: `workspaces.status` reports a revision above the base that no landing
        // covers, and the working copy on top of it is empty.
        const status = yield* kernel.invoke(workspacesStatus, { thread: 'retained' }).pipe(withInvocation(asThread('retained')))
        assert.deepStrictEqual(
          status.revisions.map(revision => revision.description),
          ['', 'held work'],
          'one landed-by-nobody revision, and the empty working copy above it',
        )

        // The snapshot hold the product itself reports for the same thread.
        const holds = (yield* kernel.invoke(threadsArchiveHolds, { thread: 'retained' }).pipe(withInvocation(asThread('retained')))).holds
        assert.deepStrictEqual(
          holds.map(hold => hold.by),
          ['workspace-jj'],
          'unlanded revisions hold the thread',
        )

        // The preview keeps exactly what the hold and the inventory say: no retire is suggested here.
        const report = retentionOf(
          observationOf({
            entry: { thread: 'retained' },
            run: { threadId: 'retained' },
            holds,
            workspace: { thread: 'retained', name: workspace.name, path: workspace.path },
            inventory: { clean: false, untracked: ['held.txt'] },
          }),
        )
        assert.strictEqual(report.verdict, 'keep')
        assert.strictEqual(report.reason, 'held')

        // A person who ignores the preview and confirms the removal anyway still loses nothing: never `force: true`.
        const refused = yield* Effect.result(kernel.invoke(workspacesRemove, { thread: 'retained', confirm: true }).pipe(withInvocation(asThread('retained'))))
        assert.strictEqual(refused._tag, 'Failure', 'the removal refuses work no landing covers')
        if (refused._tag === 'Failure') assert.strictEqual(refused.failure._tag, 'WorkspaceHasChanges')
        assert.strictEqual(yield* fs.readFileString(held), 'work no landing covers\n', 'the held file survived')
        assert.deepStrictEqual(
          (yield* kernel.invoke(workspacesList, {})).map(entry => entry.thread),
          ['retained'],
          'and the workspace is still recorded',
        )
      }).pipe(Effect.provide(services)),
    30_000,
  )
})
