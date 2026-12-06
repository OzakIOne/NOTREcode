import { HtmlCommand } from '@effect/ui/html'
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import FilesIsland, { Files, FilesMessage, FilesNoDeps, filesUrl, ListFolder, OpenFile, SaveFile, StartFiles } from '../src/ui/files.ts'
import { filesMentionSource, filesOpenCommand, filesPanel } from '../src/ui-metadata.ts'

/**
 * The Files panel (dshfiles' editor, `plans/work/dsh-gap-2026-12-04.md` row 4): the scenes drive the component one press
 * at a time and assert the operation each press asks for; `fs-browse.test.ts` proves the operations themselves.
 */

const root = [
  { name: 'src', kind: 'directory', ignored: false },
  { name: 'dist', kind: 'directory', ignored: true },
  { name: 'README.md', kind: 'file', ignored: false },
] as const

const src = [{ name: 'index.ts', kind: 'file', ignored: false }] as const

/** A panel of thread `t1` with its root folder listed. */
const opened = (thread = 't1') =>
  Effect.map(HtmlScene.make(FilesNoDeps, {}), s =>
    s
      .resolve(StartFiles, FilesMessage.Started({ thread, file: '', line: 0 }))
      .resolve(ListFolder, FilesMessage.Listed({ path: '', entries: root, truncated: false })),
  )

describe('the Files panel', () => {
  it('is a per-thread panel kind drawn by the tools-core island', () => {
    assert.deepInclude(filesPanel, { plugin: 'tools-core', id: 'files', multiple: true })
    assert.deepStrictEqual(filesPanel.params, ['threadId', 'path', 'line'])
    assert.deepStrictEqual(filesPanel.source, { _tag: 'Island', module: '@maocode/tools-core/ui/files' })
    assert.strictEqual(FilesIsland.component, Files)
  })

  // Open from anywhere: a file mention's chip offers Open in Files, a typed page command an agent may run too.
  it('opens from a file mention at that path, through one page command', () => {
    assert.deepInclude(filesOpenCommand, { id: 'page.toolscore.files.open', authority: 'any' })
    assert.deepStrictEqual(filesOpenCommand.run, {
      _tag: 'OpenPanel',
      kind: 'files',
      params: { threadId: '{threadId}', path: '{input.path}', line: '{input.line}' },
    })
    assert.deepInclude(filesMentionSource.chip.actions, { label: 'Open in Files', command: 'page.toolscore.files.open', input: { path: '{target}' } })
  })

  it.effect('lists the tree a folder at a time, opens a file with line numbers and selects a line in its URL state', () =>
    Effect.gen(function* () {
      const s = yield* opened()
      s.expect(Locator.attr('data-files-folder', 'src'))
        .toExist()
        .expect(Locator.attr('data-files-file', 'README.md'))
        .toExist()
        .click(Locator.attr('data-files-folder', 'src'))
        .expectExact(ListFolder.make({ thread: 't1', path: 'src' }))
        .resolve(ListFolder, FilesMessage.Listed({ path: 'src', entries: src, truncated: false }))
        .click(Locator.attr('data-files-file', 'src/index.ts'))
        .expectExact(filesUrl.save({ file: 'src/index.ts', line: '' }, 'push'), OpenFile.make({ thread: 't1', path: 'src/index.ts' }))
        .resolve(filesUrl.writing, undefined)
        .resolve(OpenFile, FilesMessage.Opened({ path: 'src/index.ts', text: 'const a = 1\nconst b = 2\n', bytes: 24 }))
        .expect(Locator.attr('data-files-line'))
        .toHaveCount(2)
        .expect(Locator.attr('data-files-file', 'src/index.ts'))
        .toHaveAttribute('aria-current', 'true')
        .click(Locator.attr('aria-label', 'Line 2'))
        .expectExact(filesUrl.save({ line: '2' }))
        .resolve(filesUrl.writing, undefined)
        .expect(Locator.attr('data-files-status'))
        .toHaveText(/src\/index\.ts:2/u)
    }),
  )

  // Writing-plugins rule 7: two panels of the kind keep their own tree, file and line.
  it.effect('two panels keep their own state: opening a file in one leaves the other’s tree and file alone', () =>
    Effect.gen(function* () {
      const first = yield* opened('t1')
      const second = yield* opened('t1')
      first
        .click(Locator.attr('data-files-file', 'README.md'))
        .resolve(filesUrl.writing, undefined)
        .resolve(OpenFile, FilesMessage.Opened({ path: 'README.md', text: '# Hello\n', bytes: 8 }))
        .click(Locator.attr('data-files-folder', 'src'))
        .resolve(ListFolder, FilesMessage.Listed({ path: 'src', entries: src, truncated: false }))
      first.expect(Locator.attr('data-files-viewer', 'README.md')).toExist()
      first.expect(Locator.attr('data-files-file', 'src/index.ts')).toExist()
      second.expect(Locator.attr('data-files-viewer')).toBeAbsent()
      second.expect(Locator.attr('data-files-file', 'src/index.ts')).toBeAbsent()
      second.expect(Locator.attr('data-files-node', 'src')).toHaveAttribute('aria-expanded', 'false')
    }),
  )

  it.effect('opens the file its opener named with its folders revealed, and scrolls to the line', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(FilesNoDeps, {})
      s.resolve(StartFiles, FilesMessage.Started({ thread: 't1', file: 'src/index.ts', line: 2 }))
        .expectHas(OpenFile)
        .resolve(ListFolder, FilesMessage.Listed({ path: '', entries: root, truncated: false }))
        .resolve(ListFolder, FilesMessage.Listed({ path: 'src', entries: src, truncated: false }))
        .resolve(OpenFile, FilesMessage.Opened({ path: 'src/index.ts', text: 'a\nb\nc\n', bytes: 6 }))
        .resolve(HtmlCommand.ScrollIntoView, { found: true })
        .expect(Locator.attr('data-files-node', 'src'))
        .toHaveAttribute('aria-expanded', 'true')
        .expect(Locator.attr('data-files-status'))
        .toHaveText(/src\/index\.ts:2/u)
    }),
  )

  it.effect('edits and saves with ⌘S, and offers Reload or Overwrite when an agent changed the file since', () =>
    Effect.gen(function* () {
      const s = yield* opened()
      s.click(Locator.attr('data-files-file', 'README.md'))
        .resolve(filesUrl.writing, undefined)
        .resolve(OpenFile, FilesMessage.Opened({ path: 'README.md', text: '# Hello\n', bytes: 8 }))
        .click(Locator.attr('data-files-action', 'edit'))
        .expect(Locator.attr('data-files-action', 'save'))
        .toBeDisabled()
        .type(Locator.attr('data-files-editor', 'README.md'), '# Hello, world\n')
        .expect(Locator.attr('data-files-state'))
        .toHaveText('Unsaved')
        .keydown(Locator.attr('data-files-editor', 'README.md'), 's', { meta: true })
        .expectExact(SaveFile.make({ thread: 't1', path: 'README.md', text: '# Hello, world\n', overwrite: false }))
        .resolve(SaveFile, FilesMessage.SaveConflict())
        .expect(Locator.attr('data-files-conflict'))
        .toExist()
        .click(Locator.attr('data-files-action', 'overwrite'))
        .expectExact(SaveFile.make({ thread: 't1', path: 'README.md', text: '# Hello, world\n', overwrite: true }))
        .resolve(SaveFile, FilesMessage.Saved({ path: 'README.md', text: '# Hello, world\n' }))
        .expect(Locator.attr('data-files-viewer', 'README.md'))
        .toHaveText(/Hello, world/u)
        .expect(Locator.attr('data-files-state'))
        .toHaveText('Saved')
    }),
  )

  it.effect('says which thread to open from when it has none, and reads nothing', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(FilesNoDeps, {})
      s.resolve(StartFiles, FilesMessage.Refused({ hint: 'Open Files from a thread: it shows that thread’s workspace.' }))
        .expect(Locator.text('Open Files from a thread: it shows that thread’s workspace.'))
        .toExist()
        .expectNone()
    }),
  )
})
