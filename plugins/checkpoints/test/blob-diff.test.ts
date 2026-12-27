import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import { withInvocation } from '@notrecode/kernel/invocation'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { runsPlugin } from '@notrecode/runs'
import { threadsPlugin } from '@notrecode/threads'
import { toolsCorePlugin } from '@notrecode/tools-core'
import { Effect, FileSystem, Path } from 'effect'
import { checkpointsCreate, checkpointsDiff } from '../src/contracts.ts'
import { checkpointsPlugin, type CheckpointsOptions } from '../src/plugin.ts'
import { asThread, createThread, servicesAt } from './harness.ts'

interface Scratch {
  readonly root: string
  readonly fs: FileSystem.FileSystem
  readonly path: Path.Path
  readonly kernel: KernelShape
  readonly threadId: string
  readonly write: (name: string, content: string) => Effect.Effect<void, unknown>
  readonly writeBytes: (name: string, content: Uint8Array) => Effect.Effect<void, unknown>
  readonly remove: (name: string) => Effect.Effect<void, unknown>
}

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
        const kernel = yield* makeKernelWithBus([runsPlugin(), threadsPlugin, toolsCorePlugin(), checkpointsPlugin(options)])
        const thread = yield* createThread(kernel, 'blob diff', root)
        const scratch: Scratch = {
          root,
          fs,
          path,
          kernel,
          threadId: thread.id,
          write: (name, content) => fs.writeFileString(path.join(root, name), content),
          writeBytes: (name, content) => fs.writeFile(path.join(root, name), content),
          remove: name => fs.remove(path.join(root, name)),
        }
        return yield* use(scratch)
      }).pipe(Effect.provide(servicesAt(root))),
    ),
  )

const create = (kernel: KernelShape, threadId: string) => kernel.invoke(checkpointsCreate, { threadId }).pipe(withInvocation(asThread(threadId)))

const diffOf = (kernel: KernelShape, checkpointId: string, maxBytes?: number) =>
  kernel.invoke(checkpointsDiff, maxBytes === undefined ? { checkpointId } : { checkpointId, maxBytes })

describe.concurrent('checkpoints.diff of a blob checkpoint', () => {
  it.live(
    'shows added, modified and removed files with their unified patch and line counts',
    () =>
      withScratch({}, scratch =>
        Effect.gen(function* () {
          yield* scratch.write('notes.txt', 'one\ntwo\n')
          yield* scratch.write('gone.txt', 'bye\n')
          yield* scratch.write('plain.txt', 'same\n')
          const checkpoint = yield* create(scratch.kernel, scratch.threadId)
          yield* scratch.write('notes.txt', 'one\nchanged\ntwo\n')
          yield* scratch.write('new.txt', 'hello\n')
          yield* scratch.remove('gone.txt')

          const diff = yield* diffOf(scratch.kernel, checkpoint.id)
          assert.deepStrictEqual(diff.files, [
            { path: 'gone.txt', change: 'removed', additions: 0, deletions: 1 },
            { path: 'new.txt', change: 'added', additions: 1, deletions: 0 },
            { path: 'notes.txt', change: 'modified', additions: 1, deletions: 0 },
          ])
          assert.include(diff.patch, 'diff --git a/gone.txt b/gone.txt\ndeleted file mode 100644\n--- a/gone.txt\n+++ /dev/null\n@@ -1 +0,0 @@\n-bye\n')
          assert.include(diff.patch, 'diff --git a/new.txt b/new.txt\nnew file mode 100644\n--- /dev/null\n+++ b/new.txt\n@@ -0,0 +1 @@\n+hello\n')
          assert.include(diff.patch, 'diff --git a/notes.txt b/notes.txt\n--- a/notes.txt\n+++ b/notes.txt\n@@ -1,2 +1,3 @@\n one\n+changed\n two\n')
          assert.isFalse(diff.patchTruncated)
        }),
      ),
    20_000,
  )

  it.live(
    'marks a line that has no final newline on its own side',
    () =>
      withScratch({}, scratch =>
        Effect.gen(function* () {
          yield* scratch.write('eof.txt', 'a\nb')
          const checkpoint = yield* create(scratch.kernel, scratch.threadId)
          yield* scratch.write('eof.txt', 'a\nc')

          const diff = yield* diffOf(scratch.kernel, checkpoint.id)
          assert.deepStrictEqual(diff.files, [{ path: 'eof.txt', change: 'modified', additions: 1, deletions: 1 }])
          assert.include(diff.patch, '@@ -1,2 +1,2 @@\n a\n-b\n\\ No newline at end of file\n+c\n\\ No newline at end of file\n')
        }),
      ),
    20_000,
  )

  it.live(
    'keeps null counts and no text hunks for a binary file',
    () =>
      withScratch({}, scratch =>
        Effect.gen(function* () {
          yield* scratch.writeBytes('logo.bin', new Uint8Array([0, 1, 2, 3]))
          const checkpoint = yield* create(scratch.kernel, scratch.threadId)
          yield* scratch.writeBytes('logo.bin', new Uint8Array([0, 9]))
          yield* scratch.writeBytes('pic.bin', new Uint8Array([0, 7, 7]))

          const diff = yield* diffOf(scratch.kernel, checkpoint.id)
          assert.deepStrictEqual(diff.files, [
            { path: 'logo.bin', change: 'modified', additions: null, deletions: null },
            { path: 'pic.bin', change: 'added', additions: null, deletions: null },
          ])
          assert.include(diff.patch, 'diff --git a/logo.bin b/logo.bin\nBinary files a/logo.bin and b/logo.bin differ\n')
          assert.include(diff.patch, 'diff --git a/pic.bin b/pic.bin\nnew file mode 100644\nBinary files /dev/null and b/pic.bin differ\n')
          assert.notInclude(diff.patch, '@@ -')
          assert.isFalse(diff.patchTruncated)
        }),
      ),
    20_000,
  )

  it.live(
    'cuts the patch at a file boundary past maxBytes and nulls the counts after it',
    () =>
      withScratch({}, scratch =>
        Effect.gen(function* () {
          yield* scratch.write('a.txt', 'start\n')
          yield* scratch.write('b.txt', 'start\n')
          const checkpoint = yield* create(scratch.kernel, scratch.threadId)
          yield* scratch.write('a.txt', `${'x'.repeat(500)}\n`)
          yield* scratch.write('b.txt', `${'y'.repeat(500)}\n`)

          const diff = yield* diffOf(scratch.kernel, checkpoint.id, 1_000)
          assert.isTrue(diff.patchTruncated)
          assert.include(diff.patch, 'diff --git a/a.txt b/a.txt')
          assert.notInclude(diff.patch, 'b.txt')
          assert.deepStrictEqual(diff.files, [
            { path: 'a.txt', change: 'modified', additions: 1, deletions: 1 },
            { path: 'b.txt', change: 'modified', additions: null, deletions: null },
          ])
        }),
      ),
    20_000,
  )

  it.live(
    'bounds the line diff of a very large file and reports it through patchTruncated',
    () =>
      withScratch({}, scratch =>
        Effect.gen(function* () {
          const checkpoint = yield* create(scratch.kernel, scratch.threadId)
          const lines = Array.from({ length: 20_001 }, (_, index) => `line ${String(index)}`)
          yield* scratch.write('huge.txt', `${lines.join('\n')}\n`)

          const diff = yield* diffOf(scratch.kernel, checkpoint.id)
          assert.deepStrictEqual(diff.files, [{ path: 'huge.txt', change: 'added', additions: null, deletions: null }])
          assert.strictEqual(diff.patch, '')
          assert.isTrue(diff.patchTruncated)
        }),
      ),
    20_000,
  )
})
