import { assert, describe, it } from '@effect/vitest'
import { Reveal } from '@notrecode/host/reveal'
import { withInvocation } from '@notrecode/kernel/invocation'
import { Effect } from 'effect'
import { fsReveal } from '../src/contracts.ts'
import { pageToOpen } from '../src/reveal-file.ts'
import { agentIn, alice, workspace } from './harness.ts'

/**
 * A file reference's Show in Finder (owner 2026-12-04): `fs.reveal` opens the server's file manager, so it refuses every
 * caller but the installation's own user and every path outside the workspace before any process starts. The success
 * path opens a real window, so it is proven by hand and in the browser, not here.
 */
describe('fs.reveal', () => {
  it.live("refuses a caller who is not the installation's own user, even for a file that exists", () =>
    Effect.gen(function* () {
      const { kernel } = yield* workspace({ files: { 'notes.md': 'hi' } })
      for (const caller of [alice, agentIn('thread-a')]) {
        const refused = yield* withInvocation(caller)(kernel.invoke(fsReveal, { path: 'notes.md', thread: 'thread-b' })).pipe(Effect.flip)
        assert.strictEqual(refused._tag, 'RevealRefused')
        if (refused._tag === 'RevealRefused') {
          assert.strictEqual(refused.reason, 'remote-caller')
          assert.include(refused.hint, 'machine notrecode runs on')
        }
      }
    }),
  )

  it.live('refuses a path outside the workspace, through `..`, an absolute path or a symbolic link', () =>
    Effect.gen(function* () {
      const { kernel, fs, path, root } = yield* workspace({ files: { 'inside.txt': 'x' } })
      const outside = yield* fs.makeTempDirectoryScoped({ prefix: 'tools-core-outside-' })
      yield* fs.writeFileString(path.join(outside, 'secret.txt'), 'no')
      yield* fs.symlink(outside, path.join(root, 'escape'))
      for (const target of ['../secret.txt', path.join(outside, 'secret.txt'), 'escape/secret.txt']) {
        const refused = yield* kernel.invoke(fsReveal, { path: target }).pipe(Effect.flip)
        assert.strictEqual(refused._tag, 'PathOutsideWorkspace', target)
      }
    }),
  )

  it.live('names a file that is gone instead of opening its folder', () =>
    Effect.gen(function* () {
      const { kernel } = yield* workspace()
      const refused = yield* kernel.invoke(fsReveal, { path: 'moved.md' }).pipe(Effect.flip)
      assert.strictEqual(refused._tag, 'FileNotFound')
    }),
  )

  it.live('opens only a page in the default browser: a file of another type can run when opened', () =>
    Effect.gen(function* () {
      const { kernel } = yield* workspace({ files: { 'run.command': 'echo hi', 'notes.md': 'hi' } })
      for (const path of ['run.command', 'notes.md', 'page.html.command']) {
        const refused = yield* kernel.invoke(fsReveal, { path, open: true }).pipe(Effect.flip)
        assert.strictEqual(refused._tag, 'RevealRefused', path)
        if (refused._tag === 'RevealRefused') assert.strictEqual(refused.reason, 'not-a-page', path)
      }
      const outside = yield* kernel.invoke(fsReveal, { path: '../report.html', open: true }).pipe(Effect.flip)
      assert.strictEqual(outside._tag, 'PathOutsideWorkspace', 'a page outside the workspace is refused as Show in Finder refuses it')
    }),
  )

  it.live('judges the file a link leads to, not the name asked for: a link or a folder named like a page is not opened', () =>
    Effect.gen(function* () {
      const { kernel, fs, path, root } = yield* workspace({ files: { 'run.command': 'echo hi', 'other.html': '<p>hi</p>' } })
      yield* fs.symlink(path.join(root, 'run.command'), path.join(root, 'page.html'))
      yield* fs.makeDirectory(path.join(root, 'folder.html'))
      for (const asked of ['page.html', 'folder.html']) {
        const refused = yield* kernel.invoke(fsReveal, { path: asked, open: true }).pipe(Effect.flip)
        assert.strictEqual(refused._tag, 'RevealRefused', asked)
        if (refused._tag === 'RevealRefused') assert.strictEqual(refused.reason, 'not-a-page', asked)
      }
      yield* fs.symlink(path.join(root, 'other.html'), path.join(root, 'linked.html'))
      const opened = yield* pageToOpen(fs, 'linked.html', path.join(root, 'linked.html'))
      const real = yield* fs.realPath(path.join(root, 'other.html'))
      assert.strictEqual(opened, real)
      assert.deepStrictEqual(Reveal.openCommand({ platform: 'darwin', file: opened }).args, [real], 'the command opens the page the link leads to')
    }),
  )

  it('opens a page in the application its type has, on each platform', () => {
    const file = '/work/app/report.html'
    assert.deepStrictEqual(Reveal.openCommand({ platform: 'darwin', file }), { command: '/usr/bin/open', args: [file] })
    assert.deepStrictEqual(Reveal.openCommand({ platform: 'win32', file }), { command: 'C:\\Windows\\explorer.exe', args: [file] })
    assert.deepStrictEqual(Reveal.openCommand({ platform: 'linux', file }), { command: '/usr/bin/xdg-open', args: [file] })
  })

  it('selects the file in Finder and Explorer, and opens its folder on Linux', () => {
    const at = { file: '/work/app/notes.md', folder: '/work/app' }
    assert.deepStrictEqual(Reveal.command({ platform: 'darwin', ...at }), { command: '/usr/bin/open', args: ['-R', at.file] })
    assert.deepStrictEqual(Reveal.command({ platform: 'win32', ...at }), { command: 'C:\\Windows\\explorer.exe', args: [`/select,${at.file}`] })
    assert.deepStrictEqual(Reveal.command({ platform: 'linux', ...at }), { command: '/usr/bin/xdg-open', args: [at.folder] })
  })
})
