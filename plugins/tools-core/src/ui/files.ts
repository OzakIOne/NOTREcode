import { Command, Component, Subscription, UiSchema, type View } from '@effect/ui'
import { Html, HtmlCommand } from '@effect/ui/html'
import { css } from '@maocode/design/css'
import { IslandEvents, type IslandModule, IslandParams } from '@maocode/web-plugin'
import { type MarkdownRefs, markdownNodes } from '@maocode/web-plugin/markdown'
import { prose } from '@maocode/web-plugin/markdown-blocks'
import { buttonClasses } from '@maocode/web-plugin/button-classes'
import { KernelClient } from '@maocode/web-plugin/client'
import { classes, phoneTargets, truncate } from '@maocode/web-plugin/design'
import { describeError } from '@maocode/web-plugin/errors'
import { Highlight, type Tone } from '@maocode/web-plugin/highlight'
import { RevealActiveListRow } from '@maocode/web-plugin/keyboard-list'
import { iconMasks } from '@maocode/web-plugin/icons'
import { PanelParts } from '@maocode/web-plugin/panel'
import { SelectField } from '@maocode/web-plugin/select-field'
import { PanelUrl } from '@maocode/web-plugin/url-state'
import { Effect, Schema, Stream } from 'effect'
import { FsEntry, fsList, fsMentions, fsReadImage, fsReadText, FsWatchEvent, fsWatch, fsWrite } from '../contracts.ts'
import { FileIcons } from './file-icons.ts'
import { FilesPackage } from './files-package.ts'
import { type ChangeBlock, type ChangedFolder, type DeletedLine, FilesText, type Match } from './files-text.ts'

/**
 * The Files panel (`plans/work/dsh-gap-2026-12-04.md` row 4), ported from dshfiles' `editor` panel and laid out like it:
 * a bar with the tree toggle, the open file's path and its actions; the workspace tree above (folders listed one level
 * at a time, as they open: `fs.list`); the file below with line numbers (`fs.readText`, images through `fs.readImage`);
 * a status line. Edit turns the file into a text box and Save (⌘S) writes it with `fs.write`, which refuses a file an
 * agent changed since it was opened: the panel then offers Reload or Overwrite, as DSH's conflict dialog does.
 *
 * Each panel keeps its own tree, file and line: the open file and line are this panel's URL state (shareable, Back and
 * Forward move through files), the folders it opened are its own model. The thread is the panel's `threadId` param.
 */

/** This panel's shareable state: the open file and the selected line (`p.tools-core.<panel>.file`). */
export const filesUrl = PanelUrl.make({
  plugin: 'tools-core',
  fields: { file: Schema.String, line: Schema.String, diff: Schema.String, view: Schema.String, changesAs: Schema.String },
  defaults: { file: '', line: '', diff: '', view: '', changesAs: '' },
})

/**
 * The files the viewer can draw as a document as well as source (GitHub's Preview and Code for a README, VS Code's
 * Markdown preview, WebStorm's package.json scripts): a Markdown file, and a `package.json` as its scripts and
 * dependencies. Every other file is source only.
 */
const renderedKind = (path: string): 'markdown' | 'package' | null => {
  const name = path.slice(path.lastIndexOf('/') + 1).toLowerCase()
  if (name === 'package.json') return 'package'
  return /\.(?:md|mdx|markdown)$/u.test(name) ? 'markdown' : null
}

/** Which of the two a renderable file shows: `source` when the URL says so or names a line (GitHub's `#L42` shows code). */
const viewOf = (url: { readonly view: string; readonly line: number }) => (url.view === 'source' || url.line > 0 ? 'source' : 'preview')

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

/**
 * A comment on lines of a file, waiting to be sent: an annotation draft of the panel's thread (`annotations.list`) that
 * names a file. The panel calls the annotations by operation id, so that plugin stays optional: without it the panel
 * offers no Comment and nothing else changes.
 */
const CodeDraft = Schema.Struct({
  id: Schema.String,
  path: Schema.String,
  startLine: Schema.Int,
  endLine: Schema.Int,
  side: Schema.Literals(['new', 'old']),
  comment: Schema.String,
})
type CodeDraft = typeof CodeDraft.Type

const DraftsAnswer = Schema.Struct({ annotations: Schema.Array(CodeDraft) })

/** A thread Send can go to (`threads.list`): its name, its id kept for the call. */
const ThreadChoice = Schema.Struct({ id: Schema.String, title: Schema.String })

const ThreadsAnswer = Schema.Struct({ threads: Schema.Array(ThreadChoice) })

const SentAnswer = Schema.Struct({ threadId: Schema.String })

/** The comment box's keys, as GitHub's: ⌘Enter or Ctrl+Enter adds the comment, Esc leaves it. */
const CommentKey = Schema.Literals(['submit', 'cancel'])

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

const FileView = Schema.Literals(['preview', 'source'])

const ChangesAs = Schema.Literals(['list', 'tree'])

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

export const FilesMessage = UiSchema.TaggedEnum({
  /** The panel's thread, file and line as it opened: params first, then its URL state. */
  /** `goto`: opened by Go to file (⌘P anywhere on the page): the caret goes to the Go to file box. */
  Started: {
    thread: Schema.String,
    file: Schema.String,
    line: Schema.Int,
    diff: Schema.Boolean,
    view: FileView,
    changesAs: ChangesAs,
    goto: Schema.optionalKey(Schema.Boolean),
  },
  /** The panel was opened without a thread: its one line is the hint that names it. */
  Refused: { hint: Schema.String },
  /** Back or Forward moved this panel's URL state. */
  ReadUrl: { file: Schema.String, line: Schema.String, diff: Schema.String, view: Schema.String, changesAs: Schema.String },
  /** The changed files as one flat list or as their folders (VS Code's Source Control View as List / View as Tree). */
  ClickedChangesAs: { as: ChangesAs },
  /** A folder of the changed-files tree opened or closed. */
  ClickedChangeFolder: { path: Schema.String },
  /** A change's gutter mark pressed: its peek opens under it, or closes when it was open (VS Code's quick diff). */
  ClickedChangeMarker: { index: Schema.Int },
  /** The peek's ↑ or ↓: the previous or next change, wrapping at the ends. */
  ClickedPeekStep: { step: Schema.Literals(['previous', 'next']) },
  /** The peek's × or Esc. */
  ClickedPeekClose: {},
  /** The peek's Open diff: the whole change drawn inline, at this change. */
  ClickedPeekDiff: {},
  /** The file bar's Preview or Source, for a file the viewer can draw as a document (GitHub's Preview and Code). */
  ClickedView: { view: FileView },
  /** A relative link in a rendered Markdown file: the file it names opens here, at its line when it names one. */
  ClickedLink: { path: Schema.String, line: Schema.Int },
  /** A package.json script's Run: a new terminal on the thread types `command` (`page.terminal.run`). */
  ClickedRun: { command: Schema.String },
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
  /** A line number pressed; with Shift, the selection runs from the selected line to it (GitHub's shift-click range). */
  ClickedLine: { line: Schema.Int, shift: Schema.Boolean },
  /** Comment on the selected lines (GitHub's `+`, Cursor's Add to chat): the box opens under them. */
  ClickedComment: {},
  TypedComment: { value: Schema.String },
  PressedCommentKey: { key: CommentKey },
  ClickedAddComment: {},
  ClickedCancelComment: {},
  /** The panel thread's comments on files (`annotations.list`), or the annotations plugin is not there. */
  LoadedDrafts: { drafts: Schema.Array(CodeDraft) },
  DraftsUnavailable: {},
  ClickedRemoveDraft: { id: Schema.String },
  /** Every comment waiting to be sent dropped at once (GitHub's Discard review). */
  ClickedDiscardComments: {},
  /** Where Send goes: `''` this thread, `new` a new thread, else a thread id. */
  PickedSendTo: { value: Schema.String },
  ClickedSendComments: {},
  SentComments: { threadId: Schema.String },
  CommentFailed: { message: Schema.String },
  LoadedThreads: { threads: Schema.Array(ThreadChoice) },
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
  /** A Markdown file or a package.json drawn as a document, or as its source: this panel's URL state. */
  view: FileView,
  /** The changed files as a list or a tree: this panel's URL state, so two panels keep their own. */
  changesAs: ChangesAs,
  /** The changed-files tree's closed folders: every folder starts open, as VS Code's Source Control tree does. */
  changesClosed: Schema.Array(Schema.String),
  /** The change the quick diff peek shows (its index among the open file's changes), and whether it is open. */
  peek: Schema.Int,
  peekOpen: Schema.Boolean,
  /** The other end of a shift-click range; 0 when one line is selected. */
  rangeEnd: Schema.Int,
  /** The comment box under the selected lines, its text and whether an add is in flight. */
  commenting: Schema.Boolean,
  comment: Schema.String,
  /** The comments on files waiting to be sent; null while unknown or without the annotations plugin: no Comment then. */
  drafts: Schema.NullOr(Schema.Array(CodeDraft)),
  sendTo: Schema.String,
  threads: Schema.Array(ThreadChoice),
  sendingComments: Schema.Boolean,
  commentError: Schema.String,
  /** Where the last Send went, said in the bar until the next comment; `''` before any. */
  sentTo: Schema.String,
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
          const line = lineOf(url.file === '' ? (params['line'] ?? '') : url.line)
          return FilesMessage.Started({
            thread,
            file,
            line,
            diff: url.diff === '1',
            view: viewOf({ view: url.view, line }),
            changesAs: url.changesAs === 'tree' ? 'tree' : 'list',
            goto: params['goto'] === 'file',
          })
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

/** The panel thread's comments on files: the annotation drafts that name a file. */
export class LoadDrafts extends Command.Service<LoadDrafts>()('files-island/LoadDrafts', {
  args: { thread: Schema.String },
  success: FilesMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ thread }) =>
        client.invokeById('annotations.list', { threadId: thread }).pipe(
          Effect.flatMap(Schema.decodeUnknownEffect(DraftsAnswer)),
          Effect.match({
            onSuccess: answer => FilesMessage.LoadedDrafts({ drafts: answer.annotations.filter(draft => draft.path !== '') }),
            onFailure: () => FilesMessage.DraftsUnavailable(),
          }),
        )
    }),
  )
}

const CommentWrite = Schema.Union([
  Schema.TaggedStruct('Add', { path: Schema.String, startLine: Schema.Int, endLine: Schema.Int, text: Schema.String, comment: Schema.String }),
  Schema.TaggedStruct('Remove', { id: Schema.String }),
  Schema.TaggedStruct('RemoveAll', {}),
  Schema.TaggedStruct('Send', { to: Schema.String }),
])

/**
 * One comment write through the annotations (`annotations.add`, `.remove`, `.send`), by operation id: an add or a
 * removal answers the drafts left, a send the thread the message went to.
 */
export class WriteComments extends Command.Service<WriteComments>()('files-island/WriteComments', {
  args: { thread: Schema.String, write: CommentWrite },
  success: FilesMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      const drafts = (answer: Schema.Json) =>
        Effect.map(Schema.decodeUnknownEffect(DraftsAnswer)(answer), decoded =>
          FilesMessage.LoadedDrafts({ drafts: decoded.annotations.filter(draft => draft.path !== '') }),
        )
      return ({ thread, write }) => {
        const call: Effect.Effect<FilesMessage, unknown> =
          write._tag === 'Add'
            ? client
                .invokeById('annotations.add', {
                  threadId: thread,
                  text: write.text,
                  comment: write.comment,
                  path: write.path,
                  startLine: write.startLine,
                  endLine: write.endLine,
                })
                .pipe(Effect.flatMap(drafts))
            : write._tag === 'Remove' || write._tag === 'RemoveAll'
              ? client
                  .invokeById(
                    'annotations.remove',
                    write._tag === 'Remove' ? { threadId: thread, id: write.id, confirm: true } : { threadId: thread, confirm: true },
                  )
                  .pipe(Effect.flatMap(drafts))
              : client.invokeById('annotations.send', write.to === '' ? { threadId: thread } : { threadId: thread, to: write.to }).pipe(
                  Effect.flatMap(Schema.decodeUnknownEffect(SentAnswer)),
                  Effect.map(sent => FilesMessage.SentComments({ threadId: sent.threadId })),
                )
        return call.pipe(Effect.catch(error => Effect.succeed(FilesMessage.CommentFailed({ message: `${describeError(error)}. Try again.` }))))
      }
    }),
  )
}

/** The threads Send can go to, most recently updated first (`threads.list`). */
export class LoadThreads extends Command.Service<LoadThreads>()('files-island/LoadThreads', { args: {}, success: FilesMessage, mode: 'switch' }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return () =>
        client.invokeById('threads.list', { limit: 30 }).pipe(
          Effect.flatMap(Schema.decodeUnknownEffect(ThreadsAnswer)),
          Effect.match({
            onSuccess: answer => FilesMessage.LoadedThreads({ threads: answer.threads }),
            onFailure: () => FilesMessage.LoadedThreads({ threads: [] }),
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
const peekRef = Html.ref('FilesPeek', 'div')
const markerRef = Html.ref('FilesPeekMarker', 'button')
const cursorRef = Html.ref('FilesTreeCursor', 'button')
const queryRef = Html.ref('FilesQuery', 'input')
const findRef = Html.ref('FilesFind', 'input')
const commentRef = Html.ref('FilesComment', 'textarea')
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

const explorerRows = (model: FilesModel, folder = ''): ReadonlyArray<TreeRow> => {
  const state = model.dirs[folder]
  if (state === undefined || state.status !== 'loaded') return []
  return state.entries.flatMap(entry => {
    const path = joinPath(folder, entry.name)
    if (entry.kind !== 'directory') return [{ path, parent: folder, folder: false, open: false }]
    const open = model.expanded.includes(path)
    return [{ path, parent: folder, folder: true, open }, ...(open ? explorerRows(model, path) : [])]
  })
}

/** Whether the tree column lists the changed files instead of the workspace (GitHub's pull request file tree). */
const listsChanges = (model: FilesModel) => model.query === '' && model.treeMode === 'changed' && model.changes.status === 'loaded'

const byPath = (files: ReadonlyArray<ChangedFile>) => [...files].sort((one, other) => one.path.localeCompare(other.path))

/** The changed-files tree's rows in drawing order: a folder, then (while open) its folders and files. */
const changedTreeRows = (model: FilesModel, folder: ChangedFolder<ChangedFile>, parent: string): ReadonlyArray<TreeRow> => [
  ...folder.folders.flatMap(child => {
    const open = !model.changesClosed.includes(child.path)
    return [{ path: child.path, parent, folder: true, open }, ...(open ? changedTreeRows(model, child, child.path) : [])]
  }),
  ...folder.files.map(file => ({ path: file.path, parent, folder: false, open: false })),
]

/** The rows the tree keys walk: the workspace's, or the changed files' as a list or a tree. */
const visibleRows = (model: FilesModel): ReadonlyArray<TreeRow> => {
  if (!listsChanges(model)) return explorerRows(model)
  if (model.changesAs === 'tree') return changedTreeRows(model, FilesText.changedTree(model.changes.files), '')
  return byPath(model.changes.files).map(file => ({ path: file.path, parent: '', folder: false, open: false }))
}

/** The row holding the tab stop: the cursor while it is drawn, else the open file's row, else the first. */
const cursorOf = (model: FilesModel, rows: ReadonlyArray<TreeRow> = visibleRows(model)): string =>
  [model.cursor, model.file].find(path => path !== '' && rows.some(row => row.path === path)) ?? rows[0]?.path ?? ''

const listFolder = (model: FilesModel, path: string) => ListFolder.make({ thread: model.thread, path })

/** Opens `file`: the folders above it open in the tree (VS Code reveals the active file), and each one not listed yet lists. */
type Step = Component.Step<FilesModel, FilesMessage, IslandEvents, any, any>

/** Go to file: the tree pane, the caret in its box with its words selected (VS Code's Quick Open). */
const goToFile = ($: Step): Step =>
  $.evolve({ pane: 'tree', showTree: true }).run(
    HtmlCommand.focus(queryRef, () => FilesMessage.FocusedQuery()),
    HtmlCommand.select(queryRef, () => FilesMessage.FocusedQuery()),
  )

const openFile = ($: Step, file: string, line: number): Step => {
  const model = $.model
  if (file === '')
    return $.evolve({ file, line, doc: 'none', text: '', image: '', error: '', editing: false, conflict: false, rangeEnd: 0, commenting: false, comment: '' })
  const reveal = ancestorsOf(file).filter(folder => !model.expanded.includes(folder))
  const unlisted = ancestorsOf(file).filter(folder => model.dirs[folder] === undefined)
  return $.evolve({
    file,
    line,
    peek: 0,
    peekOpen: false,
    rangeEnd: 0,
    commenting: false,
    comment: '',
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
  $.evolve({ ...clearedQuery, line, pane: 'file', view: 'source' }).run(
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
  const saved = $.evolve({ ...clearedQuery, cursor: pick.path, pane: 'file', diff: pick.diff, view: viewOf({ view: '', line: pick.line }) }).run(
    filesUrl.save({ file: pick.path, line: pick.line > 0 ? String(pick.line) : '', diff, view: '' }, 'push'),
  )
  return openFile(saved, pick.path, pick.line)
}

/** The selected lines, first to last: one line, or a shift-click range. */
const selectedRange = (model: FilesModel): readonly [number, number] => {
  const end = model.rangeEnd === 0 ? model.line : model.rangeEnd
  return [Math.min(model.line, end), Math.max(model.line, end)]
}

/** "line 4" or "lines 4–7", as the comment box and its button say it. */
const linesLabel = ([first, last]: readonly [number, number]) => (first === last ? `line ${String(first)}` : `lines ${String(first)}–${String(last)}`)

/** Adds the box's comment on the selected lines as a draft, quoting their code. */
const addComment = ($: Step): Step => {
  const comment = $.model.comment.trim()
  if (comment === '' || $.model.line === 0) return $
  const [first, last] = selectedRange($.model)
  const text = $.model.text
    .split('\n')
    .slice(first - 1, last)
    .join('\n')
  return $.evolve({ commentError: '' }).run(
    WriteComments.make({ thread: $.model.thread, write: { _tag: 'Add', path: $.model.file, startLine: first, endLine: last, text, comment } }),
  )
}

/** Colours `text` when the highlighter knows the file's language: nothing runs for a file it leaves plain. */
const highlight = ($: Step, path: string, text: string): Step => (Highlight.languageOf(path) === undefined ? $ : $.run(HighlightFile.make({ path, text })))

/** Opens a folder (listing it the first time) or closes it; in the changed-files tree, opens or closes that folder. */
const toggleFolder = ($: Step, path: string): Step => {
  if (listsChanges($.model)) {
    const closed = $.model.changesClosed
    return $.evolve({ changesClosed: closed.includes(path) ? closed.filter(folder => folder !== path) : [...closed, path] })
  }
  if ($.model.expanded.includes(path)) return $.evolve({ expanded: $.model.expanded.filter(folder => folder !== path) })
  const opened = $.evolve({ expanded: [...$.model.expanded, path] })
  return $.model.dirs[path]?.status === 'loaded' ? opened : opened.evolve({ dirs: { ...$.model.dirs, [path]: loadingDir } }).run(listFolder($.model, path))
}

const dirty = (model: FilesModel) => model.editing && model.draft !== model.text

/** Whether the open file is drawn as a document now: a renderable text file, in Preview, not being edited. */
const showsDocument = (model: FilesModel) => model.doc === 'text' && !model.editing && model.view === 'preview' && renderedKind(model.file) !== null

/** Source, for what only source shows (a line, find, the change inline): the URL keeps it, so Back returns to Preview. */
const toSource = ($: Step): Step => (showsDocument($.model) ? $.evolve({ view: 'source' }).run(filesUrl.save({ view: 'source' })) : $)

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
  // A size container, so a peek inside the code is as wide as what shows of it (`100cqi`), however long the lines.
  body: css.class({ position: 'relative', flex: '1 1 0px', minHeight: 0, overflow: 'auto', backgroundColor: 'bg', containerType: 'inline-size' }),
  code: css.class(codeBase),
  line: css.class({ display: 'flex', _hover: { backgroundColor: 'bg-hover' } }),
  /**
   * A row under a line that is not code (the comment button, box and drafts): it stays in view while the code scrolls
   * sideways and starts at the code's left edge, past the 52 px gutter.
   */
  lineInsert: css.class({
    position: 'sticky',
    insetInlineStart: 0,
    zIndex: 2,
    boxSizing: 'border-box',
    width: 'min(640px, 100cqw)',
    paddingBlock: 0.5,
    paddingInlineStart: '56px',
    paddingInlineEnd: '8px',
    fontFamily: 'sans',
    fontSize: 'sm',
    lineHeight: 'tight',
    paneCompact: { width: '100cqw', paddingInlineStart: '8px' },
  }),
  commentCard: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 1,
    padding: 1,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'md',
    backgroundColor: 'bg-raised',
    boxShadow: 'popover',
  }),
  commentField: css.class({
    boxSizing: 'border-box',
    width: '100%',
    minHeight: '56px',
    maxHeight: '160px',
    padding: 1,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'sm',
    backgroundColor: 'bg',
    color: 'fg',
    font: 'inherit',
    resize: 'vertical',
    _focus: { borderColor: 'focus', outline: 'none' },
    phone: { fontSize: 'md' },
  }),
  commentActions: css.class({ display: 'flex', justifyContent: 'flex-end', gap: 1 }),
  commentError: css.class({ margin: 0, color: 'danger-ink', fontSize: 'xs' }),
  // GitHub's pending review comment: an accent edge, the lines it is on, the words, and × to drop it.
  draftCard: css.class({
    display: 'grid',
    gridTemplateColumns: 'minmax(0, 1fr) auto',
    alignItems: 'start',
    columnGap: 1,
    paddingBlock: 0.75,
    paddingInlineStart: '10px',
    paddingInlineEnd: '4px',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderInlineStartWidth: '2px',
    borderInlineStartColor: 'accent',
    borderRadius: 'md',
    backgroundColor: 'bg-raised',
  }),
  draftLines: css.class({ gridColumn: '1', color: 'fg-muted', fontSize: 'xs' }),
  draftText: css.class({ gridColumn: '1', margin: 0, color: 'fg', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }),
  draftRemove: css.class({ gridColumn: '2', gridRow: '1 / span 2' }),
  commentsBar: css.class({
    display: 'flex',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 1,
    paddingBlock: 0.75,
    paddingInline: 1.5,
    borderTopWidth: '1px',
    borderTopStyle: 'solid',
    borderTopColor: 'border',
    backgroundColor: 'bg-raised',
    fontSize: 'sm',
  }),
  commentsCount: css.class({ fontWeight: 'medium', marginInlineEnd: 'auto' }),
  // The picker reads as a destination beside the count; a phone keeps the row to one line instead.
  sendToLabel: css.class({ color: 'fg-muted', marginInlineEnd: '-4px', phone: { display: 'none' }, paneCompact: { display: 'none' } }),
  sendTo: css.class({ display: 'inline-flex', minWidth: 0, maxWidth: '220px' }),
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
  /**
   * VS Code's quick diff mark, at the gutter's edge and staying there as the code scrolls sideways: a 3 px bar (5 px on
   * hover) the change's colour; a press opens its peek. Its box is wider than its bar, so a pointer finds it.
   */
  marker: css.class({
    position: 'sticky',
    insetInlineStart: '44px',
    zIndex: 2,
    flex: 'none',
    alignSelf: 'stretch',
    boxSizing: 'border-box',
    width: '8px',
    marginInlineStart: '-8px',
    padding: 0,
    border: 0,
    backgroundColor: 'transparent',
    backgroundImage: 'linear-gradient(currentColor, currentColor)',
    backgroundRepeat: 'no-repeat',
    backgroundPosition: 'right center',
    backgroundSize: '3px 100%',
    cursor: 'pointer',
    _hover: { backgroundSize: '5px 100%' },
    _focusVisible: { outline: '2px solid', outlineColor: 'accent', outlineOffset: '-1px' },
    phone: { width: '16px', marginInlineStart: '-16px', insetInlineStart: '36px' },
  }),
  peek: css.class({
    position: 'sticky',
    insetInlineStart: 0,
    zIndex: 2,
    boxSizing: 'border-box',
    width: '100cqi',
    marginBlock: 0.5,
    borderTopWidth: '2px',
    borderBottomWidth: '1px',
    borderInlineWidth: 0,
    borderStyle: 'solid',
    borderBottomColor: 'border',
    backgroundColor: 'bg-raised',
    _focusVisible: { outline: '2px solid', outlineColor: 'accent', outlineOffset: '-2px' },
  }),
  peekBar: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 1,
    height: '32px',
    paddingInlineStart: '12px',
    paddingInlineEnd: '4px',
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: 'border',
    fontFamily: 'sans',
    fontSize: 'md',
    phone: { height: '48px' },
  }),
  peekTitle: css.class({ flex: 'none', fontWeight: 'medium', color: 'fg' }),
  peekSpacer: css.class({ flex: '1 1 0px' }),
  peekBody: css.class({ maxHeight: '240px', overflow: 'auto', paddingBlock: 0.5 }),
  gutterPeekAdded: css.class({
    flex: 'none',
    boxSizing: 'border-box',
    width: '52px',
    paddingRight: 2,
    color: 'success-ink',
    textAlign: 'end',
    fontVariantNumeric: 'tabular-nums',
  }),
  diffButton: css.class({ fontFamily: 'mono', fontSize: 'xs', gap: 0.75, fontVariantNumeric: 'tabular-nums' }),
  additions: css.class({ color: 'success-ink' }),
  deletions: css.class({ color: 'danger-ink' }),
  // No colour of its own: a second atomic `color` would race the status colour in the one stylesheet (main drew D grey).
  letter: css.class({
    flex: 'none',
    width: '14px',
    marginInlineStart: 'auto',
    fontFamily: 'mono',
    fontSize: 'xs',
    fontWeight: 'semibold',
    textAlign: 'center',
  }),
  struck: css.class({ textDecoration: 'line-through' }),
  folderDot: css.class({
    flex: 'none',
    width: '6px',
    height: '6px',
    marginInlineStart: 'auto',
    marginInlineEnd: '4px',
    borderRadius: 'full',
    // VS Code's folder decoration: the dot takes the modified colour, the commonest change under a folder.
    backgroundColor: 'warning-ink',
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
  changeName: css.class({ flex: '1 1 0px', minWidth: 0 }),
  changes: css.class({ display: 'flex', flexDirection: 'column', flex: '1 1 0px', minHeight: 0 }),
  changesBar: css.class({ display: 'flex', alignItems: 'center', flex: 'none', paddingInline: 1, paddingTop: 1 }),
  resultFolder: css.class({ flex: '1 1 0px', minWidth: 0, fontSize: 'sm', color: 'fg-subtle' }),
  meta: css.class({ flex: 'none', fontSize: 'xs', color: 'fg-subtle', fontVariantNumeric: 'tabular-nums', paneNarrow: { display: 'none' } }),
  /**
   * GitHub's rendered README: a readable measure (880 px), 14 px prose at a relaxed leading, h1 and h2 over a hairline,
   * the shared Markdown renderer's blocks (highlighted code, tables, safe links) inside.
   */
  markdown: css.class({
    boxSizing: 'border-box',
    maxWidth: '880px',
    padding: 3,
    paddingBottom: 4,
    fontSize: 'base',
    lineHeight: 'base',
    _focusVisible: { outline: '2px solid', outlineColor: 'accent', outlineOffset: '-2px' },
    phone: { padding: 2 },
    '& [data-markdown-heading]': { marginTop: 3, marginBottom: 1.5, fontWeight: 'semibold', lineHeight: 'snug' },
    '& [data-markdown-heading]:first-child': { marginTop: 0 },
    '& [data-markdown-heading="1"]': { fontSize: 'xl', paddingBottom: 1, borderBottomWidth: '1px', borderBottomStyle: 'solid', borderBottomColor: 'border' },
    '& [data-markdown-heading="2"]': { fontSize: 'lg', paddingBottom: 0.75, borderBottomWidth: '1px', borderBottomStyle: 'solid', borderBottomColor: 'border' },
    '& [data-markdown-heading="3"]': { fontSize: 'base' },
  }),
  /** A link to a workspace file inside a rendered document: the document's link colour, opened in this panel. */
  docLink: css.class({
    display: 'inline',
    padding: 0,
    border: 0,
    backgroundColor: 'transparent',
    color: 'accent-ink',
    font: 'inherit',
    textDecoration: 'underline',
    textUnderlineOffset: '2px',
    cursor: 'pointer',
    _focusVisible: { outline: '2px solid', outlineColor: 'accent', outlineOffset: '1px', borderRadius: 'xs' },
  }),
}

const FilesDef = Html.component({ name: 'Files', model: FilesModel, message: FilesMessage, events: IslandEvents })
type H = Html.H<FilesMessage>

const icon = (h: H, mask: string) => h.span.attr('aria-hidden', 'true').class(classes(mask, styles.icon))

/** A row's file or folder icon in its type's colour (`file-icons.ts`); `kind` names it for tests. */
const typedIcon = (h: H, input: { readonly className: string; readonly kind: string }) =>
  h.span.attr('aria-hidden', 'true').attr('data-files-icon', input.kind).class(input.className)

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

/** VS Code's indent guide: a hairline under an open folder's chevron. */
const indentGuide = (depth: number) => ({
  backgroundImage: 'linear-gradient(var(--mao-color-border), var(--mao-color-border))',
  backgroundSize: '1px 100%',
  backgroundRepeat: 'no-repeat',
  backgroundPosition: `${indentOf(depth) + 6}px 0`,
})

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
              .children(
                h.span.attr('aria-hidden', 'true').class(classes(open ? iconMasks.chevronDown : iconMasks.chevron, styles.chevron)),
                typedIcon(h, { className: FileIcons.folder({ path, open, ignored: entry.ignored }), kind: 'folder' }),
                h.span.class(truncate).children(entry.name),
                holdsChanges(model, path) ? h.span.attr('data-files-holds-changes', '').attr('aria-label', 'holds changes').class(styles.folderDot) : null,
              ),
            open
              ? h.ul
                  .attr('role', 'group')
                  .class(styles.nested)
                  .style(indentGuide(depth))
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
            .children(
              h.span.class(styles.spacer),
              typedIcon(h, FileIcons.file({ path, ignored: entry.ignored })),
              h.span.class(classes(truncate, nameTone(changeOf(model, path)?.status))).children(entry.name),
              changeLetter(h, model, path),
            ),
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
  return Highlight.splitPieces({ tokens: coloured, ranges: find.ranges }).map(piece => {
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

/** The open file's changes as VS Code's quick diff counts them; none while editing (the draft's lines have moved). */
const blocksOf = (model: FilesModel) => {
  const change = model.editing ? undefined : changeOf(model)
  return change === undefined ? [] : FilesText.changeBlocks(change.hunks)
}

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

const markerLabel = { added: 'added', modified: 'changed', deleted: 'removed' } as const

/** VS Code's quick diff colours: added green, modified blue, removed a red wedge where the lines were. */
const markerTone = {
  added: css.class({ color: 'success' }),
  modified: css.class({ color: 'accent' }),
  deleted: css.class({
    color: 'danger',
    backgroundImage: 'linear-gradient(to bottom left, currentColor 50%, transparent 50%)',
    backgroundPosition: 'right top',
    backgroundSize: '7px 7px',
    _hover: { backgroundSize: '9px 9px' },
  }),
} as const

/** The peek's top edge takes its change's colour, as VS Code's peek does. */
const peekEdge = {
  added: css.class({ borderTopColor: 'success' }),
  modified: css.class({ borderTopColor: 'accent' }),
  deleted: css.class({ borderTopColor: 'danger' }),
} as const

/**
 * A change's gutter mark (VS Code's quick diff decorations): a bar beside its added (green) or changed (blue) lines, a
 * red wedge where lines were removed; pressed, it opens the change's peek under it. The first line of a change is its
 * one tab stop.
 */
const changeMarker = (
  h: H,
  input: { readonly model: FilesModel; readonly blocks: ReadonlyArray<ChangeBlock>; readonly index: number; readonly line: number; readonly removed: number },
) => {
  const block = input.blocks[input.index]
  if (block === undefined) return null
  const first = block.marked[0] === input.line
  const open = input.model.peekOpen && input.model.peek === input.index
  const button = h.button
  return (first && input.index === input.model.peek ? button.ref(markerRef) : button)
    .attr('type', 'button')
    .attr('data-files-change-marker', String(input.index))
    .attr('data-files-change-kind', block.kind)
    .attr('data-files-removed-above', input.removed > 0 ? String(input.removed) : undefined)
    .attr('tabindex', first ? '0' : '-1')
    .attr('aria-expanded', String(open))
    .attr(
      'aria-label',
      `Show change ${input.index + 1} of ${input.blocks.length}: ${block.added.length} ${markerLabel[block.kind]}, ${block.deleted.length} removed`,
    )
    .class(classes(styles.marker, markerTone[block.kind]))
    .on('click', FilesMessage.ClickedChangeMarker({ index: input.index }))
}

/** One line of a peek: its number on its side and its text, tinted as removed or added. */
const peekLine = (
  h: H,
  input: {
    readonly kind: 'add' | 'delete'
    readonly number: number
    readonly text: string
    readonly tokens?: ReadonlyArray<{ readonly text: string; readonly tone: Tone | null }> | undefined
  },
) =>
  h.div
    .key(`${input.kind}-${input.number}`)
    .attr(input.kind === 'add' ? 'data-files-peek-added' : 'data-files-peek-removed', String(input.number))
    .class(input.kind === 'add' ? styles.lineAdded : styles.lineDeleted)
    .children(
      h.span
        .attr('aria-hidden', 'true')
        .class(input.kind === 'add' ? styles.gutterPeekAdded : styles.gutterDeleted)
        .children(`${input.kind === 'add' ? '+' : '−'}${input.number}`),
      h.span.class(styles.text).children(...lineText(h, input.text, input.tokens, { ranges: [], current: -1 })),
    )

/**
 * VS Code's quick diff peek, under the change it shows: which change of how many, ↑ ↓ to the others, Open diff and ×
 * (Esc); inside, the lines the change removed (base numbers) and the ones it added. No revert: this panel reads.
 */
const peekZone = (h: H, input: { readonly model: FilesModel; readonly block: ChangeBlock; readonly count: number }) =>
  h.div
    .key('peek')
    .ref(peekRef)
    .attr('role', 'region')
    .attr('tabindex', '-1')
    .attr('aria-label', `Change ${input.model.peek + 1} of ${input.count}`)
    .attr('data-files-peek', String(input.model.peek))
    .class(classes(styles.peek, peekEdge[input.block.kind]))
    .on('keydown', payload => (payload.key === 'Escape' ? FilesMessage.ClickedPeekClose() : panelKey(payload)), { preventDefault: true })
    .children(
      h.div.class(classes(styles.peekBar, phoneTargets)).children(
        h.span.class(styles.peekTitle).children(`Change ${input.model.peek + 1} of ${input.count}`),
        h.span
          .class(styles.changeCounts)
          .children(
            h.span.class(styles.additions).children(`+${input.block.added.length}`),
            h.span.class(styles.deletions).children(`−${input.block.deleted.length}`),
          ),
        h.span.class(styles.peekSpacer),
        h.button
          .attr('type', 'button')
          .attr('data-files-action', 'peek-previous')
          .attr('aria-label', 'Previous change')
          .attr('data-tip', 'Previous change')
          .class(buttonClasses.iconSm)
          .disabled(input.count < 2)
          .on('click', FilesMessage.ClickedPeekStep({ step: 'previous' }))
          .children(h.span.attr('aria-hidden', 'true').class(classes(iconMasks.chevronDown, styles.flip))),
        h.button
          .attr('type', 'button')
          .attr('data-files-action', 'peek-next')
          .attr('aria-label', 'Next change')
          .attr('data-tip', 'Next change')
          .class(buttonClasses.iconSm)
          .disabled(input.count < 2)
          .on('click', FilesMessage.ClickedPeekStep({ step: 'next' }))
          .children(h.span.attr('aria-hidden', 'true').class(iconMasks.chevronDown)),
        h.button
          .attr('type', 'button')
          .attr('data-files-action', 'peek-diff')
          .class(buttonClasses.ghostSm)
          .on('click', FilesMessage.ClickedPeekDiff())
          .children('Open diff'),
        h.button
          .attr('type', 'button')
          .attr('data-files-action', 'peek-close')
          .attr('aria-label', 'Close (Esc)')
          .attr('data-tip', 'Close (Esc)')
          .class(buttonClasses.iconSm)
          .on('click', FilesMessage.ClickedPeekClose())
          .children(h.span.attr('aria-hidden', 'true').class(iconMasks.close)),
      ),
      h.div
        .class(styles.peekBody)
        .children(
          ...input.block.deleted.map(line => peekLine(h, { kind: 'delete', number: line.oldLine, text: line.text })),
          ...input.block.added.map(line =>
            peekLine(h, { kind: 'add', number: line.newLine, text: line.text, tokens: input.model.highlighted?.[line.newLine - 1] }),
          ),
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

/** GitHub's comment button under a selection, always shown (a phone has no hover): "Comment on lines 4–7". */
const commentAction = (h: H, range: readonly [number, number]) =>
  h.div
    .key(`comment-${String(range[1])}`)
    .class(styles.lineInsert)
    .children(
      h.button
        .attr('type', 'button')
        .attr('data-files-action', 'comment')
        .class(classes(buttonClasses.ghostXs, phoneTargets))
        .on('click', FilesMessage.ClickedComment())
        .children(h.span.attr('aria-hidden', 'true').class(iconMasks.chat), `Comment on ${linesLabel(range)}`),
    )

/** GitHub's inline comment box under the selected lines: ⌘Enter adds it as a draft, Esc leaves. */
const commentBox = (h: H, model: FilesModel, range: readonly [number, number]) =>
  h.div
    .key(`comment-box-${String(range[1])}`)
    .attr('data-files-comment-box', `${String(range[0])}-${String(range[1])}`)
    .class(styles.lineInsert)
    .children(
      h.div.class(styles.commentCard).children(
        h.textarea
          .ref(commentRef)
          .attr('data-files-comment', '')
          .attr('aria-label', `Comment on ${linesLabel(range)} of ${model.file}`)
          .attr('placeholder', `Comment on ${linesLabel(range)}…`)
          .attr('rows', '2')
          .class(styles.commentField)
          .value(model.comment)
          .on('input', ({ value }) => FilesMessage.TypedComment({ value }))
          .on(
            'keydown',
            ({ key, meta, ctrl, composing }) => {
              if (composing) return undefined
              if (key === 'Enter' && (meta || ctrl)) return FilesMessage.PressedCommentKey({ key: 'submit' })
              if (key === 'Escape') return FilesMessage.PressedCommentKey({ key: 'cancel' })
              return undefined
            },
            { preventDefault: true },
          ),
        model.commentError === '' ? null : h.p.attr('role', 'alert').class(styles.commentError).children(model.commentError),
        h.div.class(styles.commentActions).children(
          h.button
            .attr('type', 'button')
            .attr('data-files-action', 'comment-cancel')
            .class(classes(buttonClasses.ghostSm, phoneTargets))
            .on('click', FilesMessage.ClickedCancelComment())
            .children('Cancel'),
          h.button
            .attr('type', 'button')
            .attr('data-files-action', 'comment-add')
            .attr('data-tip', '⌘Enter')
            .class(classes(buttonClasses.primarySm, phoneTargets))
            .disabled(model.comment.trim() === '')
            .on('click', FilesMessage.ClickedAddComment())
            .children('Add comment'),
        ),
      ),
    )

/** A comment waiting to be sent, under its last line (GitHub's pending review comment): its lines, its words and ×. */
const draftCard = (h: H, draft: CodeDraft) => {
  const range = linesLabel([draft.startLine, draft.endLine])
  return h.div
    .key(`draft-${draft.id}`)
    .attr('data-files-draft', draft.id)
    .class(styles.lineInsert)
    .children(
      h.div.class(styles.draftCard).children(
        h.span.class(styles.draftLines).children(range.replace('line', 'Line')),
        h.p.class(styles.draftText).children(draft.comment),
        h.button
          .attr('type', 'button')
          .attr('aria-label', `Remove the comment on ${range}`)
          .attr('data-files-action', 'comment-remove')
          .class(classes(buttonClasses.iconSm, phoneTargets, styles.draftRemove))
          .on('click', FilesMessage.ClickedRemoveDraft({ id: draft.id }))
          .children(h.span.attr('aria-hidden', 'true').class(iconMasks.close)),
      ),
    )
}

/**
 * The comments waiting to be sent, at the file's foot (GitHub's "Finish your review", Graphite's submit bar): how many,
 * where they go (this thread, a new one, or a recent thread by name) and Send, one message with every `path:line`.
 */
const commentsBar = (h: H, model: FilesModel) => {
  const count = model.drafts?.length ?? 0
  if (count === 0)
    return model.sentTo === ''
      ? null
      : h.div
          .attr('data-files-comments-sent', '')
          .attr('role', 'status')
          .class(styles.commentsBar)
          .children(h.span.attr('aria-hidden', 'true').class(iconMasks.check), `Comments sent to ${model.sentTo}`)
  const files = new Set((model.drafts ?? []).map(draft => draft.path)).size
  return h.div
    .attr('data-files-comments', String(count))
    .attr('role', 'region')
    .attr('aria-label', 'Comments to send')
    .class(styles.commentsBar)
    .children(
      h.span.class(styles.commentsCount).children(`${String(count)} ${count === 1 ? 'comment' : 'comments'}${files > 1 ? ` · ${String(files)} files` : ''}`),
      h.span.attr('aria-hidden', 'true').class(styles.sendToLabel).children('to'),
      h.span
        .attr('data-files-send-to', model.sendTo)
        .class(styles.sendTo)
        .children(
          SelectField(h, {
            key: 'send-to',
            props: {
              id: `files-send-to-${model.thread}`,
              label: 'Send the comments to',
              value: model.sendTo,
              options: [
                { value: '', label: 'This thread' },
                { value: 'new', label: 'New thread' },
                ...model.threads.map(choice => ({ value: choice.id, label: choice.title === '' ? 'Untitled thread' : choice.title })),
              ],
            },
            onEmit: ({ value }) => FilesMessage.PickedSendTo({ value }),
          }),
        ),
      h.button
        .attr('type', 'button')
        .attr('data-files-action', 'comments-discard')
        .class(classes(buttonClasses.ghostSm, phoneTargets))
        .disabled(model.sendingComments)
        .on('click', FilesMessage.ClickedDiscardComments())
        .children('Discard'),
      h.button
        .attr('type', 'button')
        .attr('data-files-action', 'comments-send')
        .attr('aria-label', `Send ${String(count)} ${count === 1 ? 'comment' : 'comments'}`)
        .class(classes(buttonClasses.primarySm, phoneTargets))
        .disabled(model.sendingComments)
        .on('click', FilesMessage.ClickedSendComments())
        .children(model.sendingComments ? 'Sending…' : `Send ${String(count)}`),
      model.commentError !== '' && !model.commenting ? h.p.attr('role', 'alert').class(styles.commentError).children(model.commentError) : null,
    )
}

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
  const blocks = inline || change === undefined ? [] : FilesText.changeBlocks(change.hunks)
  // Lines removed at the end of the file mark the last line, as VS Code draws them under it.
  const blockAt = new Map(blocks.flatMap((block, index) => block.marked.map(line => [Math.min(line, drawn.length), index] as const)))
  const peeked = model.peekOpen ? blocks[model.peek] : undefined
  const peekAfter = peeked === undefined ? 0 : Math.min(peeked.after, drawn.length)
  const range = selectedRange(model)
  const commentable = model.drafts !== null && !model.editing && model.line > 0
  // A comment on a removed line (the Review panel's) is numbered in the base: it counts in the bar, never under a line here.
  const draftsHere = (model.drafts ?? []).filter(draft => draft.path === model.file && draft.side === 'new')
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
          const selected = model.line > 0 && number >= range[0] && number <= range[1]
          const added = marks?.added.has(number) === true
          const removedAbove = marks?.deletedBefore.get(number)
          const block = blockAt.get(number)
          const row = h.div
            .key(String(number))
            .attr('data-files-line', String(number))
            .attr('data-files-added', String(added))
            .class(selected ? styles.lineSelected : inline && added ? styles.lineAdded : styles.line)
          return [
            ...(inline && removedAbove !== undefined ? deletedRows(h, number, removedAbove) : []),
            (number === model.line ? row.ref(lineRef) : row).children(
              h.button
                .attr('type', 'button')
                .attr('aria-label', `Line ${number}`)
                .attr('aria-pressed', selected ? 'true' : 'false')
                .class(
                  classes(selected ? styles.gutterSelected : inline && added ? styles.gutterOnAdded : styles.gutter, inline && added && styles.gutterAdded),
                )
                .on('click', ({ shift }) => FilesMessage.ClickedLine({ line: number, shift }))
                .children(String(number)),
              block === undefined ? null : changeMarker(h, { model, blocks, index: block, line: number, removed: removedAbove?.length ?? 0 }),
              h.span
                .class(styles.text)
                .children(...lineText(h, text, model.highlighted?.[index], { ranges: found.get(number) ?? [], current: model.findIndex })),
            ),
            peeked !== undefined && number === peekAfter ? peekZone(h, { model, block: peeked, count: blocks.length }) : null,
            ...draftsHere.filter(draft => draft.endLine === number).map(draft => draftCard(h, draft)),
            commentable && number === range[1] ? (model.commenting ? commentBox(h, model, range) : commentAction(h, range)) : null,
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
      return (showsDocument(model) ? documentView(h, model) : null) ?? viewer(h, model)
  }
}

/** What a rendered Markdown file links to: workspace files open in this panel; images and refs stay what they say. */
const markdownRefs = (h: H, model: FilesModel): MarkdownRefs<FilesMessage> => ({
  token: () => null,
  image: (_, label) => label,
  path: (target, label) => {
    const path = FilesText.resolveLink({ from: model.file, target: target.path })
    return [
      h.button
        .attr('type', 'button')
        .attr('data-files-link', path)
        .attr('data-tip', path)
        .class(styles.docLink)
        .on('click', FilesMessage.ClickedLink({ path, line: target.line ?? 0 }))
        .children(...label),
    ]
  },
})

/** The open file as a document: a Markdown file rendered as GitHub renders a README, a package.json as its project page. */
const documentView = (h: H, model: FilesModel) => {
  if (renderedKind(model.file) === 'package')
    return FilesPackage.view(h, {
      text: model.text,
      folder: folderOf(model.file),
      siblings: (model.dirs[folderOf(model.file)]?.entries ?? []).map(entry => entry.name),
      run: command => FilesMessage.ClickedRun({ command }),
    })
  return h.article
    .attr('data-files-markdown', model.file)
    .attr('aria-label', model.file)
    .attr('tabindex', '0')
    .class(classes(prose, styles.markdown))
    .on('keydown', panelKey, { preventDefault: true })
    .children(...markdownNodes(h, model.text, markdownRefs(h, model)))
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
      listsChanges(model)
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

const letterClass = (status: ChangedFile['status']) => classes(styles.letter, FileIcons.status(status))

/** A changed file's name takes its status colour, as VS Code's explorer and Source Control draw it; a deleted one is struck. */
const nameTone = (status: ChangedFile['status'] | undefined) =>
  status === undefined ? false : classes(FileIcons.status(status), status === 'deleted' && styles.struck)

const statusLabel = { added: 'added', modified: 'modified', deleted: 'deleted', renamed: 'renamed' } as const

/**
 * One changed file's row: name (its folder dimmed after it in the list, implied by the tree), `+N −M`, status letter;
 * a deleted file has nothing to open.
 */
const changedFileRow = (
  h: H,
  model: FilesModel,
  file: ChangedFile,
  options: { readonly indent: number; readonly cursor: string; readonly folder: boolean },
) => {
  const button = h.button
  return h.li
    .key(file.path)
    .attr('role', 'treeitem')
    .attr('aria-selected', String(file.path === model.file))
    .children(
      (file.path === options.cursor ? button.ref(cursorRef) : button)
        .attr('type', 'button')
        .attr('data-files-change', file.path)
        .attr('data-tip', `${file.path} (${statusLabel[file.status]})`)
        .attr('tabindex', file.path === options.cursor ? '0' : '-1')
        .attr('aria-current', file.path === model.file ? 'true' : 'false')
        .class(file.path === model.file ? styles.rowActive : styles.row)
        .style({ paddingInlineStart: `${options.indent}px` })
        .disabled(file.status === 'deleted')
        .on('click', FilesMessage.PickedChange({ path: file.path }))
        .children(
          options.folder ? null : h.span.class(styles.spacer),
          typedIcon(h, FileIcons.file({ path: file.path, ignored: false })),
          h.span.class(classes(options.folder ? styles.resultName : styles.changeName, truncate, nameTone(file.status))).children(nameOf(file.path)),
          options.folder ? h.span.class(classes(styles.resultFolder, truncate)).children(folderOf(file.path)) : null,
          h.span
            .class(styles.changeCounts)
            .children(h.span.class(styles.additions).children(`+${file.additions}`), h.span.class(styles.deletions).children(`−${file.deletions}`)),
          h.span.attr('aria-label', statusLabel[file.status]).class(letterClass(file.status)).children(statusLetter[file.status]),
        ),
    )
}

/** One folder of the changed-files tree and, while open, what it holds under an indent guide (VS Code's Source Control tree). */
const changedFolderRows = (h: H, model: FilesModel, folder: ChangedFolder<ChangedFile>, depth: number, cursor: string): View.Children<FilesMessage> => [
  ...folder.folders.map(child => {
    const open = !model.changesClosed.includes(child.path)
    const button = h.button
    return h.li
      .key(`${child.path}/`)
      .attr('role', 'treeitem')
      .attr('data-files-change-node', child.path)
      .attr('aria-expanded', String(open))
      .children(
        (child.path === cursor ? button.ref(cursorRef) : button)
          .attr('type', 'button')
          .attr('data-files-change-folder', child.path)
          .attr('data-tip', child.path)
          .attr('tabindex', child.path === cursor ? '0' : '-1')
          .class(styles.row)
          .style({ paddingInlineStart: `${indentOf(depth)}px` })
          .on('click', FilesMessage.ClickedChangeFolder({ path: child.path }))
          .children(
            h.span.attr('aria-hidden', 'true').class(classes(open ? iconMasks.chevronDown : iconMasks.chevron, styles.chevron)),
            typedIcon(h, { className: FileIcons.folder({ path: child.path, open, ignored: false }), kind: 'folder' }),
            h.span.class(truncate).children(child.label),
          ),
        open
          ? h.ul
              .attr('role', 'group')
              .class(styles.nested)
              .style(indentGuide(depth))
              .children(...changedFolderRows(h, model, child, depth + 1, cursor))
          : null,
      )
  }),
  ...folder.files.map(file => changedFileRow(h, model, file, { indent: indentOf(depth), cursor, folder: false })),
]

/**
 * The changed files (GitHub's pull request file tree), as one flat list or as their folders with single-child chains
 * compacted (VS Code's Source Control View as List / View as Tree); the choice is this panel's.
 */
const changedList = (h: H, model: FilesModel) => {
  const cursor = cursorOf(model)
  return h.nav
    .attr('aria-label', 'Changed files')
    .attr('data-files-changed', model.changesAs)
    .class(styles.changes)
    .on('keydown', payload => panelKey(payload) ?? (isTreeKey(payload.key) ? FilesMessage.PressedTreeKey({ key: payload.key }) : undefined), {
      preventDefault: true,
    })
    .children(
      h.div.class(classes(styles.changesBar, phoneTargets)).children(
        PanelParts.segmented(h, {
          label: 'Show the changed files as',
          value: model.changesAs,
          options: [
            { value: 'list', label: 'List' },
            { value: 'tree', label: 'Tree' },
          ],
          onPick: value => FilesMessage.ClickedChangesAs({ as: value === 'tree' ? 'tree' : 'list' }),
          marker: 'data-files-changes-as',
        }),
      ),
      h.ul
        .attr('role', 'tree')
        .class(classes(styles.treeBody, phoneTargets))
        .children(
          ...(model.changesAs === 'tree'
            ? changedFolderRows(h, model, FilesText.changedTree(model.changes.files), 0, cursor)
            : byPath(model.changes.files).map(file => changedFileRow(h, model, file, { indent: 8, cursor, folder: true }))),
        ),
    )
}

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
    .onMount(RevealActiveListRow({ id: model.results[model.resultCursor] === undefined ? '' : `files-result-${model.resultCursor}` }))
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
            typedIcon(h, FileIcons.file({ path: result, ignored: false })),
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
    viewToggle(h, model),
    diffButton(h, model),
    ...actions(h, model),
  )

/** GitHub's Preview and Code switch above a README: a renderable file drawn as a document or as its lines. */
const viewToggle = (h: H, model: FilesModel) =>
  model.doc !== 'text' || model.editing || renderedKind(model.file) === null
    ? null
    : PanelParts.segmented(h, {
        label: 'Show the file as',
        value: model.view,
        options: [
          { value: 'preview', label: 'Preview' },
          { value: 'source', label: 'Source' },
        ],
        onPick: value => FilesMessage.ClickedView({ view: value === 'source' ? 'source' : 'preview' }),
        marker: 'data-files-view',
      })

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

const fileColumn = (h: H, model: FilesModel) =>
  h.div
    .attr('data-files-file-column', '')
    .class(model.pane === 'file' ? styles.file.shown : styles.file.wideOnly)
    .children(
      fileBar(h, model),
      model.conflict ? conflictBanner(h) : null,
      model.findOpen && model.doc === 'text' ? findBox(h, model) : null,
      h.div.class(styles.body).children(content(h, model)),
      commentsBar(h, model),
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
      view: 'preview',
      changesAs: 'list',
      changesClosed: [],
      peek: 0,
      peekOpen: false,
      rangeEnd: 0,
      commenting: false,
      comment: '',
      drafts: null,
      sendTo: '',
      threads: [],
      sendingComments: false,
      commentError: '',
      sentTo: '',
    }).run(StartFiles.make()),
  update: {
    Started: ($, { thread, file, line, diff, view, changesAs, goto }) => {
      const started = $.evolve({ thread, diff, view, changesAs, dirs: { '': loadingDir }, changes: { status: 'loading', files: [], note: '' } }).run(
        ListFolder.make({ thread, path: '' }),
        LoadChanges.make({ thread }),
        LoadDrafts.make({ thread }),
      )
      // Go to file (⌘P from anywhere): a reused panel keeps the file it shows, and the caret goes to the box, as the panel's
      // own ⌘P does.
      const shown = file === '' ? started : openFile(started.evolve({ pane: 'file' }), file, line)
      return goto === true ? goToFile(shown) : shown
    },
    Refused: ($, { hint }) => $.evolve({ refusal: hint }),
    ReadUrl: ($, { file, line, diff, view, changesAs }) => {
      if ($.model.thread === '' || dirty($.model)) return $
      const read = $.evolve({ diff: diff === '1', view: viewOf({ view, line: lineOf(line) }), changesAs: changesAs === 'tree' ? 'tree' : 'list' })
      if (file === $.model.file) return read.evolve({ line: lineOf(line) })
      return openFile(read, file, lineOf(line))
    },
    // Preview drops the selected line: a line is a place in the source, and the link would open the source again.
    ClickedView: ($, { view }) =>
      view === 'source'
        ? $.evolve({ view }).run(filesUrl.save({ view: 'source' }))
        : $.evolve({ view, line: 0, findOpen: false, diff: false }).run(filesUrl.save({ view: '', line: '', diff: '' })),
    ClickedLink: ($, { path, line }) => pickPath($, { path, line, diff: false }),
    ClickedChangesAs: ($, { as }) => $.evolve({ changesAs: as }).run(filesUrl.save({ changesAs: as === 'tree' ? 'tree' : '' })),
    ClickedChangeFolder: ($, { path }) => toggleFolder($.evolve({ cursor: path }), path),
    ClickedChangeMarker: ($, { index }) =>
      $.model.peekOpen && $.model.peek === index
        ? $.evolve({ peekOpen: false })
        : $.evolve({ peek: index, peekOpen: true }).run(HtmlCommand.focus(peekRef, () => FilesMessage.FocusedQuery(), { preventScroll: true })),
    ClickedPeekStep: ($, { step }) => {
      const count = blocksOf($.model).length
      if (count === 0) return $
      const index = ($.model.peek + (step === 'next' ? 1 : -1) + count) % count
      return $.evolve({ peek: index, peekOpen: true }).run(
        HtmlCommand.focus(peekRef, () => FilesMessage.FocusedQuery(), { preventScroll: true }),
        HtmlCommand.scrollIntoView(peekRef, () => FilesMessage.Scrolled(), { block: 'nearest' }),
      )
    },
    ClickedPeekClose: $ => $.evolve({ peekOpen: false }).run(HtmlCommand.focus(markerRef, () => FilesMessage.FocusedQuery(), { preventScroll: true })),
    ClickedPeekDiff: $ => {
      const line = blocksOf($.model)[$.model.peek]?.marked[0] ?? $.model.line
      return $.evolve({ peekOpen: false, diff: true, line }).run(
        filesUrl.save({ diff: '1', line: String(line) }),
        HtmlCommand.scrollIntoView(lineRef, () => FilesMessage.Scrolled(), { block: 'center' }),
      )
    },
    ClickedRun: ($, { command }) => $.emit(IslandEvents.RunCommand({ command: 'terminal.run', input: { thread: $.model.thread, text: command } })),
    LoadedChanges: ($, { files, note }) => $.evolve({ changes: { status: 'loaded', files: [...files], note } }),
    ChangesFailed: ($, { message }) => $.evolve({ changes: { status: 'failed', files: [], note: message } }),
    ClickedDiff: $ => {
      const toggled = $.evolve({ diff: !$.model.diff }).run(filesUrl.save({ diff: $.model.diff ? '' : '1' }))
      return $.model.diff ? toggled : toSource(toggled)
    },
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
        ? toSource($.evolve({ findOpen: true, pane: 'file' })).run(
            HtmlCommand.focus(findRef, () => FilesMessage.FocusedQuery()),
            HtmlCommand.select(findRef, () => FilesMessage.FocusedQuery()),
          )
        : goToFile($),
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
      return openFile(
        $.evolve({ cursor: path, pane: 'file', diff: false, view: 'preview' }).run(filesUrl.save({ file: path, line: '', diff: '', view: '' }, 'push')),
        path,
        0,
      )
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
    ClickedLine: ($, { line, shift }) =>
      shift && $.model.line > 0 && line !== $.model.line
        ? $.evolve({ rangeEnd: line })
        : $.evolve({ line, rangeEnd: 0 }).run(filesUrl.save({ line: String(line) })),
    ClickedComment: $ =>
      $.model.line === 0 || $.model.drafts === null
        ? $
        : $.evolve({ commenting: true, commentError: '' }).run(HtmlCommand.focus(commentRef, () => FilesMessage.Scrolled(), { preventScroll: true })),
    TypedComment: ($, { value }) => $.evolve({ comment: value }),
    PressedCommentKey: ($, { key }) => (key === 'cancel' ? $.evolve({ commenting: false, comment: '', commentError: '' }) : addComment($)),
    ClickedAddComment: $ => addComment($),
    ClickedCancelComment: $ => $.evolve({ commenting: false, comment: '', commentError: '' }),
    LoadedDrafts: ($, { drafts }) => {
      const added = $.model.commenting && $.model.drafts !== null && drafts.length > $.model.drafts.length
      const stored = $.evolve({ drafts: [...drafts], commentError: '' })
      // The box's comment is in the list now: the box closes and the selection clears.
      const loaded = added ? stored.evolve({ commenting: false, comment: '', rangeEnd: 0, sentTo: '' }) : stored
      return drafts.length > 0 && $.model.threads.length === 0 ? loaded.run(LoadThreads.make()) : loaded
    },
    DraftsUnavailable: $ => $.evolve({ drafts: null }),
    ClickedRemoveDraft: ($, { id }) => $.run(WriteComments.make({ thread: $.model.thread, write: { _tag: 'Remove', id } })),
    ClickedDiscardComments: $ => $.run(WriteComments.make({ thread: $.model.thread, write: { _tag: 'RemoveAll' } })),
    PickedSendTo: ($, { value }) => $.evolve({ sendTo: value }),
    ClickedSendComments: $ =>
      $.model.sendingComments || ($.model.drafts?.length ?? 0) === 0
        ? $
        : $.evolve({ sendingComments: true, commentError: '' }).run(
            WriteComments.make({ thread: $.model.thread, write: { _tag: 'Send', to: $.model.sendTo } }),
          ),
    SentComments: ($, { threadId }) => {
      const title = $.model.threads.find(choice => choice.id === threadId)?.title
      const where = threadId === $.model.thread ? 'this thread' : (title ?? 'a new thread')
      return $.evolve({ drafts: [], sendingComments: false, sendTo: '', sentTo: where })
    },
    CommentFailed: ($, { message }) => $.evolve({ sendingComments: false, commentError: message }),
    LoadedThreads: ($, { threads }) => $.evolve({ threads: threads.filter(choice => choice.id !== $.model.thread) }),
    ClickedTree: $ => $.evolve({ showTree: !$.model.showTree }),
    ClickedRefresh: $ => {
      const folders = $.model.expanded.filter(folder => $.model.dirs[folder] !== undefined)
      const relisted = $.run(...folders.map(folder => listFolder($.model, folder)), LoadChanges.make({ thread: $.model.thread }))
      return $.model.file === '' || $.model.editing ? relisted : relisted.run(OpenFile.make({ thread: $.model.thread, path: $.model.file }))
    },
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
  Component.provide(
    [
      StartFiles.layer,
      ListFolder.layer,
      OpenFile.layer,
      SaveFile.layer,
      HighlightFile.layer,
      SearchFiles.layer,
      LoadChanges.layer,
      LoadDrafts.layer,
      WriteComments.layer,
      LoadThreads.layer,
    ],
    {
      local: true,
    },
  ),
)

export default { component: Files, events: IslandEvents } satisfies IslandModule
