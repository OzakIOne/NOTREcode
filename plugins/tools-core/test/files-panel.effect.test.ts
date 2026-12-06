import { Subscription } from '@effect/ui'
import { HtmlCommand } from '@effect/ui/html'
import { HtmlScene } from '@effect/ui/html/testing'
import { Menu, MenuEvents } from '@effect/ui-kit'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { IslandEvents } from '@maocode/web-plugin'
import { viewer } from '@maocode/web-plugin/viewer'
import { Effect, Option, Schema } from 'effect'
import FilesIsland, {
  Files,
  FilesMessage,
  FilesNoDeps,
  filesUrl,
  HighlightFile,
  ListFolder,
  OpenFile,
  parseQuery,
  LoadChanges,
  SaveFile,
  SearchFiles,
  StartFiles,
} from '../src/ui/files.ts'
import { filesMentionSource, filesOpenCommand, filesPanel, filesPathOpener } from '../src/ui-metadata.ts'
import { UiContribution } from '@maocode/runtime-contracts/ui'
import { pathOpening } from '@maocode/web-plugin/path-openers'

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

/** A thread with nothing changed against its base yet. */
const unchanged = FilesMessage.LoadedChanges({ files: [], note: '' })

/**
 * A page that speaks for an invitation's guest (`web.guestLogin` mints `guest:<invite>:<n>`), put back whatever the test
 * does: a guest is not the installation's owner, and the two host operations behind the file actions refuse one.
 */
const onGuestPage = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.suspend(() => {
    const owner = viewer.participant
    viewer.participant = Option.some('guest:invite-1:1')
    return Effect.ensuring(
      effect,
      Effect.sync(() => {
        viewer.participant = owner
      }),
    )
  })

/** A panel of thread `t1` with its root folder listed. */
const opened = (thread = 't1') =>
  Effect.map(HtmlScene.make(FilesNoDeps, {}), s =>
    s
      .resolve(StartFiles, FilesMessage.Started({ thread, file: '', line: 0, diff: false }))
      .resolve(LoadChanges, unchanged)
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
      params: { threadId: '{input.thread}', path: '{input.path}', line: '{input.line}' },
    })
    assert.deepInclude(filesMentionSource.chip.actions, { label: 'Open in Files', command: 'page.toolscore.files.open', input: { path: '{target}' } })
  })

  // A linked path, a review diff head, a failing test's location and a Problems row run the highest-priority opener:
  // Files claims every path above host-open's editor (priority 0), on the thread the link sits in.
  it('opens every path a page links, on the link\u2019s thread and line, above the editor', () => {
    assert.deepStrictEqual(Schema.decodeUnknownSync(UiContribution)(filesPathOpener), filesPathOpener)
    assert.strictEqual(filesPathOpener.command, filesOpenCommand.id)
    const editor = {
      _tag: 'PathOpener',
      plugin: 'host-open',
      id: 'editor',
      title: 'Open in editor',
      command: 'page.hostopen.path',
      input: { thread: '{threadId}', path: '{path}', line: '{line}' },
    } as const
    const opening = pathOpening({ openers: [editor, filesPathOpener], facts: { path: 'src/a.ts', line: 42, threadId: 't2' } })
    assert.deepStrictEqual(opening, { title: 'Open in Files', command: 'page.toolscore.files.open', input: { thread: 't2', path: 'src/a.ts', line: 42 } })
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
        .expectExact(filesUrl.save({ file: 'src/index.ts', line: '', diff: '' }, 'push'), OpenFile.make({ thread: 't1', path: 'src/index.ts' }))
        .resolve(filesUrl.writing, undefined)
        .resolve(OpenFile, FilesMessage.Opened({ path: 'src/index.ts', text: 'const a = 1\nconst b = 2\n', bytes: 24 }))
        .expect(Locator.attr('data-files-line'))
        .toHaveCount(2)
        // The one highlighter the timeline's code blocks use (`@maocode/web-plugin/highlight`) colours the file in place.
        .expectExact(HighlightFile.make({ path: 'src/index.ts', text: 'const a = 1\nconst b = 2\n' }))
        .resolve(
          HighlightFile,
          FilesMessage.Highlighted({
            path: 'src/index.ts',
            text: 'const a = 1\nconst b = 2\n',
            lines: [
              [
                { text: 'const', tone: 'keyword' },
                { text: ' a = ', tone: null },
                { text: '1', tone: 'constant' },
              ],
              [{ text: 'const b = 2', tone: null }],
            ],
          }),
        )
        .expect(Locator.inside(Locator.attr('data-files-line', '1'), Locator.attr('data-tone', 'keyword')))
        .toHaveText('const')
        .expect(Locator.attr('data-files-line', '1'))
        .toHaveText(/const a = 1/u)
        .expect(Locator.attr('data-files-file', 'src/index.ts'))
        .toHaveAttribute('aria-current', 'true')
        .click(Locator.attr('aria-label', 'Line 2'))
        .expectExact(filesUrl.save({ line: '2' }))
        .resolve(filesUrl.writing, undefined)
        .expect(Locator.attr('data-files-viewer', 'src/index.ts'))
        .toHaveAttribute('data-files-selected-line', '2')
    }),
  )

  // GitHub's code view and VS Code put the tree beside the file; a narrow pane (a phone, a thin dock) shows one at a
  // time, as GitHub mobile does: a file replaces the tree, Back returns to it.
  it.effect('shows the file beside the tree, and in a narrow pane takes turns with it: a file replaces the tree, Back returns', () =>
    Effect.gen(function* () {
      const s = yield* opened()
      s.expect(Locator.attr('data-files-panel', 't1'))
        .toHaveAttribute('data-files-pane', 'tree')
        .click(Locator.attr('data-files-file', 'README.md'))
        .resolve(filesUrl.writing, undefined)
        .resolve(OpenFile, FilesMessage.Opened({ path: 'README.md', text: '# Hello\n', bytes: 8 }))
        .resolve(HighlightFile, FilesMessage.Highlighted({ path: 'README.md', text: '# Hello\n', lines: null }))
        .expect(Locator.attr('data-files-panel', 't1'))
        .toHaveAttribute('data-files-pane', 'file')
        .expect(Locator.attr('data-files-tree-column'))
        .toExist()
        .click(Locator.attr('data-files-action', 'back'))
        .resolve(HtmlCommand.Focus, { found: true })
        .expect(Locator.attr('data-files-panel', 't1'))
        .toHaveAttribute('data-files-pane', 'tree')
    }),
  )

  // GitHub's Go to file at the top of the tree, with VS Code's Quick Open keys: ⌘P from anywhere in the panel, the
  // ranked paths of the panel's thread replace the tree while there is text, ↑↓ Enter open, `path:42` lands on a line.
  it.effect('goes to a file by name with ⌘P: ranked paths of the thread, arrow keys, Enter opens it at the line typed', () =>
    Effect.gen(function* () {
      const s = yield* opened()
      const query = Locator.attr('data-files-query')
      s.keydown(Locator.attr('data-files-folder', 'src'), 'p', { meta: true })
        .expectDefaultPrevented()
        .resolve(HtmlCommand.Focus, { found: true })
        .resolve(HtmlCommand.Select, { found: true })
        .type(query, 'idx:2')
        .expectExact(SearchFiles.make({ thread: 't1', query: 'idx' }))
        .resolve(SearchFiles, FilesMessage.FoundFiles({ query: 'idx', paths: ['src/index.ts', 'test/index.test.ts'] }))
        .expect(Locator.attr('data-files-tree'))
        .toBeAbsent()
        .expect(Locator.attr('data-files-result', 'src/index.ts'))
        .toHaveAttribute('aria-selected', 'true')
        .keydown(query, 'ArrowDown')
        .expect(Locator.attr('data-files-result', 'test/index.test.ts'))
        .toHaveAttribute('aria-selected', 'true')
        .keydown(query, 'ArrowUp')
        .keydown(query, 'Enter')
        .expectExact(
          filesUrl.save({ file: 'src/index.ts', line: '2', diff: '' }, 'push'),
          OpenFile.make({ thread: 't1', path: 'src/index.ts' }),
          ListFolder.make({ thread: 't1', path: 'src' }),
        )
        .resolve(filesUrl.writing, undefined)
        .resolve(ListFolder, FilesMessage.Listed({ path: 'src', entries: src, truncated: false }))
        .resolve(OpenFile, FilesMessage.Opened({ path: 'src/index.ts', text: 'a\nb\n', bytes: 4 }))
        .resolve(HighlightFile, FilesMessage.Highlighted({ path: 'src/index.ts', text: 'a\nb\n', lines: null }))
        .resolve(HtmlCommand.ScrollIntoView, { found: true })
        .expect(Locator.attr('data-files-tree'))
        .toExist()
        .expect(Locator.attr('data-files-viewer', 'src/index.ts'))
        .toHaveAttribute('data-files-selected-line', '2')
        .expect(Locator.attr('data-files-panel', 't1'))
        .toHaveAttribute('data-files-pane', 'file')
      assert.deepStrictEqual(parseQuery('src/a.ts:42'), { path: 'src/a.ts', line: 42 })
      assert.deepStrictEqual(parseQuery(':7'), { path: '', line: 7 })
      assert.deepStrictEqual(parseQuery('a.ts'), { path: 'a.ts', line: 0 })
    }),
  )

  // VS Code's find box: ⌘F from anywhere in the panel, every match marked over the colours, `n of m`, Enter and ⇧Enter
  // step and wrap, Esc closes and keeps the text for next time.
  it.effect('finds in the open file with ⌘F: marks every match, counts them, steps and wraps with Enter and ⇧Enter', () =>
    Effect.gen(function* () {
      const text = 'retry once\nno match\nRetry twice\n'
      const s = yield* opened()
      const find = Locator.attr('data-files-find-input')
      s.click(Locator.attr('data-files-file', 'README.md'))
        .resolve(filesUrl.writing, undefined)
        .resolve(OpenFile, FilesMessage.Opened({ path: 'README.md', text, bytes: text.length }))
        .resolve(HighlightFile, FilesMessage.Highlighted({ path: 'README.md', text, lines: null }))
        .keydown(Locator.attr('data-files-viewer', 'README.md'), 'f', { ctrl: true })
        .expectDefaultPrevented()
        .resolve(HtmlCommand.Focus, { found: true })
        .resolve(HtmlCommand.Select, { found: true })
        .type(find, 'retry')
        .resolve(HtmlCommand.ScrollIntoView, { found: true })
        .expect(Locator.attr('data-files-match'))
        .toHaveCount(2)
        .expect(Locator.attr('data-files-find-count'))
        .toHaveText('1 of 2')
        .expect(Locator.inside(Locator.attr('data-files-line', '3'), Locator.attr('data-files-match', '1')))
        .toHaveText('Retry')
        .keydown(find, 'Enter')
        .resolve(HtmlCommand.ScrollIntoView, { found: true })
        .expect(Locator.attr('data-files-find-count'))
        .toHaveText('2 of 2')
        .keydown(find, 'Enter')
        .resolve(HtmlCommand.ScrollIntoView, { found: true })
        .expect(Locator.attr('data-files-find-count'))
        .toHaveText('1 of 2')
        .keydown(find, 'Enter', { shift: true })
        .resolve(HtmlCommand.ScrollIntoView, { found: true })
        .expect(Locator.attr('data-files-find-count'))
        .toHaveText('2 of 2')
        .keydown(find, 'Escape')
        .expect(Locator.attr('data-files-find'))
        .toBeAbsent()
        .expect(Locator.attr('data-files-match'))
        .toBeAbsent()
    }),
  )

  // The thread's change against its base (reviews.threadDiff): VS Code's explorer letters and folder dots, Zed's gutter
  // bars and expanded hunks, GitHub's `+N −M` and its pull request file tree. Without the reviews plugin, none of it.
  it.effect('shows what the thread changed against its base: tree letters, gutter marks, the change inline and a changed-files list', () =>
    Effect.gen(function* () {
      const text = 'a\nB2\nc\n'
      const change = {
        path: 'src/index.ts',
        status: 'modified',
        additions: 1,
        deletions: 2,
        binary: false,
        hunks: [
          {
            newStart: 1,
            newLines: 3,
            lines: [
              { kind: 'context', text: 'a', oldLine: 1, newLine: 1 },
              { kind: 'delete', text: 'b', oldLine: 2, newLine: null },
              { kind: 'delete', text: 'b again', oldLine: 3, newLine: null },
              { kind: 'add', text: 'B2', oldLine: null, newLine: 2 },
              { kind: 'context', text: 'c', oldLine: 4, newLine: 3 },
            ],
          },
        ],
      } as const
      const s = yield* HtmlScene.make(FilesNoDeps, {})
      s.resolve(StartFiles, FilesMessage.Started({ thread: 't1', file: '', line: 0, diff: false }))
        .resolve(ListFolder, FilesMessage.Listed({ path: '', entries: root, truncated: false }))
        .resolve(LoadChanges, FilesMessage.LoadedChanges({ files: [change], note: '' }))
        .expect(Locator.attr('data-files-holds-changes'))
        .toHaveCount(1)
        .click(Locator.attr('data-files-action', 'changed'))
        .expect(Locator.attr('data-files-tree'))
        .toBeAbsent()
        .click(Locator.attr('data-files-change', 'src/index.ts'))
        .expectExact(
          filesUrl.save({ file: 'src/index.ts', line: '', diff: '1' }, 'push'),
          OpenFile.make({ thread: 't1', path: 'src/index.ts' }),
          ListFolder.make({ thread: 't1', path: 'src' }),
        )
        .resolve(filesUrl.writing, undefined)
        .resolve(ListFolder, FilesMessage.Listed({ path: 'src', entries: src, truncated: false }))
        .resolve(OpenFile, FilesMessage.Opened({ path: 'src/index.ts', text, bytes: text.length }))
        .resolve(HighlightFile, FilesMessage.Highlighted({ path: 'src/index.ts', text, lines: null }))
        .expect(Locator.attr('data-files-viewer', 'src/index.ts'))
        .toHaveAttribute('data-files-diff', 'true')
        .expect(Locator.attr('data-files-deleted'))
        .toHaveCount(2)
        .expect(Locator.attr('data-files-deleted', '3'))
        .toHaveText(/b again/u)
        .expect(Locator.attr('data-files-line', '2'))
        .toHaveAttribute('data-files-added', 'true')
        .expect(Locator.attr('data-files-action', 'diff'))
        .toHaveText(/\+1\s*−2/u)
        .click(Locator.attr('data-files-action', 'diff'))
        .expectExact(filesUrl.save({ diff: '' }))
        .resolve(filesUrl.writing, undefined)
        .expect(Locator.attr('data-files-deleted'))
        .toBeAbsent()
        .expect(Locator.attr('data-files-removed-above', '2'))
        .toExist()
        .click(Locator.attr('data-files-action', 'changed'))
        .expect(Locator.attr('data-files-status', 'modified'))
        .toHaveText('M')
    }),
  )

  it.effect('without the reviews plugin it draws no change marks and keeps working', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(FilesNoDeps, {})
      s.resolve(StartFiles, FilesMessage.Started({ thread: 't1', file: '', line: 0, diff: false }))
        .resolve(ListFolder, FilesMessage.Listed({ path: '', entries: root, truncated: false }))
        .resolve(LoadChanges, FilesMessage.ChangesFailed({ message: 'reviews.threadDiff: no such operation' }))
        .expect(Locator.attr('data-files-action', 'changed'))
        .toBeAbsent()
        .expect(Locator.attr('data-files-file', 'README.md'))
        .toExist()
    }),
  )

  // VS Code's breadcrumbs and GitHub's path: each folder of the open file is a button that shows it in the tree.
  it.effect('names the open file by its path, one button per folder that reveals the folder in the tree', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(FilesNoDeps, {})
      s.resolve(StartFiles, FilesMessage.Started({ thread: 't1', file: 'src/index.ts', line: 0, diff: false }))
        .resolve(LoadChanges, unchanged)
        .resolve(ListFolder, FilesMessage.Listed({ path: '', entries: root, truncated: false }))
        .resolve(ListFolder, FilesMessage.Listed({ path: 'src', entries: src, truncated: false }))
        .resolve(OpenFile, FilesMessage.Opened({ path: 'src/index.ts', text: 'a\n', bytes: 2 }))
        .resolve(HighlightFile, FilesMessage.Highlighted({ path: 'src/index.ts', text: 'a\n', lines: null }))
        .expect(Locator.attr('data-files-crumb-file'))
        .toHaveText('index.ts')
        .click(Locator.attr('data-files-folder', 'src'))
        .expect(Locator.attr('data-files-node', 'src'))
        .toHaveAttribute('aria-expanded', 'false')
        .click(Locator.attr('data-files-crumb', 'src'))
        .resolve(HtmlCommand.Focus, { found: true })
        .expect(Locator.attr('data-files-node', 'src'))
        .toHaveAttribute('aria-expanded', 'true')
        .expect(Locator.attr('data-files-folder', 'src'))
        .toHaveAttribute('tabindex', '0')
        .expect(Locator.attr('data-files-panel', 't1'))
        .toHaveAttribute('data-files-pane', 'tree')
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
        .resolve(HighlightFile, FilesMessage.Highlighted({ path: 'README.md', text: '# Hello\n', lines: null }))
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
      s.resolve(StartFiles, FilesMessage.Started({ thread: 't1', file: 'src/index.ts', line: 2, diff: false }))
        .resolve(LoadChanges, unchanged)
        .expectHas(OpenFile)
        .resolve(ListFolder, FilesMessage.Listed({ path: '', entries: root, truncated: false }))
        .resolve(ListFolder, FilesMessage.Listed({ path: 'src', entries: src, truncated: false }))
        .resolve(OpenFile, FilesMessage.Opened({ path: 'src/index.ts', text: 'a\nb\nc\n', bytes: 6 }))
        .resolve(HighlightFile, FilesMessage.Highlighted({ path: 'src/index.ts', text: 'a\nb\nc\n', lines: null }))
        .resolve(HtmlCommand.ScrollIntoView, { found: true })
        .expect(Locator.attr('data-files-node', 'src'))
        .toHaveAttribute('aria-expanded', 'true')
        .expect(Locator.attr('data-files-viewer', 'src/index.ts'))
        .toHaveAttribute('data-files-selected-line', '2')
    }),
  )

  // VS Code reloads an open file an agent or a build changed under it, keeps the reader's place, and refreshes the tree;
  // a file being edited keeps the person's draft (Save then offers Reload or Overwrite).
  it.effect('follows the open file and the open folders on disk, reloading in place and never over a draft', () =>
    Effect.gen(function* () {
      const fileKey = Subscription.keyOf('files-watch', ['t1', 'src/index.ts'])
      const changed = (path: string) => FilesMessage.Watched({ path, event: { _tag: 'Changed' } })
      const s = yield* HtmlScene.make(FilesNoDeps, {})
      s.resolve(StartFiles, FilesMessage.Started({ thread: 't1', file: 'src/index.ts', line: 2, diff: false }))
        .resolve(LoadChanges, unchanged)
        .expectHas(OpenFile)
        .resolve(ListFolder, FilesMessage.Listed({ path: '', entries: root, truncated: false }))
        .resolve(ListFolder, FilesMessage.Listed({ path: 'src', entries: src, truncated: false }))
        .resolve(OpenFile, FilesMessage.Opened({ path: 'src/index.ts', text: 'a\nb\nc\n', bytes: 6 }))
        .resolve(HighlightFile, FilesMessage.Highlighted({ path: 'src/index.ts', text: 'a\nb\nc\n', lines: null }))
        .resolve(HtmlCommand.ScrollIntoView, { found: true })
      assert.includeMembers([...s.subscriptions], [fileKey, Subscription.keyOf('files-watch', ['t1', '']), Subscription.keyOf('files-watch', ['t1', 'src'])])
      s.subscription(fileKey, FilesMessage.Watched({ path: 'src/index.ts', event: { _tag: 'Ready' } }))
        .expectNone()
        .subscription(fileKey, changed('src/index.ts'))
        .expectExact(OpenFile.make({ thread: 't1', path: 'src/index.ts' }), LoadChanges.make({ thread: 't1' }))
        .resolve(LoadChanges, unchanged)
        .resolve(OpenFile, FilesMessage.Opened({ path: 'src/index.ts', text: 'a\nB\nc\n', bytes: 6 }))
        .resolve(HighlightFile, FilesMessage.Highlighted({ path: 'src/index.ts', text: 'a\nB\nc\n', lines: null }))
        .expectNone()
        .expect(Locator.attr('data-files-line', '2'))
        .toHaveText(/B/u)
        .subscription(Subscription.keyOf('files-watch', ['t1', 'src']), changed('src'))
        .expectExact(ListFolder.make({ thread: 't1', path: 'src' }))
        .resolve(ListFolder, FilesMessage.Listed({ path: 'src', entries: [...src, { name: 'new.ts', kind: 'file', ignored: false }], truncated: false }))
        .expect(Locator.attr('data-files-file', 'src/new.ts'))
        .toExist()
        .click(Locator.attr('data-files-action', 'edit'))
        .resolve(HtmlCommand.Focus, { found: true })
        .subscription(fileKey, changed('src/index.ts'))
        .expectNone()
    }),
  )

  // GitHub's code view editor: Edit keeps the same view, the text box lies over the drawn lines (numbers and colours
  // stay), Esc leaves an unchanged edit; ⌘S saves, and an agent's write since offers Reload or Overwrite.
  it.effect('edits in place over the drawn lines, saves with ⌘S, and offers Reload or Overwrite when an agent changed the file since', () =>
    Effect.gen(function* () {
      const s = yield* opened()
      const editor = Locator.attr('data-files-editor', 'README.md')
      s.click(Locator.attr('data-files-file', 'README.md'))
        .resolve(filesUrl.writing, undefined)
        .resolve(OpenFile, FilesMessage.Opened({ path: 'README.md', text: '# Hello\n', bytes: 8 }))
        .resolve(HighlightFile, FilesMessage.Highlighted({ path: 'README.md', text: '# Hello\n', lines: null }))
        .click(Locator.attr('data-files-action', 'edit'))
        .resolve(HtmlCommand.Focus, { found: true })
        .expect(Locator.inside(Locator.attr('data-files-viewer', 'README.md'), editor))
        .toExist()
        .expect(Locator.attr('data-files-line', '1'))
        .toHaveText(/# Hello/u)
        .keydown(editor, 'Escape')
        .expect(editor)
        .toBeAbsent()
        .click(Locator.attr('data-files-action', 'edit'))
        .resolve(HtmlCommand.Focus, { found: true })
        .expect(Locator.attr('data-files-action', 'save'))
        .toBeDisabled()
        .type(editor, '# Hello, world\n')
        .resolve(HighlightFile, FilesMessage.Highlighted({ path: 'README.md', text: '# Hello, world\n', lines: null }))
        .expect(Locator.attr('data-files-state'))
        .toHaveText('Unsaved')
        .expect(Locator.attr('data-files-line', '1'))
        .toHaveText(/# Hello, world/u)
        .keydown(Locator.attr('data-files-editor', 'README.md'), 's', { meta: true })
        .expectExact(SaveFile.make({ thread: 't1', path: 'README.md', text: '# Hello, world\n', overwrite: false }))
        .resolve(SaveFile, FilesMessage.SaveConflict())
        .expect(Locator.attr('data-files-conflict'))
        .toExist()
        .click(Locator.attr('data-files-action', 'overwrite'))
        .expectExact(SaveFile.make({ thread: 't1', path: 'README.md', text: '# Hello, world\n', overwrite: true }))
        .resolve(SaveFile, FilesMessage.Saved({ path: 'README.md', text: '# Hello, world\n' }))
        .resolve(LoadChanges, unchanged)
        .resolve(HighlightFile, FilesMessage.Highlighted({ path: 'README.md', text: '# Hello, world\n', lines: null }))
        .expect(Locator.attr('data-files-viewer', 'README.md'))
        .toHaveText(/Hello, world/u)
        .expect(Locator.attr('data-files-state'))
        .toHaveText('Saved')
    }),
  )

  // VS Code's explorer keys: one tab stop, ↑↓ walk the visible rows, → opens a folder then enters it, ← closes it then
  // climbs to its parent, Home and End jump to the ends; Enter and Space stay the row button's own press.
  it.effect('walks the tree with the explorer keys, one tab stop that follows the cursor', () =>
    Effect.gen(function* () {
      const s = yield* opened()
      const tree = Locator.attr('data-files-tree')
      s.expect(Locator.attr('data-files-folder', 'src'))
        .toHaveAttribute('tabindex', '0')
        .expect(Locator.attr('data-files-folder', 'dist'))
        .toHaveAttribute('tabindex', '-1')
        .keydown(tree, 'ArrowDown')
        .resolve(HtmlCommand.Focus, { found: true })
        .expect(Locator.attr('data-files-folder', 'dist'))
        .toHaveAttribute('tabindex', '0')
        .keydown(tree, 'End')
        .resolve(HtmlCommand.Focus, { found: true })
        .expect(Locator.attr('data-files-file', 'README.md'))
        .toHaveAttribute('tabindex', '0')
        .keydown(tree, 'Home')
        .resolve(HtmlCommand.Focus, { found: true })
        .keydown(tree, 'ArrowRight')
        .expectExact(ListFolder.make({ thread: 't1', path: 'src' }))
        .resolve(ListFolder, FilesMessage.Listed({ path: 'src', entries: src, truncated: false }))
        .expect(Locator.attr('data-files-node', 'src'))
        .toHaveAttribute('aria-expanded', 'true')
        .keydown(tree, 'ArrowRight')
        .resolve(HtmlCommand.Focus, { found: true })
        .expect(Locator.attr('data-files-file', 'src/index.ts'))
        .toHaveAttribute('tabindex', '0')
        .keydown(tree, 'ArrowLeft')
        .resolve(HtmlCommand.Focus, { found: true })
        .expect(Locator.attr('data-files-folder', 'src'))
        .toHaveAttribute('tabindex', '0')
        .keydown(tree, 'ArrowLeft')
        .expect(Locator.attr('data-files-node', 'src'))
        .toHaveAttribute('aria-expanded', 'false')
        .keydown(tree, 'ArrowUp')
        .expect(Locator.attr('data-files-folder', 'src'))
        .toHaveAttribute('tabindex', '0')
        .expectNone()
    }),
  )

  // Owner-only, like the two operations they run: the file bar's ⋯ and a tree row's right click offer Reveal in Finder
  // (`fs.reveal`) and Open in editor (`host.open`, on the editor the thread header's Open uses), each on the path it was
  // drawn for; a guest's page draws neither.
  it.effect('reveals the shown file in Finder and opens it in your editor from its ⋯ menu and a tree row’s right click', () =>
    Effect.gen(function* () {
      const reveal = (path: string) => IslandEvents.RunCommand({ command: 'page.toolscore.reveal', input: { path } })
      const editor = (path: string) => IslandEvents.RunCommand({ command: 'page.hostopen.path', input: { thread: 't1', path } })
      const openedMenu = () => MenuEvents.RequestedOpen({ reason: 'trigger-press', triggerId: 'files-menu-trigger' })
      const s = yield* opened()
      s.click(Locator.attr('data-files-file', 'README.md'))
        .resolve(filesUrl.writing, undefined)
        .resolve(OpenFile, FilesMessage.Opened({ path: 'README.md', text: '# Hello\n', bytes: 8 }))
        .resolve(HighlightFile, FilesMessage.Highlighted({ path: 'README.md', text: '# Hello\n', lines: null }))
        .expect(Locator.attr('data-files-action', 'menu'))
        .toHaveAttribute('aria-label', 'File actions')
        .childEmit(Menu, 'files-menu', openedMenu())
        .expect(Locator.attr('data-files-menu-item', 'reveal'))
        .toHaveText('Reveal in Finder')
        .expect(Locator.attr('data-files-menu-item', 'editor'))
        .toHaveText('Open in editor')
        .childEmit(Menu, 'files-menu', MenuEvents.Picked({ value: 'reveal' }))
        .emitted(reveal('README.md'))
        .childEmit(Menu, 'files-menu', openedMenu())
        .childEmit(Menu, 'files-menu', MenuEvents.Picked({ value: 'editor' }))
        .emitted(editor('README.md'))
        // A right click on a folder's row and on a file's: the same two, on that row's path.
        .fire(Locator.attr('data-files-folder', 'src'), 'contextmenu', { x: 40, y: 60 })
        .expect(Locator.attr('data-files-row-menu', 'src'))
        .toExist()
        .childEmit(Menu, 'files-row-menu', MenuEvents.Picked({ value: 'editor' }))
        .emitted(editor('src'))
        .fire(Locator.attr('data-files-file', 'README.md'), 'contextmenu', { x: 10, y: 20 })
        .expect(Locator.attr('data-files-row-menu', 'README.md'))
        .toExist()
        .childEmit(Menu, 'files-row-menu', MenuEvents.Picked({ value: 'reveal' }))
        .emitted(reveal('README.md'))
        // Picking closes it: no menu stays open on that row.
        .expect(Locator.attr('data-files-row-menu', 'README.md'))
        .toBeAbsent()
    }),
  )

  it.effect('draws no Reveal in Finder and no Open in editor for a guest, whose page is not the installation’s owner', () =>
    onGuestPage(
      Effect.gen(function* () {
        const s = yield* opened()
        s.click(Locator.attr('data-files-file', 'README.md'))
          .resolve(filesUrl.writing, undefined)
          .resolve(OpenFile, FilesMessage.Opened({ path: 'README.md', text: '# Hello\n', bytes: 8 }))
          .resolve(HighlightFile, FilesMessage.Highlighted({ path: 'README.md', text: '# Hello\n', lines: null }))
          .expect(Locator.attr('data-files-action', 'menu'))
          .toBeAbsent()
          .fire(Locator.attr('data-files-folder', 'src'), 'contextmenu', { x: 40, y: 60 })
          .expectIgnored()
          .expect(Locator.attr('data-files-row-menu', 'src'))
          .toBeAbsent()
      }),
    ),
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
