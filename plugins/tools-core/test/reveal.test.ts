import { assert, describe, it } from '@effect/vitest'
import { Reveal } from '@notrecode/host/reveal'
import { withInvocation } from '@notrecode/kernel/invocation'
import { Effect } from 'effect'
import { fsReveal } from '../src/contracts.ts'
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

  it('selects the file in Finder and Explorer, and opens its folder on Linux', () => {
    const at = { file: '/work/app/notes.md', folder: '/work/app' }
    assert.deepStrictEqual(Reveal.command({ platform: 'darwin', ...at }), { command: '/usr/bin/open', args: ['-R', at.file] })
    assert.deepStrictEqual(Reveal.command({ platform: 'win32', ...at }), { command: 'C:\\Windows\\explorer.exe', args: [`/select,${at.file}`] })
    assert.deepStrictEqual(Reveal.command({ platform: 'linux', ...at }), { command: '/usr/bin/xdg-open', args: [at.folder] })
  })
})
