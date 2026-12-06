import { Command, Component, Subscription, UiSchema, type View } from '@effect/ui'
import { Html, HtmlCommand } from '@effect/ui/html'
import { Menu } from '@effect/ui-kit'
import { css } from '@maocode/design/css'
import { IslandEvents, type IslandModule, IslandParams } from '@maocode/web-plugin'
import { buttonClasses } from '@maocode/web-plugin/button-classes'
import { KernelClient } from '@maocode/web-plugin/client'
import { classes, phoneTargets, truncate } from '@maocode/web-plugin/design'
import { describeError } from '@maocode/web-plugin/errors'
import { headerChip } from '@maocode/web-plugin/header-chip'
import { Highlight, type Tone } from '@maocode/web-plugin/highlight'
import { iconMasks } from '@maocode/web-plugin/icons'
import { PanelParts } from '@maocode/web-plugin/panel'
import { PanelUrl } from '@maocode/web-plugin/url-state'
import { viewer as pageViewer } from '@maocode/web-plugin/viewer'
import { Effect, Schema, Stream } from 'effect'
import { FsEntry, fsList, fsMentions, fsReadImage, fsReadText, FsWatchEvent, fsWatch, fsWrite } from '../contracts.ts'
import { type DeletedLine, FilesText, type Match } from './files-text.ts'

/**
 * The Files panel (`plans/work/dsh-gap-2026-12-04.md` row 4), ported from dshfiles' `editor` panel and laid out like it:
 * a bar with the tree toggle, the open file's path and its actions; the workspace tree above (folders listed one level
 * at a time, as they open: `fs.list`); the file below with line numbers (`fs.readText`, images through `fs.readImage`);
 * a status line. Edit turns the file into a text box and Save (⌘S) writes it with `fs.write`, which refuses a file an
 * agent changed since it was opened: the panel then offers Reload or Overwrite, as DSH's conflict dialog does. The bar's ⋯
 * and a right click on any tree row reveal the file in the server's file manager (`fs.reveal`) or open it in the editor
 * the thread header's Open uses (`host.open`), for the installation's owner only.
 *
 * Each panel keeps its own tree, file and line: the open file and line are this panel's URL state (shareable, Back and
 * Forward move through files), the folders it opened are its own model. The thread is the panel's `threadId` param.
 */

/** This panel's shareable state: the open file and the selected line (`p.tools-core.<panel>.file`). */
export const filesUrl = PanelUrl.make({
  plugin: 'tools-core',
  fields: { file: Schema.String, line: Schema.String, diff: Schema.String },
  defaults: { file: '', line: '', diff: '' },
})

/**
 * One file of the thread's change against its base, as `reviews.threadDiff` answers: the fields this panel draws. The
 * panel calls it by id, so the reviews plugin stays optional (it builds on tools-core); without it there are no change
 * marks and nothing else changes.
 */
const ChangedFile = Schema.Struct({
  path: Schema.String,
  status: Schema.Literals(['added', 'modified', 'deleted', 'renamed']),
  additions: Schema.Int,
  deletions: Schema.Int,
  binary: Schema.Boolean,
  hunks: Schema.Array(
    Schema.Struct({
      newStart: Schema.Int,
      newLines: Schema.Int,
      lines: Schema.Array(
        Schema.Struct({
          kind: Schema.Literals(['context', 'add', 'delete']),
          text: Schema.String,
          oldLine: Schema.NullOr(Schema.Int),
          newLine: Schema.NullOr(Schema.Int),
        }),
      ),
    }),
  ),
})
type ChangedFile = typeof ChangedFile.Type

const ThreadChanges = Schema.Struct({ source: Schema.String, files: Schema.Array(ChangedFile), note: Schema.NullOr(Schema.String) })

const ChangesState = Schema.Struct({
  status: Schema.Literals(['unknown', 'loading', 'loaded', 'failed']),
  files: Schema.Array(ChangedFile),
  /** Why there is nothing to compare (no workspace yet), or why the read failed. */
  note: Schema.String,
})

/** VS Code's and GitHub's status letters for a changed file. */
const statusLetter = { added: 'A', modified: 'M', deleted: 'D', renamed: 'R' } as const

/** Lines drawn at most: a viewer, not a pager; the status line says how many more the file has. */
export const drawnLines = 5000

const imageExtensions = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp'])
const isImage = (path: string) => imageExtensions.has(path.slice(path.lastIndexOf('.') + 1).toLowerCase())

const DirState = Schema.Struct({
  status: Schema.Literals(['loading', 'loaded', 'failed']),
  entries: Schema.Array(FsEntry),
  truncated: Schema.Boolean,
  error: Schema.String,
})
type DirState = typeof DirState.Type

const DocStatus = Schema.Literals(['none', 'loading', 'text', 'image', 'binary', 'failed'])

/** The open file's text as the one highlighter coloured it: lines of tokens (`@maocode/web-plugin/highlight`). */
const HighlightedLines = Schema.Array(Schema.Array(Schema.Struct({ text: Schema.String, tone: Schema.NullOr(Schema.Literals(Highlight.tones)) })))

/** VS Code's explorer keys the tree answers; Enter and Space stay the focused row button's own press. */
const TreeKey = Schema.Literals(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End'])
const isTreeKey = Schema.is(TreeKey)

/** The keys Go to file answers, as VS Code's Quick Open does: ↑ ↓ move, Enter opens, Esc clears. */
const QueryKey = Schema.Literals(['ArrowUp', 'ArrowDown', 'Enter', 'Escape'])
const isQueryKey = Schema.is(QueryKey)

/** The panel's own shortcuts, wherever its focus is: ⌘P / Ctrl+P is Go to file (VS Code, GitHub's `t`), ⌘F / Ctrl+F finds in the file. */
const PanelKey = Schema.Literals(['goToFile', 'find'])

/** The keys the find box answers, as VS Code's does: Enter the next match, ⇧Enter the previous, Esc closes. */
const FindKey = Schema.Literals(['Enter', 'Escape'])
const isFindKey = Schema.is(FindKey)

/** What the file bar's ⋯ and a tree row's right click do with the file or folder they name. */
const FileAction = Schema.Literals(['reveal', 'editor'])
type FileAction = typeof FileAction.Type
const isFileAction = Schema.is(FileAction)

/**
 * The two entries, in VS Code's explorer order: the server's own file manager, then the editor the thread header's Open
 * uses.
 */
const fileMenuItems = [
  { value: 'reveal', label: 'Reveal in Finder' },
  { value: 'editor', label: 'Open in editor' },
] as const

export const FilesMessage = UiSchema.TaggedEnum({
  /** The panel's thread, file and line as it opened: params first, then its URL state. */
  Started: { thread: Schema.String, file: Schema.String, line: Schema.Int, diff: Schema.Boolean },
  /** The panel was opened without a thread: its one line is the hint that names it. */
  Refused: { hint: Schema.String },
  /** Back or Forward moved this panel's URL state. */
  ReadUrl: { file: Schema.String, line: Schema.String, diff: Schema.String },
  /** The thread's change against its base (`reviews.threadDiff`), or why it could not be read. */
  LoadedChanges: { files: Schema.Array(ChangedFile), note: Schema.String },
  ChangesFailed: { message: Schema.String },
  /** The file bar's `+12 −03`: the deleted lines drawn back in the file, the added ones tinted (Zed's expanded hunks). */
  ClickedDiff: {},
  /** The tree column shows every file, or only the changed ones (GitHub's pull request file tree). */
  ClickedTreeMode: { mode: Schema.Literals(['all', 'changed']) },
  PickedChange: { path: Schema.String },
  Listed: { path: Schema.String, entries: Schema.Array(FsEntry), truncated: Schema.Boolean },
  ListFailed: { path: Schema.String, message: Schema.String },
  ClickedFolder: { path: Schema.String },
  /** A key on the tree (VS Code's explorer keys): ↑ ↓ Home End move the cursor, → and ← open, enter, close or climb. */
  PressedTreeKey: { key: TreeKey },
  PressedPanelKey: { key: PanelKey },
  /** Go to file's text: a path to rank (`fs.mentions`), `path:42` for a line of it, `:42` for a line of the open file. */
  TypedQuery: { value: Schema.String },
  PressedQueryKey: { key: QueryKey },
  FoundFiles: { query: Schema.String, paths: Schema.Array(Schema.String) },
  FindFilesFailed: { query: Schema.String, message: Schema.String },
  PickedResult: { path: Schema.String },
  FocusedQuery: {},
  TypedFind: { value: Schema.String },
  PressedFindKey: { key: FindKey, shift: Schema.Boolean },
  /** The find box's ↑ or ↓: the previous or next match, wrapping at the ends. */
  ClickedFindStep: { step: Schema.Literals(['previous', 'next']) },
  ClickedFindClose: {},
  FocusedRow: {},
  ClickedFile: { path: Schema.String },
  ClickedLine: { line: Schema.Int },
  ClickedTree: {},
  /** A breadcrumb folder pressed: the tree shows it, open and under the cursor (VS Code's breadcrumbs, GitHub's path). */
  ClickedCrumb: { path: Schema.String },
  /** Back to the tree from the file, in a narrow pane where the two take turns (GitHub mobile). */
  ClickedBack: {},
  ClickedRefresh: {},
  Opened: { path: Schema.String, text: Schema.String, bytes: Schema.Int },
  OpenedImage: { path: Schema.String, src: Schema.String, bytes: Schema.Int },
  OpenedBinary: { path: Schema.String },
  OpenFailed: { path: Schema.String, message: Schema.String },
  ClickedEdit: {},
  TypedDraft: { value: Schema.String },
  ClickedSave: {},
  ClickedCancel: {},
  Saved: { path: Schema.String, text: Schema.String },
  /** The file changed on disk since this panel opened it: Save wrote nothing. */
  SaveConflict: {},
  SaveFailed: { message: Schema.String },
  ClickedReload: {},
  ClickedOverwrite: {},
  Scrolled: {},
  /** The highlighter's lines for `text` of `path`, or null when the file stays plain (unknown language, too large). */
  Highlighted: { path: Schema.String, text: Schema.String, lines: Schema.NullOr(HighlightedLines) },
  /** The file bar's ⋯, and the row a right click opened: Reveal in Finder and Open in editor on the path they name. */
  ToggledFileMenu: { open: Schema.Boolean },
  OpenedRowMenu: { path: Schema.String, x: Schema.Number, y: Schema.Number },
  ClosedRowMenu: {},
  PickedFileAction: { action: FileAction },
  PickedRowAction: { action: FileAction },
  /** `fs.watch` on the open file or an open folder: `Changed` reloads it in place. */
  Watched: { path: Schema.String, event: FsWatchEvent },
  WatchFailed: {},
})
type FilesMessage = typeof FilesMessage.Type

const FilesModel = Schema.Struct({
  thread: Schema.String,
  refusal: Schema.String,
  /** Each listed folder by its root-relative path (`''` for the root). */
  dirs: Schema.Record(Schema.String, DirState),
  /** The folders open in the tree. */
  expanded: Schema.Array(Schema.String),
  /** The tree's one tab stop, the row the keys move from (`''`: the open file, else the first row). */
  cursor: Schema.String,
  showTree: Schema.Boolean,
  /** Which of the two a narrow pane shows: wide, the tree sits beside the file and this only remembers the last one. */
  pane: Schema.Literals(['tree', 'file']),
  file: Schema.String,
  line: Schema.Int,
  doc: DocStatus,
  text: Schema.String,
  bytes: Schema.Int,
  image: Schema.String,
  error: Schema.String,
  editing: Schema.Boolean,
  draft: Schema.String,
  saving: Schema.Boolean,
  conflict: Schema.Boolean,
  notice: Schema.String,
  /** The open file's coloured lines, null while the highlighter has none for its text. */
  highlighted: Schema.NullOr(HighlightedLines),
  /** The open file is being read again after a change on disk: keep the reader's place, scroll nowhere. */
  reloading: Schema.Boolean,
  /** Go to file: what was typed, the ranked paths for its path part, the row Enter opens, and a failed ranking's message. */
  query: Schema.String,
  results: Schema.Array(Schema.String),
  resultCursor: Schema.Int,
  resultsError: Schema.String,
  /** The find box: open or not, its text (kept when closed, as VS Code keeps it) and the current match's index. */
  findOpen: Schema.Boolean,
  findQuery: Schema.String,
  findIndex: Schema.Int,
  changes: ChangesState,
  /** The open file's change drawn inline: this panel's URL state, so a shared link shows it too. */
  diff: Schema.Boolean,
  treeMode: Schema.Literals(['all', 'changed']),
  /**
   * This page speaks for the installation's owner: both entries open a window on the machine maocode runs on, and
   * `fs.reveal` and `host.open` refuse every other caller, so an invitation's guest draws neither.
   */
  owner: Schema.Boolean,
  /** The file bar's ⋯ is open, and the row a right click opened its menu for (`null`: none). */
  menu: Schema.Boolean,
  rowMenu: Schema.NullOr(Schema.Struct({ path: Schema.String, x: Schema.Number, y: Schema.Number })),
})
type FilesModel = typeof FilesModel.Type

const ancestorsOf = (path: string) => {
  const segments = path.split('/').slice(0, -1)
  return ['', ...segments.map((_, index) => segments.slice(0, index + 1).join('/'))]
}

const lineOf = (text: string) => {
  const line = Number.parseInt(text, 10)
  return Number.isSafeInteger(line) && line > 0 ? line : 0
}

/** Go to file's text as VS Code's Quick Open reads it: `src/a.ts:42` is a path and a line, `:42` a line of the open file. */
export const parseQuery = (query: string) => {
  const match = /^(.*?)(?::(\d*))?$/u.exec(query.trim())
  return { path: match?.[1] ?? '', line: lineOf(match?.[2] ?? '') }
}

const joinPath = (folder: string, name: string) => (folder === '' ? name : `${folder}/${name}`)

/** Where the panel opens: its `threadId` param, and the file and line its URL state or its opener named. */
export class StartFiles extends Command.Service<StartFiles>()('files-island/StartFiles', { args: {}, success: FilesMessage }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const params = yield* IslandParams
      return () =>
        Effect.map(filesUrl.open, url => {
          const thread = params['threadId'] ?? ''
          if (thread === '') return FilesMessage.Refused({ hint: 'Open Files from a thread: it shows that thread’s workspace.' })
          const file = url.file === '' ? (params['path'] ?? '') : url.file
          return FilesMessage.Started({ thread, file, line: lineOf(url.file === '' ? (params['line'] ?? '') : url.line), diff: url.diff === '1' })
        })
    }),
  )
}

/** One folder of the tree (`fs.list`). */
export class ListFolder extends Command.Service<ListFolder>()('files-island/ListFolder', {
  args: { thread: Schema.String, path: Schema.String },
  success: FilesMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ thread, path }) =>
        client.invoke(fsList, path === '' ? { thread } : { thread, path }).pipe(
          Effect.match({
            onSuccess: listed => FilesMessage.Listed({ path, entries: listed.entries, truncated: listed.truncated }),
            onFailure: error => FilesMessage.ListFailed({ path, message: describeError(error) }),
          }),
        )
    }),
  )
}

/** One file whole (`fs.readText`), or an image to draw (`fs.readImage`); a binary file says so instead of failing. */
export class OpenFile extends Command.Service<OpenFile>()('files-island/OpenFile', {
  args: { thread: Schema.String, path: Schema.String },
  success: FilesMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ thread, path }) =>
        isImage(path)
          ? client.invoke(fsReadImage, { thread, path }).pipe(
              Effect.match({
                onSuccess: image => FilesMessage.OpenedImage({ path, src: `data:${image.mediaType};base64,${image.base64}`, bytes: image.bytes }),
                onFailure: error => FilesMessage.OpenFailed({ path, message: describeError(error) }),
              }),
            )
          : client.invoke(fsReadText, { thread, path }).pipe(
              Effect.match({
                onSuccess: read => FilesMessage.Opened({ path, text: read.text, bytes: read.bytes }),
                onFailure: error =>
                  error._tag === 'BinaryFile' ? FilesMessage.OpenedBinary({ path }) : FilesMessage.OpenFailed({ path, message: describeError(error) }),
              }),
            )
    }),
  )
}

/**
 * Save (`fs.write`): refused when the file changed since this panel read it. `overwrite` reads it again first, so the
 * write replaces what is on disk now: the person chose to.
 */
export class SaveFile extends Command.Service<SaveFile>()('files-island/SaveFile', {
  args: { thread: Schema.String, path: Schema.String, text: Schema.String, overwrite: Schema.Boolean },
  success: FilesMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ thread, path, text, overwrite }) =>
        (overwrite ? client.invoke(fsReadText, { thread, path }).pipe(Effect.ignore) : Effect.void).pipe(
          Effect.andThen(client.invoke(fsWrite, { thread, path, content: text })),
          Effect.match({
            onSuccess: () => FilesMessage.Saved({ path, text }),
            onFailure: error => (error._tag === 'FileNotRead' ? FilesMessage.SaveConflict() : FilesMessage.SaveFailed({ message: describeError(error) })),
          }),
        )
    }),
  )
}

/**
 * What the panel follows on disk (`fs.watch`): the open file and every open folder already listed, so an agent's write,
 * a build or another editor shows here without Refresh. A refused or failed watch leaves Refresh as the way.
 */
const watchedPaths = (model: FilesModel): ReadonlyArray<string> =>
  model.thread === ''
    ? []
    : [...new Set([...model.expanded.filter(folder => model.dirs[folder]?.status === 'loaded'), ...(model.file === '' ? [] : [model.file])])]

const watching = ([thread, path]: ReadonlyArray<string | number | boolean | null>) =>
  Stream.unwrap(
    Effect.gen(function* () {
      const client = yield* KernelClient
      const watched = String(path)
      return client
        .stream(fsWatch, watched === '' ? { thread: String(thread) } : { thread: String(thread), path: watched })
        .pipe(Stream.map(event => FilesMessage.Watched({ path: watched, event })))
    }),
  ).pipe(Stream.catchCause(() => Stream.make(FilesMessage.WatchFailed())))

/**
 * The thread's change against its base, by operation id (`reviews.threadDiff`): the reviews plugin builds on tools-core,
 * so tools-core cannot import its contract; the answer decodes through the fields this panel draws.
 */
export class LoadChanges extends Command.Service<LoadChanges>()('files-island/LoadChanges', {
  args: { thread: Schema.String },
  success: FilesMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ thread }) =>
        client.invokeById('reviews.threadDiff', { threadId: thread }).pipe(
          Effect.flatMap(Schema.decodeUnknownEffect(ThreadChanges)),
          Effect.match({
            onSuccess: changes => FilesMessage.LoadedChanges({ files: changes.files, note: changes.source === 'none' ? (changes.note ?? '') : '' }),
            onFailure: error => FilesMessage.ChangesFailed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

/** Paths Go to file lists at most: past that, typing more is faster than scrolling. */
const resultLimit = 50

/** Go to file's ranking (`fs.mentions`) in the panel's thread's checkout; a newer query cancels an older one. */
export class SearchFiles extends Command.Service<SearchFiles>()('files-island/SearchFiles', {
  args: { thread: Schema.String, query: Schema.String },
  success: FilesMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ thread, query }) =>
        client.invoke(fsMentions, { query, thread, limit: resultLimit }).pipe(
          Effect.match({
            onSuccess: found => FilesMessage.FoundFiles({ query, paths: found.paths }),
            onFailure: error => FilesMessage.FindFilesFailed({ query, message: describeError(error) }),
          }),
        )
    }),
  )
}

/** The open file coloured by the one highlighter the timeline's code blocks use; it reads the language from the path. */
export class HighlightFile extends Command.Service<HighlightFile>()('files-island/HighlightFile', {
  args: { path: Schema.String, text: Schema.String },
  success: FilesMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.succeed(({ path, text }: { readonly path: string; readonly text: string }) =>
      Highlight.lines({ code: text, language: path }).pipe(Effect.map(lines => FilesMessage.Highlighted({ path, text, lines }))),
    ),
  )
}

const lineRef = Html.ref('FilesSelectedLine', 'div')
const cursorRef = Html.ref('FilesTreeCursor', 'button')
const queryRef = Html.ref('FilesQuery', 'input')
const findRef = Html.ref('FilesFind', 'input')
const matchRef = Html.ref('FilesMatch', 'span')

/** The panel's shortcuts from a key anywhere in it; every element with its own `keydown` asks this first. */
const panelKey = (payload: { readonly key: string; readonly meta: boolean; readonly ctrl: boolean; readonly alt: boolean }) => {
  if (!(payload.meta || payload.ctrl) || payload.alt) return undefined
  const key = payload.key.toLowerCase()
  if (key === 'p') return FilesMessage.PressedPanelKey({ key: 'goToFile' })
  return key === 'f' ? FilesMessage.PressedPanelKey({ key: 'find' }) : undefined
}

/** A row the tree draws, in the order it draws them: what the explorer keys walk. */
interface TreeRow {
  readonly path: string
  readonly parent: string
  readonly folder: boolean
  readonly open: boolean
}

const visibleRows = (model: FilesModel, folder = ''): ReadonlyArray<TreeRow> => {
  const state = model.dirs[folder]
  if (state === undefined || state.status !== 'loaded') return []
  return state.entries.flatMap(entry => {
    const path = joinPath(folder, entry.name)
    if (entry.kind !== 'directory') return [{ path, parent: folder, folder: false, open: false }]
    const open = model.expanded.includes(path)
    return [{ path, parent: folder, folder: true, open }, ...(open ? visibleRows(model, path) : [])]
  })
}

/** The row holding the tab stop: the cursor while it is drawn, else the open file's row, else the first. */
const cursorOf = (model: FilesModel, rows: ReadonlyArray<TreeRow> = visibleRows(model)): string =>
  [model.cursor, model.file].find(path => path !== '' && rows.some(row => row.path === path)) ?? rows[0]?.path ?? ''

const listFolder = (model: FilesModel, path: string) => ListFolder.make({ thread: model.thread, path })

/** Opens `file`: the folders above it open in the tree (VS Code reveals the active file), and each one not listed yet lists. */
type Step = Component.Step<FilesModel, FilesMessage, IslandEvents, any, any>

const openFile = ($: Step, file: string, line: number): Step => {
  const model = $.model
  if (file === '') return $.evolve({ file, line, doc: 'none', text: '', image: '', error: '', editing: false, conflict: false })
  const reveal = ancestorsOf(file).filter(folder => !model.expanded.includes(folder))
  const unlisted = ancestorsOf(file).filter(folder => model.dirs[folder] === undefined)
  return $.evolve({
    file,
    line,
    doc: 'loading',
    error: '',
    editing: false,
    conflict: false,
    notice: '',
    expanded: [...model.expanded, ...reveal],
    dirs: { ...model.dirs, ...Object.fromEntries(unlisted.map(folder => [folder, loadingDir])) },
  }).run(OpenFile.make({ thread: model.thread, path: file }), ...unlisted.map(folder => listFolder(model, folder)))
}

const loadingDir: DirState = { status: 'loading', entries: [], truncated: false, error: '' }

const clearedQuery = { query: '', results: [], resultCursor: 0, resultsError: '' } as const

/** The text the viewer draws: the draft while editing, else the file. */
const shownText = (model: FilesModel) => (model.editing ? model.draft : model.text)

const scrollToMatch = HtmlCommand.scrollIntoView(matchRef, () => FilesMessage.Scrolled(), { block: 'center', inline: 'nearest' })

/** The first match at or after the selected line, as VS Code's find starts from the cursor; the first one otherwise. */
const firstMatchFrom = (model: FilesModel, query: string) => {
  const index = FilesText.findMatches({ text: shownText(model), query }).findIndex(match => match.line >= model.line)
  return Math.max(0, index)
}

/** The next (`1`) or previous (`-1`) match, wrapping at both ends. */
const stepMatch = ($: Step, step: 1 | -1): Step => {
  const count = FilesText.findMatches({ text: shownText($.model), query: $.model.findQuery }).length
  if (count === 0) return $
  return $.evolve({ findIndex: ($.model.findIndex + step + count) % count }).run(scrollToMatch)
}

/** `:42` in Go to file: that line of the open file, selected and scrolled to the middle. */
const goToLine = ($: Step, line: number): Step =>
  $.evolve({ ...clearedQuery, line, pane: 'file' }).run(
    filesUrl.save({ line: String(line) }),
    HtmlCommand.scrollIntoView(lineRef, () => FilesMessage.Scrolled(), { block: 'center' }),
  )

/**
 * A Go to file or Changes pick: the file opens (at `line` when the query named one, with its change drawn when `diff`)
 * and the query clears, as Quick Open closes.
 */
const pickPath = ($: Step, pick: { readonly path: string; readonly line: number; readonly diff: boolean }): Step => {
  if (dirty($.model)) return $.evolve({ notice: 'Save or cancel the edit first.' })
  const diff = pick.diff ? '1' : ''
  if (pick.path === $.model.file && $.model.doc !== 'failed') {
    const here = $.evolve({ diff: pick.diff }).run(filesUrl.save({ diff }))
    return pick.line > 0 ? goToLine(here, pick.line) : here.evolve({ ...clearedQuery, pane: 'file' })
  }
  const saved = $.evolve({ ...clearedQuery, cursor: pick.path, pane: 'file', diff: pick.diff }).run(
    filesUrl.save({ file: pick.path, line: pick.line > 0 ? String(pick.line) : '', diff }, 'push'),
  )
  return openFile(saved, pick.path, pick.line)
}

/** Colours `text` when the highlighter knows the file's language: nothing runs for a file it leaves plain. */
const highlight = ($: Step, path: string, text: string): Step => (Highlight.languageOf(path) === undefined ? $ : $.run(HighlightFile.make({ path, text })))

/** Opens a folder (listing it the first time) or closes it. */
const toggleFolder = ($: Step, path: string): Step => {
  if ($.model.expanded.includes(path)) return $.evolve({ expanded: $.model.expanded.filter(folder => folder !== path) })
  const opened = $.evolve({ expanded: [...$.model.expanded, path] })
  return $.model.dirs[path]?.status === 'loaded' ? opened : opened.evolve({ dirs: { ...$.model.dirs, [path]: loadingDir } }).run(listFolder($.model, path))
}

const dirty = (model: FilesModel) => model.editing && model.draft !== model.text

/**
 * Reveal in Finder (`fs.reveal`) and Open in editor (`host.open` with no editor named, so the preferred one the thread
 * header's Open uses), on the path the menu was drawn for. Both are the typed page commands a file reference's Show in
 * Finder and Open in editor already run, so a window opens through one path only.
 */
const runFileAction = ($: Step, path: string, action: FileAction): Step => {
  const closed = $.evolve({ menu: false, rowMenu: null })
  if (path === '' || !$.model.owner) return closed
  return closed.emit(
    IslandEvents.RunCommand(
      action === 'reveal' ? { command: 'page.toolscore.reveal', input: { path } } : { command: 'page.hostopen.path', input: { thread: $.model.thread, path } },
    ),
  )
}

const formatBytes = (bytes: number) =>
  bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`

const statusOf = (model: FilesModel) => {
  if (model.saving) return 'Saving…'
  if (model.conflict) return 'Changed on disk'
  if (dirty(model)) return 'Unsaved'
  if (model.editing) return 'Editing'
  if (model.doc === 'text' || model.doc === 'image' || model.doc === 'binary') return model.notice === '' ? formatBytes(model.bytes) : model.notice
  return ''
}

const rowBase = {
  display: 'flex',
  alignItems: 'center',
  gap: 0.75,
  boxSizing: 'border-box',
  width: '100%',
  height: '28px',
  paddingRight: 1,
  borderWidth: 0,
  borderLeftWidth: '2px',
  borderStyle: 'solid',
  borderColor: 'transparent',
  borderRadius: 'sm',
  backgroundColor: 'transparent',
  color: 'fg',
  font: 'inherit',
  fontSize: 'md',
  textAlign: 'start',
  cursor: 'pointer',
  _hover: { backgroundColor: 'bg-hover' },
  _focusVisible: { outline: '2px solid', outlineColor: 'accent', outlineOffset: '-2px' },
  phone: { height: '44px' },
} as const

const column = { display: 'flex', flexDirection: 'column', minWidth: 0, minHeight: 0 } as const

const codeBase = {
  margin: 0,
  paddingBlock: 1,
  fontFamily: 'mono',
  fontSize: 'sm',
  lineHeight: 'code',
  minWidth: 'max-content',
  _focusVisible: { outline: '2px solid', outlineColor: 'accent', outlineOffset: '-2px' },
} as const

const gutterBase = {
  // VS Code's gutter stays put while the code scrolls sideways, as it does when the caret nears the edge.
  position: 'sticky',
  insetInlineStart: 0,
  zIndex: 1,
  flex: 'none',
  width: '52px',
  paddingRight: 2,
  borderWidth: 0,
  borderRightWidth: '3px',
  borderStyle: 'solid',
  borderColor: 'transparent',
  color: 'fg-subtle',
  font: 'inherit',
  lineHeight: 'inherit',
  textAlign: 'end',
  fontVariantNumeric: 'tabular-nums',
  cursor: 'pointer',
  userSelect: 'none',
  _hover: { color: 'fg' },
} as const

/** The tree column beside the file (GitHub's code view, VS Code's explorer): 260 px wide, the whole pane when narrow. */
const treeColumnBase = {
  ...column,
  flex: 'none',
  width: '260px',
  borderRightWidth: '1px',
  borderRightStyle: 'solid',
  borderRightColor: 'border',
  backgroundColor: 'bg-sidebar',
  paneCompact: { width: '100%', borderRightWidth: 0 },
} as const

const bar = {
  display: 'flex',
  alignItems: 'center',
  gap: 0.5,
  flex: 'none',
  boxSizing: 'border-box',
  height: '40px',
  paddingInline: 1,
  borderBottomWidth: '1px',
  borderBottomStyle: 'solid',
  borderBottomColor: 'border',
  phone: { height: '52px' },
} as const

const styles = {
  root: css.class({ containerType: 'inline-size', width: '100%', height: '100%', minHeight: 0, backgroundColor: 'bg', color: 'fg' }),
  layout: css.class({ display: 'flex', width: '100%', height: '100%', minHeight: 0 }),
  /** Wide: shown beside the file; narrow: shown while the pane is on the tree. One class per case, so no rule fights another. */
  tree: {
    both: css.class(treeColumnBase),
    wideOnly: css.class(treeColumnBase, { paneCompact: { display: 'none' } }),
    narrowOnly: css.class(treeColumnBase, { display: 'none', paneCompact: { display: 'flex' } }),
    none: css.class(treeColumnBase, { display: 'none' }),
  },
  file: {
    shown: css.class(column, { position: 'relative', flex: '1 1 0px' }),
    wideOnly: css.class(column, { position: 'relative', flex: '1 1 0px', paneCompact: { display: 'none' } }),
  },
  bar: css.class(bar),
  treeBar: css.class(bar),
  /** Back to the tree: only a narrow pane has one, the wide tree is always beside the file. */
  back: css.class({ display: 'none', flex: 'none', paneCompact: { display: 'inline-flex' } }),
  /** The wide tree's toggle: a narrow pane has Back instead. */
  treeToggle: css.class({ display: 'inline-flex', flex: 'none', paneCompact: { display: 'none' } }),
  crumbs: css.class({ display: 'flex', alignItems: 'center', flex: '1 1 0px', minWidth: 0, overflow: 'hidden', fontSize: 'md', whiteSpace: 'nowrap' }),
  crumb: css.class({
    flex: '0 1 auto',
    minWidth: 0,
    paddingInline: 0.5,
    height: '24px',
    border: 0,
    borderRadius: 'sm',
    backgroundColor: 'transparent',
    color: 'fg-muted',
    font: 'inherit',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover', color: 'fg' },
    _focusVisible: { outline: '2px solid', outlineColor: 'accent', outlineOffset: '-2px' },
    // A deep path keeps the file name: the folders give way first, as VS Code's breadcrumbs do.
    paneNarrow: { display: 'none' },
  }),
  crumbSep: css.class({ flex: 'none', color: 'fg-subtle', paddingInline: 0.25, paneNarrow: { display: 'none' } }),
  crumbFile: css.class({ flex: '0 1 auto', minWidth: 0, paddingInline: 0.5, color: 'fg', fontWeight: 'medium' }),
  pressed: css.class({ backgroundColor: 'bg-active', color: 'fg' }),
  treeBody: css.class({ flex: '1 1 0px', minHeight: 0, overflow: 'auto', paddingBlock: 0.5, paddingInline: 0.5 }),
  group: css.class({ listStyle: 'none', margin: 0, padding: 0 }),
  /** VS Code's indent guide: a hairline under an open folder's chevron, so a deep tree keeps its shape. */
  nested: css.class({ listStyle: 'none', margin: 0, padding: 0, position: 'relative' }),
  row: css.class(rowBase),
  rowActive: css.class(rowBase, {
    backgroundColor: 'bg-active',
    borderLeftColor: 'accent',
    _hover: { backgroundColor: 'bg-active' },
  }),
  rowIgnored: css.class({ color: 'fg-subtle' }),
  icon: css.class({ color: 'fg-subtle', width: '16px', height: '16px' }),
  chevron: css.class({ color: 'fg-subtle', width: '12px', height: '12px' }),
  spacer: css.class({ display: 'inline-flex', flex: 'none', width: '12px' }),
  note: css.class({ margin: 0, paddingInline: 1, paddingBlock: 0.5, fontSize: 'sm', color: 'fg-muted' }),
  failed: css.class({ margin: 0, paddingInline: 1, paddingBlock: 0.5, fontSize: 'sm', color: 'danger-ink' }),
  banner: css.class({
    display: 'flex',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 1,
    flex: 'none',
    paddingInline: 1.5,
    paddingBlock: 1,
    fontSize: 'sm',
    backgroundColor: 'warning-subtle',
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: 'border',
  }),
  bannerText: css.class({ flex: '1 1 200px', minWidth: 0 }),
  bannerActions: css.class({ display: 'flex', alignItems: 'center', gap: 1 }),
  body: css.class({ position: 'relative', flex: '1 1 0px', minHeight: 0, overflow: 'auto', backgroundColor: 'bg' }),
  code: css.class(codeBase),
  line: css.class({ display: 'flex', _hover: { backgroundColor: 'bg-hover' } }),
  lineSelected: css.class({ display: 'flex', backgroundColor: 'accent-subtle' }),
  gutter: css.class(gutterBase, { backgroundColor: 'bg' }),
  /** The sticky gutter takes its line's tint, so a selected or added line reads as one band. */
  gutterSelected: css.class(gutterBase, { backgroundColor: 'accent-subtle' }),
  gutterOnAdded: css.class(gutterBase, { backgroundColor: 'success-subtle' }),
  text: css.class({ whiteSpace: 'pre', paddingRight: 3 }),
  /**
   * GitHub's code view editor: a real text box laid exactly over the highlighted lines (same font, size, line height and
   * left edge), its own text transparent and its caret and selection visible, so editing keeps the colours, the line
   * numbers, the change marks and the find marks drawn under it.
   */
  editor: css.class({
    position: 'absolute',
    top: '8px',
    bottom: '8px',
    insetInlineStart: '52px',
    insetInlineEnd: 0,
    boxSizing: 'border-box',
    margin: 0,
    padding: 0,
    paddingInlineEnd: '24px',
    border: 0,
    resize: 'none',
    overflow: 'hidden',
    backgroundColor: 'transparent',
    color: 'transparent',
    caretColor: 'fg',
    font: 'inherit',
    lineHeight: 'inherit',
    whiteSpace: 'pre',
    _focusVisible: { outline: 'none' },
  }),
  /** Editing on a phone draws the code at 16 px, text box and lines alike, so focusing it does not zoom the page (iOS). */
  codeEditing: css.class(codeBase, { position: 'relative', phone: { fontSize: 'base' } }),
  preview: css.class({ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 2, padding: 3, minHeight: '100%' }),
  image: css.class({ maxWidth: '100%', maxHeight: '70vh', objectFit: 'contain' }),
  lineAdded: css.class({ display: 'flex', backgroundColor: 'success-subtle' }),
  lineDeleted: css.class({ display: 'flex', backgroundColor: 'danger-subtle', color: 'fg-muted', userSelect: 'none' }),
  gutterDeleted: css.class({
    position: 'sticky',
    insetInlineStart: 0,
    zIndex: 1,
    flex: 'none',
    boxSizing: 'border-box',
    width: '52px',
    paddingRight: 2,
    color: 'danger-ink',
    backgroundColor: 'danger-subtle',
    textAlign: 'end',
    fontVariantNumeric: 'tabular-nums',
  }),
  /** Zed's and VS Code's gutter bar: a 3 px edge beside each line the change added. */
  gutterAdded: css.class({ borderRightColor: 'success' }),
  /** Where lines were removed: a small red wedge at the top of the line that followed them. */
  removedMark: css.class({
    position: 'absolute',
    top: '-3px',
    right: 0,
    width: 0,
    height: 0,
    borderTopWidth: '3px',
    borderBottomWidth: '3px',
    borderRightWidth: '6px',
    borderLeftWidth: 0,
    borderStyle: 'solid',
    borderColor: 'transparent',
    borderRightColor: 'danger',
  }),
  diffButton: css.class({ fontFamily: 'mono', fontSize: 'xs', gap: 0.75, fontVariantNumeric: 'tabular-nums' }),
  additions: css.class({ color: 'success-ink' }),
  deletions: css.class({ color: 'danger-ink' }),
  letter: css.class({ flex: 'none', width: '14px', marginInlineStart: 'auto', fontFamily: 'mono', fontSize: 'xs', textAlign: 'center', color: 'fg-muted' }),
  letterAdded: css.class({ color: 'success-ink' }),
  letterDeleted: css.class({ color: 'danger-ink' }),
  folderDot: css.class({
    flex: 'none',
    width: '6px',
    height: '6px',
    marginInlineStart: 'auto',
    marginInlineEnd: '4px',
    borderRadius: 'full',
    backgroundColor: 'fg-subtle',
  }),
  changeCounts: css.class({ flex: 'none', display: 'inline-flex', gap: 0.5, fontFamily: 'mono', fontSize: 'xs', fontVariantNumeric: 'tabular-nums' }),
  findBox: css.class({
    position: 'absolute',
    top: '46px',
    insetInlineEnd: '16px',
    zIndex: 1,
    display: 'flex',
    alignItems: 'center',
    gap: 0.25,
    padding: 0.5,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'lg',
    backgroundColor: 'bg-raised',
    boxShadow: 'popover',
    paneCompact: { position: 'static', borderRadius: 0, borderWidth: 0, borderBottomWidth: '1px', boxShadow: 'none', paddingInline: 1 },
  }),
  findInput: css.class({
    boxSizing: 'border-box',
    width: '200px',
    height: '26px',
    paddingInline: 1,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border-strong',
    borderRadius: 'sm',
    backgroundColor: 'bg',
    color: 'fg',
    font: 'inherit',
    fontSize: 'md',
    _placeholder: { color: 'fg-subtle' },
    _focusVisible: { outline: '2px solid', outlineColor: 'accent', outlineOffset: '-1px' },
    paneCompact: { flex: '1 1 0px', width: 'auto', minWidth: 0 },
    phone: { height: '44px', fontSize: 'base' },
  }),
  findCount: css.class({
    flex: 'none',
    minWidth: '64px',
    paddingInline: 0.5,
    fontSize: 'xs',
    color: 'fg-muted',
    fontVariantNumeric: 'tabular-nums',
    textAlign: 'center',
  }),
  flip: css.class({ transform: 'rotate(180deg)' }),
  match: css.class({ borderRadius: 'xs', backgroundColor: 'accent-subtle' }),
  matchCurrent: css.class({
    borderRadius: 'xs',
    outline: '1px solid',
    outlineColor: 'accent',
    backgroundColor: 'accent-subtle',
  }),
  queryRow: css.class({ position: 'relative', display: 'flex', alignItems: 'center', flex: '1 1 0px', minWidth: 0 }),
  queryIcon: css.class({ position: 'absolute', insetInlineStart: '9px', color: 'fg-subtle', pointerEvents: 'none' }),
  query: css.class({
    boxSizing: 'border-box',
    width: '100%',
    height: '30px',
    paddingInlineStart: '30px',
    paddingInlineEnd: '36px',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border-strong',
    borderRadius: 'md',
    backgroundColor: 'bg-raised',
    color: 'fg',
    font: 'inherit',
    fontSize: 'md',
    _placeholder: { color: 'fg-subtle' },
    _focusVisible: { outline: '2px solid', outlineColor: 'accent', outlineOffset: '-1px' },
    phone: { height: '44px', fontSize: 'base' },
  }),
  kbd: css.class({
    position: 'absolute',
    insetInlineEnd: '7px',
    paddingInline: 0.5,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'xs',
    backgroundColor: 'bg-muted',
    color: 'fg-muted',
    fontFamily: 'mono',
    fontSize: 'xs',
    lineHeight: 'tight',
    pointerEvents: 'none',
    phone: { display: 'none' },
  }),
  resultName: css.class({ flex: 'none', maxWidth: '70%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }),
  resultFolder: css.class({ flex: '1 1 0px', minWidth: 0, fontSize: 'sm', color: 'fg-subtle' }),
  meta: css.class({ flex: 'none', fontSize: 'xs', color: 'fg-subtle', fontVariantNumeric: 'tabular-nums', paneNarrow: { display: 'none' } }),
}

const FilesDef = Html.component({ name: 'Files', model: FilesModel, message: FilesMessage, events: IslandEvents })
type H = Html.H<FilesMessage>

const icon = (h: H, mask: string) => h.span.attr('aria-hidden', 'true').class(classes(mask, styles.icon))

/** VS Code's explorer decoration: a changed file's status letter at the end of its row. */
const changeLetter = (h: H, model: FilesModel, path: string) => {
  const change = changeOf(model, path)
  return change === undefined
    ? null
    : h.span
        .attr('data-files-status', change.status)
        .attr('aria-label', statusLabel[change.status])
        .class(letterClass(change.status))
        .children(statusLetter[change.status])
}

/** A folder with a changed file somewhere under it carries VS Code's quiet dot, so a closed folder still says so. */
const holdsChanges = (model: FilesModel, folder: string) =>
  model.changes.status === 'loaded' && model.changes.files.some(file => file.path.startsWith(`${folder}/`))

/** Where a row at `depth` starts: 12 px a level, VS Code's explorer step with its chevron. */
const indentOf = (depth: number) => 6 + depth * 12

/** One folder's rows, its open subfolders nested under it with an indent guide, as VS Code's explorer draws them. */
const folderRows = (h: H, model: FilesModel, folder: string, depth: number, cursor: string): View.Children<FilesMessage> => {
  const state = model.dirs[folder]
  const indent = `${indentOf(depth)}px`
  if (state === undefined || state.status === 'loading')
    return [h.li.attr('role', 'none').class(styles.note).style({ paddingInlineStart: indent }).children('Loading…')]
  if (state.status === 'failed') return [h.li.attr('role', 'none').attr('data-files-list-error', folder).class(styles.failed).children(state.error)]
  const rows = state.entries.flatMap(entry => {
    const path = joinPath(folder, entry.name)
    if (entry.kind === 'directory') {
      const open = model.expanded.includes(path)
      const button = h.button
      return [
        h.li
          .key(path)
          .attr('role', 'treeitem')
          .attr('data-files-node', path)
          .attr('aria-expanded', String(open))
          .children(
            (path === cursor ? button.ref(cursorRef) : button)
              .attr('type', 'button')
              .attr('data-files-folder', path)
              .attr('data-tip', path)
              .attr('tabindex', path === cursor ? '0' : '-1')
              .class(classes(styles.row, entry.ignored && styles.rowIgnored))
              .style({ paddingInlineStart: indent })
              .on('click', FilesMessage.ClickedFolder({ path }))
              .on('contextmenu', payload => (model.owner ? FilesMessage.OpenedRowMenu({ path, x: payload.x, y: payload.y }) : undefined), {
                preventDefault: true,
              })
              .children(
                h.span.attr('aria-hidden', 'true').class(classes(open ? iconMasks.chevronDown : iconMasks.chevron, styles.chevron)),
                icon(h, iconMasks.folder),
                h.span.class(truncate).children(entry.name),
                holdsChanges(model, path) ? h.span.attr('data-files-holds-changes', '').attr('aria-label', 'holds changes').class(styles.folderDot) : null,
              ),
            open
              ? h.ul
                  .attr('role', 'group')
                  .class(styles.nested)
                  .style({
                    backgroundImage: 'linear-gradient(var(--mao-color-border), var(--mao-color-border))',
                    backgroundSize: '1px 100%',
                    backgroundRepeat: 'no-repeat',
                    backgroundPosition: `${indentOf(depth) + 6}px 0`,
                  })
                  .children(...folderRows(h, model, path, depth + 1, cursor))
              : null,
          ),
      ]
    }
    const active = path === model.file
    const button = h.button
    return [
      h.li
        .key(path)
        .attr('role', 'treeitem')
        .attr('aria-selected', String(active))
        .children(
          (path === cursor ? button.ref(cursorRef) : button)
            .attr('type', 'button')
            .attr('data-files-file', path)
            .attr('data-tip', path)
            .attr('tabindex', path === cursor ? '0' : '-1')
            .attr('aria-current', active ? 'true' : 'false')
            .class(classes(active ? styles.rowActive : styles.row, entry.ignored && styles.rowIgnored))
            .style({ paddingInlineStart: indent })
            .on('click', FilesMessage.ClickedFile({ path }))
            .on('contextmenu', payload => (model.owner ? FilesMessage.OpenedRowMenu({ path, x: payload.x, y: payload.y }) : undefined), {
              preventDefault: true,
            })
            .children(h.span.class(styles.spacer), icon(h, iconMasks.file), h.span.class(truncate).children(entry.name), changeLetter(h, model, path)),
        ),
    ]
  })
  const empty = state.entries.length === 0 ? [h.li.attr('role', 'none').class(styles.note).style({ paddingInlineStart: indent }).children('Empty folder')] : []
  const more = state.truncated ? [h.li.attr('role', 'none').class(styles.note).children('More entries are not shown.')] : []
  return [...rows, ...empty, ...more]
}

/** One line as the highlighter coloured it, or its plain text while it has no colours for it. */
const lineText = (
  h: H,
  text: string,
  tokens: ReadonlyArray<{ readonly text: string; readonly tone: Tone | null }> | undefined,
  find: { readonly ranges: ReadonlyArray<{ readonly start: number; readonly end: number; readonly index: number }>; readonly current: number },
): View.Children<FilesMessage> => {
  if (text === '') return [' ']
  const coloured = tokens !== undefined && tokens.map(token => token.text).join('') === text ? tokens : [{ text, tone: null }]
  return FilesText.splitPieces({ tokens: coloured, ranges: find.ranges }).map(piece => {
    const tone = piece.tone ?? undefined
    const toned = tone === undefined ? false : Highlight.toneClasses[tone]
    if (piece.match === null) return toned === false ? piece.text : h.span.attr('data-tone', tone).class(toned).children(piece.text)
    const current = piece.match === find.current
    const mark = h.span
      .attr('data-files-match', String(piece.match))
      .attr('data-tone', tone)
      .class(classes(current ? styles.matchCurrent : styles.match, toned))
      .children(piece.text)
    return current ? mark.ref(matchRef) : mark
  })
}

/** The find box's matches grouped by line, each with its index in the file's list, for the line that draws them. */
const matchesByLine = (matches: ReadonlyArray<Match>) => {
  const byLine = new Map<number, Array<{ readonly start: number; readonly end: number; readonly index: number }>>()
  for (const [index, match] of matches.entries()) byLine.set(match.line, [...(byLine.get(match.line) ?? []), { start: match.start, end: match.end, index }])
  return byLine
}

/** The open file's change against its base, once the thread's change set is read; undefined while unknown or unchanged. */
const changeOf = (model: FilesModel, path = model.file): ChangedFile | undefined =>
  model.changes.status === 'loaded' ? model.changes.files.find(file => file.path === path) : undefined

/** A base line the change removed, drawn back above where it was (Zed's expanded hunk): its old number, struck in red. */
const deletedRows = (h: H, at: number, deleted: ReadonlyArray<DeletedLine>) =>
  deleted.map(line =>
    h.div
      .key(`-${at}-${line.oldLine}`)
      .attr('data-files-deleted', String(line.oldLine))
      .attr('aria-label', `Removed line ${line.oldLine}`)
      .class(styles.lineDeleted)
      .children(
        h.span.attr('aria-hidden', 'true').class(styles.gutterDeleted).children(`−${line.oldLine}`),
        h.span.class(styles.text).children(line.text === '' ? ' ' : line.text),
      ),
  )

const editorRef = Html.ref('FilesEditor', 'textarea')

/** The text box over the lines while editing: ⌘S saves, Esc leaves an unchanged edit, the panel's keys still answer. */
const editorBox = (h: H, model: FilesModel) =>
  h.textarea
    .ref(editorRef)
    .attr('data-files-editor', model.file)
    .attr('aria-label', `Edit ${model.file}`)
    .attr('spellcheck', 'false')
    .attr('autocapitalize', 'off')
    .attr('autocomplete', 'off')
    .attr('wrap', 'off')
    .class(styles.editor)
    .disabled(model.saving)
    .value(model.draft)
    .on('input', ({ value }) => FilesMessage.TypedDraft({ value }))
    .on(
      'keydown',
      payload => {
        if ((payload.meta || payload.ctrl) && payload.key.toLowerCase() === 's') return FilesMessage.ClickedSave()
        if (payload.key === 'Escape' && !payload.composing && !dirty(model)) return FilesMessage.ClickedCancel()
        return panelKey(payload)
      },
      { preventDefault: true },
    )

const viewer = (h: H, model: FilesModel) => {
  const shown = shownText(model)
  const lines = shown.split('\n')
  if (lines.at(-1) === '' && lines.length > 1) lines.pop()
  const found = model.findOpen ? matchesByLine(FilesText.findMatches({ text: shown, query: model.findQuery })) : new Map()
  // A draft's lines have moved since the base was compared: the marks come back with the saved file.
  const change = model.editing ? undefined : changeOf(model)
  const marks = change === undefined ? undefined : FilesText.lineChanges(change.hunks)
  const inline = model.diff && marks !== undefined
  const drawn = lines.slice(0, drawnLines)
  return (
    h.div
      .attr('data-files-viewer', model.file)
      .attr('data-files-selected-line', String(model.line))
      .attr('data-files-diff', String(inline))
      .attr('role', 'region')
      .attr('aria-label', model.file)
      // A tab stop, so the keyboard scrolls the code and the panel's ⌘P and ⌘F answer from it.
      .attr('tabindex', '0')
      .class(model.editing ? styles.codeEditing : styles.code)
      .children(
        model.editing ? editorBox(h, model) : null,
        ...drawn.flatMap((text, index) => {
          const number = index + 1
          const selected = number === model.line
          const added = marks?.added.has(number) === true
          const removedAbove = marks?.deletedBefore.get(number)
          const row = h.div
            .key(String(number))
            .attr('data-files-line', String(number))
            .attr('data-files-added', String(added))
            .class(selected ? styles.lineSelected : inline && added ? styles.lineAdded : styles.line)
          return [
            ...(inline && removedAbove !== undefined ? deletedRows(h, number, removedAbove) : []),
            (selected ? row.ref(lineRef) : row).children(
              h.button
                .attr('type', 'button')
                .attr('aria-label', `Line ${number}`)
                .class(classes(selected ? styles.gutterSelected : inline && added ? styles.gutterOnAdded : styles.gutter, added && styles.gutterAdded))
                .on('click', FilesMessage.ClickedLine({ line: number }))
                .children(
                  !inline && removedAbove !== undefined
                    ? h.span.attr('data-files-removed-above', String(removedAbove.length)).attr('aria-hidden', 'true').class(styles.removedMark)
                    : null,
                  String(number),
                ),
              h.span
                .class(styles.text)
                .children(...lineText(h, text, model.highlighted?.[index], { ranges: found.get(number) ?? [], current: model.findIndex })),
            ),
          ]
        }),
        ...(inline ? deletedRows(h, drawn.length + 1, marks.deletedBefore.get(drawn.length + 1) ?? []) : []),
        lines.length > drawnLines
          ? h.p.class(styles.note).children(`${lines.length - drawnLines} more lines are not drawn: open the file in your editor.`)
          : null,
      )
  )
}

const content = (h: H, model: FilesModel) => {
  switch (model.doc) {
    case 'none':
      return PanelParts.empty(h, { icon: iconMasks.file, title: 'No file open', text: 'Pick a file in the tree.' })
    case 'loading':
      return PanelParts.loading(h, { label: `Opening ${model.file}…`, rows: 6 })
    case 'failed':
      return h.div.attr('data-files-open-error', '').children(PanelParts.error(h, { message: model.error }))
    case 'binary':
      return h.div
        .attr('data-files-binary', '')
        .class(styles.preview)
        .children(icon(h, iconMasks.file), h.p.class(styles.note).children('Binary file: it has no text to show.'))
    case 'image':
      return h.div
        .class(styles.preview)
        .children(h.img.attr('data-files-image', model.file).attr('alt', model.file).attr('src', model.image).class(styles.image))
    case 'text':
      return viewer(h, model)
  }
}

const actions = (h: H, model: FilesModel) => {
  if (model.doc !== 'text') return []
  if (!model.editing)
    return [
      h.button
        .attr('type', 'button')
        .attr('data-files-action', 'edit')
        .class(buttonClasses.ghostSm)
        .on('click', FilesMessage.ClickedEdit())
        .children(icon(h, iconMasks.pencil), 'Edit'),
    ]
  return [
    h.button
      .attr('type', 'button')
      .attr('data-files-action', 'cancel')
      .class(buttonClasses.ghostSm)
      .disabled(model.saving)
      .on('click', FilesMessage.ClickedCancel())
      .children('Cancel'),
    h.button
      .attr('type', 'button')
      .attr('data-files-action', 'save')
      .attr('data-tip', 'Save (⌘S)')
      .class(buttonClasses.primarySm)
      .disabled(model.saving || model.conflict || !dirty(model))
      .on('click', FilesMessage.ClickedSave())
      .children(model.saving ? 'Saving…' : 'Save'),
  ]
}

/** The tree column's class: beside the file when wide (unless hidden), in turn with it when narrow. */
const treeClass = (model: FilesModel) => {
  if (model.showTree) return model.pane === 'tree' ? styles.tree.both : styles.tree.wideOnly
  return model.pane === 'tree' ? styles.tree.narrowOnly : styles.tree.none
}

const treeColumn = (h: H, model: FilesModel) =>
  h.div
    .attr('data-files-tree-column', '')
    .class(treeClass(model))
    .children(
      h.div
        .class(classes(styles.treeBar, phoneTargets))
        .children(
          queryField(h, model),
          changedToggle(h, model),
          h.button
            .attr('type', 'button')
            .attr('data-files-action', 'refresh')
            .attr('aria-label', 'Refresh files')
            .attr('data-tip', 'Refresh files')
            .class(buttonClasses.iconSm)
            .on('click', FilesMessage.ClickedRefresh())
            .children(h.span.attr('aria-hidden', 'true').class(iconMasks.refresh)),
        ),
      model.query === '' && model.treeMode === 'changed' && model.changes.status === 'loaded'
        ? changedList(h, model)
        : model.query === ''
          ? h.nav
              .attr('data-files-tree', '')
              .attr('aria-label', 'Workspace files')
              .on('keydown', payload => panelKey(payload) ?? (isTreeKey(payload.key) ? FilesMessage.PressedTreeKey({ key: payload.key }) : undefined), {
                preventDefault: true,
              })
              .class(classes(styles.treeBody, phoneTargets))
              .children(
                h.ul
                  .attr('role', 'tree')
                  .class(styles.group)
                  .children(...folderRows(h, model, '', 0, cursorOf(model))),
              )
          : results(h, model),
      rowActionsMenu(h, model),
    )

/** GitHub's pull request file tree: only the files the thread changed, with their count; pressed again, every file. */
const changedToggle = (h: H, model: FilesModel) => {
  if (model.changes.status !== 'loaded' || model.changes.files.length === 0) return null
  const changed = model.treeMode === 'changed'
  return h.button
    .attr('type', 'button')
    .attr('data-files-action', 'changed')
    .attr('aria-pressed', String(changed))
    .attr('aria-label', changed ? 'Show every file' : `Show only the ${model.changes.files.length} changed files`)
    .attr('data-tip', changed ? 'Show every file' : 'Show only the changed files')
    .class(classes(buttonClasses.ghostSm, styles.diffButton, changed && styles.pressed))
    .on('click', FilesMessage.ClickedTreeMode({ mode: changed ? 'all' : 'changed' }))
    .children(h.span.attr('aria-hidden', 'true').class(iconMasks.filter), String(model.changes.files.length))
}

const letterClass = (status: ChangedFile['status']) =>
  classes(styles.letter, status === 'added' && styles.letterAdded, status === 'deleted' && styles.letterDeleted)

const statusLabel = { added: 'added', modified: 'modified', deleted: 'deleted', renamed: 'renamed' } as const

/** The changed files, one row each: name, folder dimmed, `+N −M`, status letter; a deleted file has nothing to open. */
const changedList = (h: H, model: FilesModel) =>
  h.ul
    .attr('role', 'list')
    .attr('aria-label', 'Changed files')
    .attr('data-files-changed', '')
    .class(classes(styles.treeBody, phoneTargets))
    .children(
      ...[...model.changes.files]
        .sort((one, other) => one.path.localeCompare(other.path))
        .map(file =>
          h.li.key(file.path).children(
            h.button
              .attr('type', 'button')
              .attr('data-files-change', file.path)
              .attr('data-tip', `${file.path} (${statusLabel[file.status]})`)
              .attr('aria-current', file.path === model.file ? 'true' : 'false')
              .class(file.path === model.file ? styles.rowActive : styles.row)
              .style({ paddingInlineStart: '8px' })
              .disabled(file.status === 'deleted')
              .on('click', FilesMessage.PickedChange({ path: file.path }))
              .children(
                icon(h, iconMasks.file),
                h.span.class(styles.resultName).children(nameOf(file.path)),
                h.span.class(classes(styles.resultFolder, truncate)).children(folderOf(file.path)),
                h.span
                  .class(styles.changeCounts)
                  .children(h.span.class(styles.additions).children(`+${file.additions}`), h.span.class(styles.deletions).children(`−${file.deletions}`)),
                h.span.attr('aria-label', statusLabel[file.status]).class(letterClass(file.status)).children(statusLetter[file.status]),
              ),
          ),
        ),
    )

/** Go to file (GitHub's box at the top of the tree, VS Code's ⌘P): a combobox over the ranked paths below it. */
const queryField = (h: H, model: FilesModel) =>
  h.div.class(styles.queryRow).children(
    h.span.attr('aria-hidden', 'true').class(classes(iconMasks.search, styles.queryIcon)),
    h.input
      .ref(queryRef)
      .attr('type', 'search')
      .attr('data-files-query', '')
      .attr('role', 'combobox')
      .attr('aria-label', 'Go to file')
      .attr('aria-expanded', String(model.query !== ''))
      .attr('aria-controls', 'files-results')
      .attr('aria-activedescendant', model.results[model.resultCursor] === undefined ? '' : `files-result-${model.resultCursor}`)
      .attr('aria-keyshortcuts', 'Meta+P Control+P')
      .attr('placeholder', 'Go to file')
      .attr('autocomplete', 'off')
      .attr('spellcheck', 'false')
      .class(styles.query)
      .value(model.query)
      .on('input', ({ value }) => FilesMessage.TypedQuery({ value }))
      .on(
        'keydown',
        payload => panelKey(payload) ?? (isQueryKey(payload.key) && !payload.composing ? FilesMessage.PressedQueryKey({ key: payload.key }) : undefined),
        {
          preventDefault: true,
        },
      ),
    model.query === '' ? h.kbd.attr('aria-hidden', 'true').class(styles.kbd).children('⌘P') : null,
  )

const folderOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/')))
const nameOf = (path: string) => path.slice(path.lastIndexOf('/') + 1)

/** The ranked paths, name first and its folder dimmed after it (VS Code's Quick Open rows); `:42` offers its line. */
const results = (h: H, model: FilesModel) => {
  const { path, line } = parseQuery(model.query)
  if (path === '')
    return h.div
      .attr('data-files-results', '')
      .class(styles.treeBody)
      .children(
        h.p
          .class(styles.note)
          .children(
            model.file === '' ? 'Open a file to go to one of its lines.' : line > 0 ? `Enter: line ${line} of ${nameOf(model.file)}` : 'Type a line number.',
          ),
      )
  if (model.resultsError !== '')
    return h.div.attr('data-files-results', '').class(styles.treeBody).children(h.p.class(styles.failed).children(model.resultsError))
  return h.ul
    .attr('id', 'files-results')
    .attr('role', 'listbox')
    .attr('aria-label', 'Matching files')
    .attr('data-files-results', '')
    .class(classes(styles.treeBody, phoneTargets))
    .children(
      ...model.results.map((result, index) =>
        h.li
          .key(result)
          .attr('id', `files-result-${index}`)
          .attr('role', 'option')
          .attr('aria-selected', String(index === model.resultCursor))
          .attr('data-files-result', result)
          .class(index === model.resultCursor ? styles.rowActive : styles.row)
          .style({ paddingInlineStart: '8px' })
          .on('click', FilesMessage.PickedResult({ path: result }))
          .children(
            icon(h, iconMasks.file),
            h.span.class(styles.resultName).children(nameOf(result)),
            h.span.class(classes(styles.resultFolder, truncate)).children(folderOf(result)),
          ),
      ),
      model.results.length === 0 ? h.li.attr('role', 'none').class(styles.note).children(`No file matches “${path}”.`) : null,
    )
}

/** The open file's path as one button per folder (each reveals it in the tree), then the file's own name. */
const crumbs = (h: H, model: FilesModel) => {
  const segments = model.file.split('/')
  const name = segments.pop() ?? ''
  return h.nav
    .attr('data-files-crumbs', '')
    .attr('aria-label', model.file === '' ? 'No file open' : model.file)
    .class(styles.crumbs)
    .children(
      ...segments.flatMap((segment, index) => {
        const path = segments.slice(0, index + 1).join('/')
        return [
          h.button
            .key(path)
            .attr('type', 'button')
            .attr('data-files-crumb', path)
            .attr('data-tip', `Show ${path} in the tree`)
            .class(classes(styles.crumb, truncate))
            .on('click', FilesMessage.ClickedCrumb({ path }))
            .children(segment),
          h.span.key(`${path}/`).attr('aria-hidden', 'true').class(styles.crumbSep).children('/'),
        ]
      }),
      name === '' ? null : h.span.attr('data-files-crumb-file', '').attr('data-tip', model.file).class(classes(styles.crumbFile, truncate)).children(name),
    )
}

const fileBar = (h: H, model: FilesModel) =>
  h.div.class(classes(styles.bar, phoneTargets)).children(
    h.span
      .class(styles.back)
      .children(
        h.button
          .attr('type', 'button')
          .attr('data-files-action', 'back')
          .attr('aria-label', 'Back to the file tree')
          .class(buttonClasses.iconSm)
          .on('click', FilesMessage.ClickedBack())
          .children(h.span.attr('aria-hidden', 'true').class(iconMasks.arrowLeft)),
      ),
    h.span.class(styles.treeToggle).children(
      h.button
        .attr('type', 'button')
        .attr('data-files-action', 'tree')
        .attr('aria-label', model.showTree ? 'Hide the file tree' : 'Show the file tree')
        .attr('data-tip', model.showTree ? 'Hide the file tree' : 'Show the file tree')
        .attr('aria-pressed', String(model.showTree))
        .class(buttonClasses.iconSm)
        .on('click', FilesMessage.ClickedTree())
        .children(h.span.attr('aria-hidden', 'true').class(iconMasks.sidebar)),
    ),
    crumbs(h, model),
    h.span.attr('role', 'status').attr('data-files-state', '').class(styles.meta).children(statusOf(model)),
    diffButton(h, model),
    ...actions(h, model),
    fileActionsMenu(h, model),
  )

/** GitHub's `+12 −3` beside a changed file, pressed to draw its change inline (Zed's expand all hunks). */
const diffButton = (h: H, model: FilesModel) => {
  const change = changeOf(model)
  if (change === undefined || model.doc !== 'text' || model.editing) return null
  return h.button
    .attr('type', 'button')
    .attr('data-files-action', 'diff')
    .attr('aria-pressed', String(model.diff))
    .attr('aria-label', `${model.diff ? 'Hide' : 'Show'} the changes against the base: ${change.additions} added, ${change.deletions} removed`)
    .attr('data-tip', model.diff ? 'Hide the changes' : 'Show the changes against the base')
    .class(classes(buttonClasses.ghostSm, styles.diffButton, model.diff && styles.pressed))
    .on('click', FilesMessage.ClickedDiff())
    .children(h.span.class(styles.additions).children(`+${change.additions}`), h.span.class(styles.deletions).children(`−${change.deletions}`))
}

const conflictBanner = (h: H) =>
  h.div
    .attr('role', 'alert')
    .attr('data-files-conflict', '')
    .class(classes(styles.banner, phoneTargets))
    .children(
      h.span.class(styles.bannerText).children('This file changed on disk after you started editing, often by an agent turn.'),
      h.div
        .class(styles.bannerActions)
        .children(
          h.button
            .attr('type', 'button')
            .attr('data-files-action', 'reload')
            .class(buttonClasses.secondarySm)
            .on('click', FilesMessage.ClickedReload())
            .children('Reload'),
          h.button
            .attr('type', 'button')
            .attr('data-files-action', 'overwrite')
            .class(buttonClasses.ghostSm)
            .on('click', FilesMessage.ClickedOverwrite())
            .children('Overwrite'),
        ),
    )

/** VS Code's find box: docked at the code's top right, `3 of 12`, ↑ ↓ and close; a full-width row in a narrow pane. */
const findBox = (h: H, model: FilesModel) => {
  const count = FilesText.findMatches({ text: shownText(model), query: model.findQuery }).length
  const label = model.findQuery === '' ? '' : count === 0 ? 'No results' : `${Math.min(model.findIndex, count - 1) + 1} of ${count}`
  return h.div
    .attr('role', 'search')
    .attr('aria-label', 'Find in file')
    .attr('data-files-find', '')
    .class(classes(styles.findBox, phoneTargets))
    .children(
      h.input
        .ref(findRef)
        .attr('type', 'search')
        .attr('data-files-find-input', '')
        .attr('aria-label', 'Find in file')
        .attr('placeholder', 'Find')
        .attr('autocomplete', 'off')
        .attr('spellcheck', 'false')
        .class(styles.findInput)
        .value(model.findQuery)
        .on('input', ({ value }) => FilesMessage.TypedFind({ value }))
        .on(
          'keydown',
          payload =>
            panelKey(payload) ??
            (isFindKey(payload.key) && !payload.composing ? FilesMessage.PressedFindKey({ key: payload.key, shift: payload.shift }) : undefined),
          { preventDefault: true },
        ),
      h.span.attr('role', 'status').attr('data-files-find-count', '').class(styles.findCount).children(label),
      h.button
        .attr('type', 'button')
        .attr('data-files-action', 'find-previous')
        .attr('aria-label', 'Previous match (⇧Enter)')
        .class(buttonClasses.iconSm)
        .disabled(count === 0)
        .on('click', FilesMessage.ClickedFindStep({ step: 'previous' }))
        .children(h.span.attr('aria-hidden', 'true').class(classes(iconMasks.chevronDown, styles.flip))),
      h.button
        .attr('type', 'button')
        .attr('data-files-action', 'find-next')
        .attr('aria-label', 'Next match (Enter)')
        .class(buttonClasses.iconSm)
        .disabled(count === 0)
        .on('click', FilesMessage.ClickedFindStep({ step: 'next' }))
        .children(h.span.attr('aria-hidden', 'true').class(iconMasks.chevronDown)),
      h.button
        .attr('type', 'button')
        .attr('data-files-action', 'find-close')
        .attr('aria-label', 'Close find (Esc)')
        .class(buttonClasses.iconSm)
        .on('click', FilesMessage.ClickedFindClose())
        .children(h.span.attr('aria-hidden', 'true').class(iconMasks.close)),
    )
}

/** The file bar's ⋯: Reveal in Finder and Open in editor for the file it shows (VS Code's editor title bar ⋯). */
const fileActionsMenu = (h: H, model: FilesModel) => {
  if (!model.owner || model.file === '') return null
  return Menu(h, {
    key: 'files-menu',
    props: { open: model.menu, id: 'files-menu', items: fileMenuItems.map(item => ({ ...item })), side: 'bottom', align: 'end' },
    onEmit: {
      Picked: ({ value }) => (isFileAction(value) ? FilesMessage.PickedFileAction({ action: value }) : undefined),
      Highlighted: () => undefined,
      RequestedQuery: () => undefined,
      Settled: () => undefined,
      RequestedOpen: () => FilesMessage.ToggledFileMenu({ open: true }),
      RequestedClose: () => FilesMessage.ToggledFileMenu({ open: false }),
    },
    view: menu =>
      h.span.children(
        menu
          .trigger({ element: h.button })
          .attr('type', 'button')
          .attr('id', 'files-menu-trigger')
          .attr('data-files-action', 'menu')
          .attr('aria-label', 'File actions')
          .attr('data-tip', 'File actions')
          .attr('data-tip-side', 'bottom')
          .class(buttonClasses.iconSm)
          .children(h.span.attr('aria-hidden', 'true').class(iconMasks.dots)),
        menu.positioner(h.div.class(headerChip.positioner)).children(
          menu
            .popup(h.div.class(headerChip.popup))
            .attr('data-files-menu', model.file)
            .attr('aria-label', `File actions for ${model.file}`)
            .children(
              ...fileMenuItems.map(item =>
                menu.item({ element: h.div, value: item.value }).class(headerChip.entry).attr('data-files-menu-item', item.value).children(item.label),
              ),
            ),
        ),
      ),
  })
}

/** A right click on a tree row (VS Code's explorer): the same two on that file or folder, at the pointer. */
const rowActionsMenu = (h: H, model: FilesModel) => {
  if (!model.owner) return null
  const open = model.rowMenu
  return Menu(h, {
    key: 'files-row-menu',
    props: {
      open: open !== null,
      items: fileMenuItems.map(item => ({ ...item })),
      anchor: { x: open?.x ?? 0, y: open?.y ?? 0, width: 0, height: 0 },
      side: 'bottom',
      align: 'start',
    },
    onEmit: {
      Picked: ({ value }) => (isFileAction(value) ? FilesMessage.PickedRowAction({ action: value }) : undefined),
      Highlighted: () => undefined,
      RequestedQuery: () => undefined,
      Settled: () => undefined,
      RequestedOpen: () => undefined,
      RequestedClose: () => FilesMessage.ClosedRowMenu(),
    },
    view: menu =>
      menu.positioner(h.div.class(headerChip.positioner)).children(
        menu
          .popup(h.div.class(headerChip.popup))
          .attr('data-files-row-menu', open?.path ?? '')
          .attr('aria-label', open === null ? 'File actions' : `File actions for ${open.path}`)
          .children(
            ...fileMenuItems.map(item =>
              menu.item({ element: h.div, value: item.value }).class(headerChip.entry).attr('data-files-row-menu-item', item.value).children(item.label),
            ),
          ),
      ),
  })
}

const fileColumn = (h: H, model: FilesModel) =>
  h.div
    .attr('data-files-file-column', '')
    .class(model.pane === 'file' ? styles.file.shown : styles.file.wideOnly)
    .children(
      fileBar(h, model),
      model.conflict ? conflictBanner(h) : null,
      model.findOpen && model.doc === 'text' ? findBox(h, model) : null,
      h.div.class(styles.body).children(content(h, model)),
    )

export const FilesNoDeps = FilesDef.make({
  init: $ =>
    $.set({
      thread: '',
      refusal: '',
      dirs: {},
      expanded: [''],
      cursor: '',
      showTree: true,
      pane: 'tree',
      file: '',
      line: 0,
      doc: 'none',
      text: '',
      bytes: 0,
      image: '',
      error: '',
      editing: false,
      draft: '',
      saving: false,
      conflict: false,
      notice: '',
      reloading: false,
      highlighted: null,
      query: '',
      results: [],
      resultCursor: 0,
      resultsError: '',
      findOpen: false,
      findQuery: '',
      findIndex: 0,
      changes: { status: 'unknown', files: [], note: '' },
      diff: false,
      treeMode: 'all',
      owner: !pageViewer.guest(),
      menu: false,
      rowMenu: null,
    }).run(StartFiles.make()),
  update: {
    Started: ($, { thread, file, line, diff }) => {
      const started = $.evolve({ thread, diff, dirs: { '': loadingDir }, changes: { status: 'loading', files: [], note: '' } }).run(
        ListFolder.make({ thread, path: '' }),
        LoadChanges.make({ thread }),
      )
      return file === '' ? started : openFile(started.evolve({ pane: 'file' }), file, line)
    },
    Refused: ($, { hint }) => $.evolve({ refusal: hint }),
    ReadUrl: ($, { file, line, diff }) => {
      if ($.model.thread === '' || dirty($.model)) return $
      if (file === $.model.file) return $.evolve({ line: lineOf(line), diff: diff === '1' })
      return openFile($.evolve({ diff: diff === '1' }), file, lineOf(line))
    },
    LoadedChanges: ($, { files, note }) => $.evolve({ changes: { status: 'loaded', files: [...files], note } }),
    ChangesFailed: ($, { message }) => $.evolve({ changes: { status: 'failed', files: [], note: message } }),
    ClickedDiff: $ => $.evolve({ diff: !$.model.diff }).run(filesUrl.save({ diff: $.model.diff ? '' : '1' })),
    ClickedTreeMode: ($, { mode }) => $.evolve({ treeMode: mode }),
    PickedChange: ($, { path }) => pickPath($, { path, line: 0, diff: true }),
    Listed: ($, { path, entries, truncated }) =>
      $.evolve({ dirs: { ...$.model.dirs, [path]: { status: 'loaded', entries: [...entries], truncated, error: '' } } }),
    ListFailed: ($, { path, message }) => $.evolve({ dirs: { ...$.model.dirs, [path]: { status: 'failed', entries: [], truncated: false, error: message } } }),
    PressedTreeKey: ($, { key }) => {
      const rows = visibleRows($.model)
      const at = rows.findIndex(row => row.path === cursorOf($.model, rows))
      const row = rows[at]
      if (row === undefined) return $
      const moveTo = (index: number) => {
        const next = rows[Math.max(0, Math.min(rows.length - 1, index))]
        return next === undefined || next.path === row.path
          ? $
          : $.evolve({ cursor: next.path }).run(HtmlCommand.focus(cursorRef, () => FilesMessage.FocusedRow()))
      }
      switch (key) {
        case 'ArrowDown':
          return moveTo(at + 1)
        case 'ArrowUp':
          return moveTo(at - 1)
        case 'Home':
          return moveTo(0)
        case 'End':
          return moveTo(rows.length - 1)
        case 'ArrowRight':
          if (!row.folder) return $
          if (!row.open) return toggleFolder($.evolve({ cursor: row.path }), row.path)
          return rows[at + 1]?.parent === row.path ? moveTo(at + 1) : $
        case 'ArrowLeft':
          if (row.folder && row.open) return toggleFolder($.evolve({ cursor: row.path }), row.path)
          return row.parent === '' ? $ : moveTo(rows.findIndex(each => each.path === row.parent))
      }
    },
    FocusedRow: $ => $,
    PressedPanelKey: ($, { key }) =>
      key === 'find'
        ? $.evolve({ findOpen: true, pane: 'file' }).run(
            HtmlCommand.focus(findRef, () => FilesMessage.FocusedQuery()),
            HtmlCommand.select(findRef, () => FilesMessage.FocusedQuery()),
          )
        : $.evolve({ pane: 'tree', showTree: true }).run(
            HtmlCommand.focus(queryRef, () => FilesMessage.FocusedQuery()),
            HtmlCommand.select(queryRef, () => FilesMessage.FocusedQuery()),
          ),
    TypedFind: ($, { value }) => {
      const typed = $.evolve({ findQuery: value, findIndex: firstMatchFrom($.model, value) })
      return FilesText.findMatches({ text: shownText($.model), query: value }).length === 0 ? typed : typed.run(scrollToMatch)
    },
    PressedFindKey: ($, { key, shift }) => (key === 'Escape' ? $.evolve({ findOpen: false }) : stepMatch($, shift ? -1 : 1)),
    ClickedFindStep: ($, { step }) => stepMatch($, step === 'next' ? 1 : -1),
    ClickedFindClose: $ => $.evolve({ findOpen: false }),
    FocusedQuery: $ => $,
    TypedQuery: ($, { value }) => {
      const typed = $.evolve({ query: value, resultCursor: 0, resultsError: '' })
      const { path } = parseQuery(value)
      return path === '' ? typed.evolve({ results: [] }) : typed.run(SearchFiles.make({ thread: $.model.thread, query: path }))
    },
    FoundFiles: ($, { query, paths }) => (query === parseQuery($.model.query).path ? $.evolve({ results: [...paths], resultsError: '' }) : $),
    FindFilesFailed: ($, { query, message }) => (query === parseQuery($.model.query).path ? $.evolve({ results: [], resultsError: message }) : $),
    PressedQueryKey: ($, { key }) => {
      const last = $.model.results.length - 1
      switch (key) {
        case 'ArrowDown':
          return $.evolve({ resultCursor: Math.min(last, $.model.resultCursor + 1) })
        case 'ArrowUp':
          return $.evolve({ resultCursor: Math.max(0, $.model.resultCursor - 1) })
        case 'Escape':
          return $.model.query === ''
            ? $.run(HtmlCommand.focus(cursorRef, () => FilesMessage.FocusedRow()))
            : $.evolve({ query: '', results: [], resultCursor: 0, resultsError: '' })
        case 'Enter': {
          const { path, line } = parseQuery($.model.query)
          if (path === '') return line > 0 && $.model.file !== '' ? goToLine($, line) : $
          const picked = $.model.results[$.model.resultCursor]
          return picked === undefined ? $ : pickPath($, { path: picked, line, diff: false })
        }
      }
    },
    PickedResult: ($, { path }) => pickPath($, { path, line: parseQuery($.model.query).line, diff: false }),
    ClickedFolder: ($, { path }) => toggleFolder($.evolve({ cursor: path }), path),
    ClickedFile: ($, { path }) => {
      if (dirty($.model)) return $.evolve({ notice: 'Save or cancel the edit first.' })
      if (path === $.model.file && $.model.doc !== 'failed') return $.evolve({ cursor: path, pane: 'file' })
      return openFile($.evolve({ cursor: path, pane: 'file', diff: false }).run(filesUrl.save({ file: path, line: '', diff: '' }, 'push')), path, 0)
    },
    ClickedCrumb: ($, { path }) => {
      const folders = path === '' ? [''] : [...ancestorsOf(`${path}/`)]
      const unlisted = folders.filter(folder => $.model.dirs[folder] === undefined)
      return $.evolve({
        pane: 'tree',
        showTree: true,
        cursor: path,
        expanded: [...new Set([...$.model.expanded, ...folders])],
        dirs: { ...$.model.dirs, ...Object.fromEntries(unlisted.map(folder => [folder, loadingDir])) },
      })
        .run(...unlisted.map(folder => listFolder($.model, folder)))
        .run(HtmlCommand.focus(cursorRef, () => FilesMessage.FocusedRow()))
    },
    ClickedBack: $ => $.evolve({ pane: 'tree' }).run(HtmlCommand.focus(cursorRef, () => FilesMessage.FocusedRow())),
    ClickedLine: ($, { line }) => $.evolve({ line }).run(filesUrl.save({ line: String(line) })),
    ClickedTree: $ => $.evolve({ showTree: !$.model.showTree }),
    ClickedRefresh: $ => {
      const folders = $.model.expanded.filter(folder => $.model.dirs[folder] !== undefined)
      const relisted = $.run(...folders.map(folder => listFolder($.model, folder)), LoadChanges.make({ thread: $.model.thread }))
      return $.model.file === '' || $.model.editing ? relisted : relisted.run(OpenFile.make({ thread: $.model.thread, path: $.model.file }))
    },
    ToggledFileMenu: ($, { open }) => $.evolve({ menu: open, rowMenu: null }),
    OpenedRowMenu: ($, { path, x, y }) => (path === '' ? $ : $.evolve({ rowMenu: { path, x, y }, menu: false })),
    ClosedRowMenu: $ => $.evolve({ rowMenu: null }),
    PickedFileAction: ($, { action }) => runFileAction($, $.model.file, action),
    PickedRowAction: ($, { action }) => runFileAction($, $.model.rowMenu?.path ?? '', action),
    Opened: ($, { path, text, bytes }) => {
      if (path !== $.model.file) return $
      const opened = highlight(
        $.evolve({ doc: 'text', text, bytes, error: '', reloading: false, highlighted: text === $.model.text ? $.model.highlighted : null }),
        path,
        text,
      )
      return $.model.line > 0 && !$.model.reloading
        ? opened.run(HtmlCommand.scrollIntoView(lineRef, () => FilesMessage.Scrolled(), { block: 'center' }))
        : opened
    },
    OpenedImage: ($, { path, src, bytes }) => (path === $.model.file ? $.evolve({ doc: 'image', image: src, bytes, text: '', error: '' }) : $),
    OpenedBinary: ($, { path }) => (path === $.model.file ? $.evolve({ doc: 'binary', text: '', bytes: 0, error: '' }) : $),
    OpenFailed: ($, { path, message }) => (path === $.model.file ? $.evolve({ doc: 'failed', error: message }) : $),
    ClickedEdit: $ =>
      $.model.doc === 'text'
        ? $.evolve({ editing: true, draft: $.model.text, notice: '' }).run(
            HtmlCommand.focus(editorRef, () => FilesMessage.FocusedQuery(), { preventScroll: true }),
          )
        : $,
    // The draft is coloured again as it changes; a line whose tokens no longer match stays plain until they come back.
    TypedDraft: ($, { value }) => highlight($.evolve({ draft: value }), $.model.file, value),
    ClickedSave: $ =>
      !dirty($.model) || $.model.saving || $.model.conflict
        ? $
        : $.evolve({ saving: true, notice: '' }).run(SaveFile.make({ thread: $.model.thread, path: $.model.file, text: $.model.draft, overwrite: false })),
    ClickedCancel: $ => {
      const left = $.evolve({ editing: false, draft: '', conflict: false, notice: '' })
      return $.model.draft === $.model.text ? left : highlight(left, $.model.file, $.model.text)
    },
    Saved: ($, { path, text }) =>
      path === $.model.file
        ? highlight(
            $.evolve({
              saving: false,
              editing: false,
              conflict: false,
              text,
              draft: '',
              bytes: new TextEncoder().encode(text).length,
              notice: 'Saved',
              highlighted: null,
            }).run(LoadChanges.make({ thread: $.model.thread })),
            path,
            text,
          )
        : $,
    Highlighted: ($, { path, text, lines }) => (path === $.model.file && text === shownText($.model) ? $.evolve({ highlighted: lines }) : $),
    SaveConflict: $ => $.evolve({ saving: false, conflict: true }),
    SaveFailed: ($, { message }) => $.evolve({ saving: false, notice: message }),
    ClickedReload: $ =>
      $.evolve({ editing: false, draft: '', conflict: false, doc: 'loading' }).run(OpenFile.make({ thread: $.model.thread, path: $.model.file })),
    ClickedOverwrite: $ =>
      $.evolve({ saving: true, conflict: false }).run(SaveFile.make({ thread: $.model.thread, path: $.model.file, text: $.model.draft, overwrite: true })),
    Scrolled: $ => $,
    Watched: ($, { path, event }) => {
      if (event._tag === 'Ready') return $
      const relisted = $.model.dirs[path]?.status === 'loaded' ? $.run(listFolder($.model, path)) : $
      // A draft stays the person's: Save finds the change on disk and offers Reload or Overwrite.
      if (path !== $.model.file || $.model.editing || $.model.doc === 'loading' || $.model.doc === 'none') return relisted
      return relisted.evolve({ reloading: true }).run(OpenFile.make({ thread: $.model.thread, path }), LoadChanges.make({ thread: $.model.thread }))
    },
    WatchFailed: $ => $,
  },
  subscriptions: ({ model }) => [
    Subscription.make('filesUrl', filesUrl.changes.pipe(Stream.map(values => FilesMessage.ReadUrl(values)))),
    ...watchedPaths(model).map(path => Subscription.make('files-watch', [model.thread, path], watching)),
  ],
  view: (h, model) => {
    if (model.refusal !== '')
      return h.section
        .attr('data-files-panel', '')
        .class(styles.root)
        .children(PanelParts.empty(h, { icon: iconMasks.folder, title: 'No thread', text: model.refusal }))
    return h.section
      .attr('data-files-panel', model.thread)
      .attr('data-files-pane', model.pane)
      .attr('aria-label', 'Files')
      .class(styles.root)
      .on('keydown', panelKey, { preventDefault: true })
      .children(h.div.class(styles.layout).children(treeColumn(h, model), fileColumn(h, model)))
  },
})

export const Files = FilesNoDeps.pipe(
  Component.provide([StartFiles.layer, ListFolder.layer, OpenFile.layer, SaveFile.layer, HighlightFile.layer, SearchFiles.layer, LoadChanges.layer], {
    local: true,
  }),
)

export default { component: Files, events: IslandEvents } satisfies IslandModule
