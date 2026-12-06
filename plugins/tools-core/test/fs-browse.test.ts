import { assert, describe, it } from '@effect/vitest'
import { contribute, CurrentInvocation, definePlugin, withInvocation } from '@maocode/kernel'
import { Effect } from 'effect'
import { fsList, fsReadText, fsWrite, workspaceRoot } from '../src/contracts.ts'
import { agentIn, alice, workspace } from './harness.ts'

/**
 * The web file viewer's reads and its save (`plans/work/dsh-gap-2026-12-04.md` row 4, dshfiles' `editor`): `fs.list`
 * draws one folder of the tree, `fs.readText` opens a file whole, and `fs.write` saves it back. The page carries no
 * thread of its own, so each names the thread whose workspace it shows; an agent's call keeps its own thread.
 */
describe('fs.list', () => {
  it.live('lists one folder, folders first, dims ignored entries and leaves VCS metadata out', () =>
    Effect.gen(function* () {
      const { kernel, fs, path, root } = yield* workspace({
        files: { 'b.ts': '', 'a.md': '', 'src/index.ts': '', 'dist/out.js': '', '.gitignore': 'dist/\n*.log\n', 'debug.log': '', 'node_modules/x/i.js': '' },
      })
      yield* fs.makeDirectory(path.join(root, '.jj'))
      const listed = yield* kernel.invoke(fsList, {})
      assert.strictEqual(listed.path, '.')
      assert.deepStrictEqual(
        listed.entries.map(entry => `${entry.kind}:${entry.name}${entry.ignored ? ' (ignored)' : ''}`),
        [
          'directory:dist (ignored)',
          'directory:node_modules (ignored)',
          'directory:src',
          'file:.gitignore',
          'file:a.md',
          'file:b.ts',
          'file:debug.log (ignored)',
        ],
      )
      assert.deepStrictEqual({ total: listed.total, truncated: listed.truncated }, { total: 7, truncated: false })
      const nested = yield* kernel.invoke(fsList, { path: 'src' })
      assert.deepStrictEqual(nested, { path: 'src', entries: [{ name: 'index.ts', kind: 'file', ignored: false }], total: 1, truncated: false })
      const file = yield* Effect.flip(kernel.invoke(fsList, { path: 'a.md' }))
      assert.strictEqual(file._tag, 'NotAFile')
      const outside = yield* Effect.flip(kernel.invoke(fsList, { path: '..' }))
      assert.strictEqual(outside._tag, 'PathOutsideWorkspace')
    }),
  )

  it.live('lists and reads in the named thread’s workspace for a call without a thread, never for an agent in another thread', () =>
    Effect.gen(function* () {
      const other = yield* workspace({ files: { 'only-b.txt': 'from b' } })
      const main = yield* other.fs.makeTempDirectoryScoped({ prefix: 'tools-core-main-' })
      const perThread = definePlugin({
        id: 'per-thread-root',
        version: '1.0.0',
        setup: Effect.succeed([
          contribute(workspaceRoot).impl({
            name: 'per-thread',
            strength: 'normal',
            run: () => Effect.map(CurrentInvocation, invocation => ({ root: invocation.scope.thread === 'thread-b' ? other.root : main })),
          }),
        ]),
      })
      const { kernel } = yield* workspace({ plugins: [perThread], root: main })
      const listed = yield* kernel.invoke(fsList, { thread: 'thread-b' }).pipe(withInvocation(alice))
      assert.deepStrictEqual(
        listed.entries.map(entry => entry.name),
        ['only-b.txt'],
      )
      const read = yield* kernel.invoke(fsReadText, { path: 'only-b.txt', thread: 'thread-b' }).pipe(withInvocation(alice))
      assert.strictEqual(read.text, 'from b')
      const agent = yield* kernel.invoke(fsList, { thread: 'thread-b' }).pipe(withInvocation(agentIn('thread-a')))
      assert.deepStrictEqual(agent.entries, [])
    }),
  )
})

describe('fs.readText and fs.write from the page', () => {
  it.live('opens a file whole and saves it back, refusing a save over a change made since the read', () =>
    Effect.gen(function* () {
      const { kernel, fs, path, root } = yield* workspace({ files: { 'notes.md': '1: not a line number\nsecond\n' } })
      const opened = yield* kernel.invoke(fsReadText, { path: 'notes.md' }).pipe(withInvocation(alice))
      assert.strictEqual(opened.text, '1: not a line number\nsecond\n')
      assert.strictEqual(opened.bytes, 28)
      assert.isNotNull(opened.modifiedAt)
      const saved = yield* kernel.invoke(fsWrite, { path: 'notes.md', content: 'edited\n' }).pipe(withInvocation(alice))
      assert.strictEqual(saved.created, false)
      // Someone else (an agent turn) changes the file after the page read it: the next save refuses instead of losing it.
      yield* fs.writeFileString(path.join(root, 'notes.md'), 'agent wrote this, a longer line\n')
      const stale = yield* Effect.flip(kernel.invoke(fsWrite, { path: 'notes.md', content: 'mine\n' }).pipe(withInvocation(alice)))
      assert.isTrue(stale._tag === 'FileNotRead' && stale.reason === 'changed-since-read')
      const binary = yield* Effect.flip(kernel.invoke(fsReadText, { path: 'blob.bin' }))
      assert.strictEqual(binary._tag, 'FileNotFound')
      yield* fs.writeFile(path.join(root, 'blob.bin'), new Uint8Array([1, 0, 2]))
      const refused = yield* Effect.flip(kernel.invoke(fsReadText, { path: 'blob.bin' }))
      assert.strictEqual(refused._tag, 'BinaryFile')
    }),
  )

  it.live('a page read never hands the named thread’s agent a receipt for a blind write', () =>
    Effect.gen(function* () {
      const { kernel } = yield* workspace({ files: { 'shared.md': 'one\n' } })
      yield* kernel.invoke(fsReadText, { path: 'shared.md', thread: 'thread-a' }).pipe(withInvocation(alice))
      const agent = yield* Effect.flip(kernel.invoke(fsWrite, { path: 'shared.md', content: 'blind\n' }).pipe(withInvocation(agentIn('thread-a'))))
      assert.isTrue(agent._tag === 'FileNotRead' && agent.reason === 'never-read')
    }),
  )
})
