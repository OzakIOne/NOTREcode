import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@notrecode/kernel/invocation'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { runsPlugin, runsStart } from '@notrecode/runs'
import { threadsPlugin } from '@notrecode/threads'
import { threadsCreate } from '@notrecode/threads/contracts'
import { toolsCorePlugin } from '@notrecode/tools-core'
import { Effect, FileSystem, Path } from 'effect'
import { checkpointsBuiltin } from '../src/builtin.ts'
import { checkpointsCreate, checkpointsDiff, checkpointsList, checkpointsRewind } from '../src/contracts.ts'
import { checkpointsPlugin, type CheckpointsOptions } from '../src/plugin.ts'
import { asThread, createThread, messagesOf, runTurn, send, servicesAt, turnPlugin } from './harness.ts'

type RewindInput = typeof checkpointsRewind.input.Type

interface Scratch {
  readonly root: string
  readonly fs: FileSystem.FileSystem
  readonly path: Path.Path
  readonly kernel: KernelShape
  readonly read: (name: string) => Effect.Effect<string, unknown>
  readonly write: (name: string, content: string) => Effect.Effect<void, unknown>
}

const list = (kernel: KernelShape, threadId: string) => kernel.invoke(checkpointsList, { threadId })

const create = (kernel: KernelShape, threadId: string, label?: string) =>
  kernel.invoke(checkpointsCreate, label === undefined ? { threadId } : { threadId, label }).pipe(withInvocation(asThread(threadId)))

const rewind = (kernel: KernelShape, input: RewindInput) => kernel.invoke(checkpointsRewind, input)

/**
 * A kernel on a real SQLite file whose `workspace.root` is a fresh temp directory. The services are provided around the
 * whole test, not around `makeKernel`: a layer scoped to the kernel would close the connection when it returns.
 */
const withScratch = <A, E>(options: CheckpointsOptions, use: (scratch: Scratch) => Effect.Effect<A, E>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    return yield* fs.makeTempDirectory()
  }).pipe(
    Effect.provide(NodeServices.layer),
    Effect.flatMap(root =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const kernel = yield* makeKernelWithBus([runsPlugin(), threadsPlugin, toolsCorePlugin(), turnPlugin, checkpointsPlugin(options)])
        const scratch: Scratch = {
          root,
          fs,
          path,
          kernel,
          read: name => fs.readFileString(path.join(root, name)),
          write: (name, content) => fs.writeFileString(path.join(root, name), content),
        }
        return yield* use(scratch)
      }).pipe(Effect.provide(servicesAt(root))),
    ),
  )

describe.concurrent('per-turn checkpoints and rewind (blob fallback)', () => {
  it.live('a folderless turn started from the installation scope never snapshots the server’s working directory', () =>
    withScratch({}, scratch =>
      Effect.gen(function* () {
        const kernel = scratch.kernel
        const thread = yield* kernel.invoke(threadsCreate, { title: 'Plain chat', folder: 'none' })
        yield* scratch.write('server.txt', 'not this thread’s file')
        yield* send(kernel, thread.id, 'hello')
        const run = yield* kernel.invoke(runsStart, {
          kind: 'agent.turn',
          threadId: thread.id,
          deferDrive: true,
          input: { threadId: thread.id, path: 'unused.txt', content: '' },
        })
        assert.strictEqual(run.state, 'queued')
        assert.deepStrictEqual(yield* list(kernel, thread.id), [])
        const diff = yield* Effect.flip(kernel.invoke(checkpointsDiff, { since: { turn: run.runId } }))
        assert.strictEqual(diff._tag, 'CheckpointSinceUnavailable')
      }),
    ),
  )

  it.live('a thread whose server recorded no folder is refused in words, never snapshotted by a defect', () =>
    withScratch({}, scratch =>
      Effect.gen(function* () {
        const kernel = scratch.kernel
        // The server records no project of its own, so a thread created here names none: `workspace.root` dies for it, and
        // a capture says which folder to pick instead of failing with that defect.
        const thread = yield* createThread(kernel, 'No folder')
        assert.deepStrictEqual({ project: thread.project, folder: thread.folder }, { project: null, folder: undefined })
        yield* scratch.write('server.txt', 'not this thread’s file')
        const refused = yield* Effect.flip(create(kernel, thread.id, 'before the turn'))
        assert.strictEqual(refused._tag, 'CheckpointWorkspaceUnavailable')
        if (refused._tag === 'CheckpointWorkspaceUnavailable') assert.include(refused.hint, 'workspace.root')
        assert.deepStrictEqual(yield* list(kernel, thread.id), [])
      }),
    ),
  )

  it.live('a turn still completes when its non-VCS workspace exceeds the automatic snapshot budget', () =>
    withScratch({ blobs: { maxTotalBytes: 8 } }, scratch =>
      Effect.gen(function* () {
        const kernel = scratch.kernel
        const thread = yield* createThread(kernel, 'Large folder', scratch.root)
        yield* scratch.write('before.txt', 'already more than eight bytes')
        yield* send(kernel, thread.id, 'hello')
        const run = yield* runTurn(kernel, { threadId: thread.id, path: 'work.txt', content: 'done' })
        assert.strictEqual(run.state, 'completed')
        assert.deepStrictEqual(yield* list(kernel, thread.id), [])
        assert.strictEqual(yield* scratch.read('work.txt'), 'done')
      }),
    ),
  )
  it.live(
    'a turn start records the newest message seq and the file tree; rewind restores files, needs confirm and diffs what changed',
    () =>
      withScratch({ forkOperationId: 'missing.fork' }, scratch =>
        Effect.gen(function* () {
          const { kernel } = scratch
          const thread = yield* createThread(kernel, 'checkpoints', scratch.root)
          yield* send(kernel, thread.id, 'first request')
          yield* scratch.write('notes.txt', 'A\n')
          const before = yield* create(kernel, thread.id, 'before the turn')
          yield* scratch.write('notes.txt', 'B\n')
          yield* send(kernel, thread.id, 'second request')

          const turnOne = yield* runTurn(kernel, { threadId: thread.id, path: 'notes.txt', content: 'C\n' })
          assert.strictEqual(turnOne.state, 'completed')
          yield* send(kernel, thread.id, 'third request')
          const turnTwo = yield* runTurn(kernel, { threadId: thread.id, path: 'notes.txt', content: 'D\n' })
          assert.strictEqual(turnTwo.state, 'completed')

          const listed = yield* list(kernel, thread.id)
          assert.deepStrictEqual(
            listed.map(checkpoint => [checkpoint.messageSeq, checkpoint.kind]),
            [
              [3, 'blobs'],
              [2, 'blobs'],
              [1, 'blobs'],
            ],
            'newest first: one checkpoint per turn start, plus the manual one',
          )
          const [turnCheckpoint, earlier] = listed
          assert.isDefined(turnCheckpoint)
          assert.isDefined(earlier)
          if (turnCheckpoint === undefined || earlier === undefined) return yield* Effect.die('missing checkpoint')
          assert.strictEqual(turnCheckpoint.id === before.id, false)
          assert.strictEqual(turnCheckpoint.workspacePath, scratch.root)
          assert.strictEqual(turnCheckpoint.fileCount, 1)
          assert.isFalse(turnCheckpoint.truncated)
          assert.isNull(turnCheckpoint.label)
          assert.strictEqual(earlier.messageSeq, 2)

          const diff = yield* kernel.invoke(checkpointsDiff, { checkpointId: turnCheckpoint.id })
          assert.deepStrictEqual(diff.files, [{ path: 'notes.txt', change: 'modified', additions: 1, deletions: 1 }])
          assert.include(diff.patch, '-C')
          assert.include(diff.patch, '+D')
          assert.isFalse(diff.patchTruncated)
          assert.isFalse(diff.truncated)
          assert.deepStrictEqual(diff.conversation, { newMessages: 0, latestSeq: null, truncated: false })

          const earlierDiff = yield* kernel.invoke(checkpointsDiff, { checkpointId: earlier.id })
          assert.strictEqual(earlierDiff.conversation.newMessages, 1)
          assert.strictEqual(earlierDiff.conversation.latestSeq, 3)

          const notConfirmed = yield* Effect.flip(kernel.invokeEncoded(checkpointsRewind.id, { checkpointId: turnCheckpoint.id, files: true, confirm: false }))
          assert.strictEqual(notConfirmed._tag, 'InvalidInput')
          assert.strictEqual(yield* scratch.read('notes.txt'), 'D\n', 'nothing is touched without confirm')

          const nothing = yield* Effect.flip(rewind(kernel, { checkpointId: turnCheckpoint.id, confirm: true }))
          assert.strictEqual(nothing._tag, 'CheckpointNothingToRewind')

          const missing = yield* Effect.flip(rewind(kernel, { checkpointId: 'nope', files: true, confirm: true }))
          assert.strictEqual(missing._tag, 'CheckpointNotFound')

          const restored = yield* rewind(kernel, { checkpointId: turnCheckpoint.id, files: true, confirm: true })
          assert.deepInclude(restored.files, { kind: 'blobs', workspacePath: scratch.root, restored: 1, removed: 0, conflicted: false })
          assert.strictEqual(yield* scratch.read('notes.txt'), 'C\n', 'the content the second turn started from comes back')

          yield* scratch.write('notes.txt', 'Z\n')
          const atStart = yield* rewind(kernel, { checkpointId: before.id, files: true, confirm: true })
          assert.deepInclude(atStart.files, { restored: 1 })
          assert.strictEqual(yield* scratch.read('notes.txt'), 'A\n', 'the manual checkpoint predates the edits')

          // A resumed turn at an unchanged seq records nothing new.
          const beforeResume = yield* list(kernel, thread.id)
          yield* runTurn(kernel, { threadId: thread.id, path: 'notes.txt', content: 'E\n' })
          const afterResume = yield* list(kernel, thread.id)
          assert.strictEqual(afterResume.length, beforeResume.length)

          const limited = yield* kernel.invoke(checkpointsList, { threadId: thread.id, limit: 1 })
          assert.lengthOf(limited, 1)
          assert.strictEqual(limited[0]?.id, afterResume[0]?.id)

          const messages = yield* messagesOf(kernel, thread.id)
          assert.isAtLeast(messages.length, 3)
        }),
      ),
    20_000,
  )

  it.live(
    'checkpoints.create records a manual checkpoint at the newest message; conversation rewind without threads.fork fails with a hint',
    () =>
      withScratch({ forkOperationId: 'missing.fork' }, scratch =>
        Effect.gen(function* () {
          const thread = yield* createThread(scratch.kernel, 'manual', scratch.root)
          yield* send(scratch.kernel, thread.id, 'hello')
          const checkpoint = yield* create(scratch.kernel, thread.id, 'manual point')
          assert.strictEqual(checkpoint.messageSeq, 1)
          assert.strictEqual(checkpoint.label, 'manual point')
          const listed = yield* list(scratch.kernel, thread.id)
          assert.deepStrictEqual(
            listed.map(entry => entry.id),
            [checkpoint.id],
          )
          const failure = yield* Effect.flip(rewind(scratch.kernel, { checkpointId: checkpoint.id, conversation: true, confirm: true }))
          assert.strictEqual(failure._tag, 'CheckpointForkUnavailable')
          if (failure._tag === 'CheckpointForkUnavailable') assert.include(failure.hint, 'missing.fork')
        }),
      ),
    20_000,
  )

  for (const options of [{}, { eachTurn: false }]) {
    it.live(
      `manual checkpoints work without Runs with eachTurn ${'eachTurn' in options ? 'off' : 'default'}`,
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          return yield* fs.makeTempDirectoryScoped()
        })
          .pipe(
            Effect.provide(NodeServices.layer),
            Effect.flatMap(root =>
              Effect.gen(function* () {
                const fs = yield* FileSystem.FileSystem
                const path = yield* Path.Path
                const plugins = yield* Effect.promise(() => checkpointsBuiltin.load(options))
                const kernel = yield* makeKernelWithBus([threadsPlugin, toolsCorePlugin(), ...plugins])
                assert.notInclude(checkpointsBuiltin.manifest.requires.plugins, 'runs')
                const thread = yield* createThread(kernel, 'standalone', root)
                yield* send(kernel, thread.id, 'hello')
                yield* fs.writeFileString(path.join(root, 'a.txt'), 'x\n')
                const checkpoint = yield* create(kernel, thread.id)
                assert.strictEqual(checkpoint.kind, 'blobs')
                assert.strictEqual(checkpoint.fileCount, 1)
                yield* fs.writeFileString(path.join(root, 'a.txt'), 'y\n')
                yield* fs.writeFileString(path.join(root, 'b.txt'), 'later\n')
                const rewound = yield* rewind(kernel, { checkpointId: checkpoint.id, files: true, confirm: true })
                assert.deepInclude(rewound.files, { kind: 'blobs', restored: 1, removed: 1 })
                assert.strictEqual(yield* fs.readFileString(path.join(root, 'a.txt')), 'x\n')
                assert.isFalse(yield* fs.exists(path.join(root, 'b.txt')))
              }).pipe(Effect.provide(servicesAt(root))),
            ),
          )
          .pipe(Effect.scoped, Effect.orDie),
      20_000,
    )
  }
  it.live(
    'a checkpoint that hit the snapshot limits is refused by a file rewind instead of deleting unrecorded files',
    () =>
      withScratch({ forkOperationId: 'missing.fork', blobs: { maxFileBytes: 4 } }, scratch =>
        Effect.gen(function* () {
          const large = 'large.txt'
          yield* scratch.fs.writeFileString(scratch.path.join(scratch.root, large), 'x'.repeat(64))
          const thread = yield* createThread(scratch.kernel, 'truncated', scratch.root)
          const checkpoint = yield* create(scratch.kernel, thread.id)
          assert.isTrue(checkpoint.truncated)
          assert.strictEqual(checkpoint.fileCount, 0)
          const failure = yield* Effect.flip(rewind(scratch.kernel, { checkpointId: checkpoint.id, files: true, confirm: true }))
          assert.strictEqual(failure._tag, 'CheckpointTreeTruncated')
          assert.isTrue(yield* scratch.fs.exists(scratch.path.join(scratch.root, large)), 'the unrecorded file survives')
        }),
      ),
    20_000,
  )
})
