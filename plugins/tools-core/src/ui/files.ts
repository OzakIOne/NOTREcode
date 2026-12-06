import { Command, Component, Subscription, UiSchema, type View } from '@effect/ui'
import { Html, HtmlCommand } from '@effect/ui/html'
import { css } from '@maocode/design/css'
import { IslandEvents, type IslandModule, IslandParams } from '@maocode/web-plugin'
import { buttonClasses } from '@maocode/web-plugin/button-classes'
import { KernelClient } from '@maocode/web-plugin/client'
import { classes, phoneTargets, truncate } from '@maocode/web-plugin/design'
import { describeError } from '@maocode/web-plugin/errors'
import { iconMasks } from '@maocode/web-plugin/icons'
import { PanelParts } from '@maocode/web-plugin/panel'
import { PanelUrl } from '@maocode/web-plugin/url-state'
import { Effect, Schema, Stream } from 'effect'
import { FsEntry, fsList, fsReadImage, fsReadText, fsWrite } from '../contracts.ts'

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
export const filesUrl = PanelUrl.make({ plugin: 'tools-core', fields: { file: Schema.String, line: Schema.String }, defaults: { file: '', line: '' } })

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

export const FilesMessage = UiSchema.TaggedEnum({
  /** The panel's thread, file and line as it opened: params first, then its URL state. */
  Started: { thread: Schema.String, file: Schema.String, line: Schema.Int },
  /** The panel was opened without a thread: its one line is the hint that names it. */
  Refused: { hint: Schema.String },
  /** Back or Forward moved this panel's URL state. */
  ReadUrl: { file: Schema.String, line: Schema.String },
  Listed: { path: Schema.String, entries: Schema.Array(FsEntry), truncated: Schema.Boolean },
  ListFailed: { path: Schema.String, message: Schema.String },
  ClickedFolder: { path: Schema.String },
  ClickedFile: { path: Schema.String },
  ClickedLine: { line: Schema.Int },
  ClickedTree: {},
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
})
type FilesMessage = typeof FilesMessage.Type

const FilesModel = Schema.Struct({
  thread: Schema.String,
  refusal: Schema.String,
  /** Each listed folder by its root-relative path (`''` for the root). */
  dirs: Schema.Record(Schema.String, DirState),
  /** The folders open in the tree. */
  expanded: Schema.Array(Schema.String),
  showTree: Schema.Boolean,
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
          return FilesMessage.Started({ thread, file, line: lineOf(url.file === '' ? (params['line'] ?? '') : url.line) })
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

const lineRef = Html.ref('FilesSelectedLine', 'div')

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

const dirty = (model: FilesModel) => model.editing && model.draft !== model.text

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
  width: '100%',
  minHeight: '24px',
  paddingRight: 1,
  border: 0,
  borderRadius: 'sm',
  backgroundColor: 'transparent',
  color: 'fg',
  font: 'inherit',
  fontSize: 'sm',
  textAlign: 'start',
  cursor: 'pointer',
  _hover: { backgroundColor: 'bg-hover' },
  _focusVisible: { outline: '2px solid', outlineColor: 'accent', outlineOffset: '-2px' },
} as const

const styles = {
  root: css.class({ display: 'flex', flexDirection: 'column', width: '100%', height: '100%', minHeight: 0, backgroundColor: 'bg', color: 'fg' }),
  bar: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 0.5,
    flex: 'none',
    minHeight: '32px',
    paddingInline: 1,
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: 'border',
  }),
  crumb: css.class({ flex: '1 1 0px', minWidth: 0, fontSize: 'sm', fontFamily: 'mono', color: 'fg-muted' }),
  pressed: css.class({ backgroundColor: 'bg-active', color: 'fg' }),
  tree: css.class({
    flex: 'none',
    maxHeight: '40%',
    minHeight: '96px',
    overflow: 'auto',
    paddingBlock: 0.5,
    paddingInline: 0.5,
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: 'border',
  }),
  treeHeading: css.class({
    margin: 0,
    paddingInline: 1,
    paddingBlock: 0.5,
    fontSize: 'xs',
    fontWeight: 'semibold',
    letterSpacing: 'open',
    textTransform: 'uppercase',
    color: 'fg-muted',
  }),
  group: css.class({ listStyle: 'none', margin: 0, padding: 0 }),
  row: css.class(rowBase),
  rowActive: css.class(rowBase, { backgroundColor: 'bg-active', fontWeight: 'medium', _hover: { backgroundColor: 'bg-active' } }),
  rowIgnored: css.class({ color: 'fg-subtle' }),
  icon: css.class({ color: 'fg-muted', width: '14px', height: '14px' }),
  spacer: css.class({ display: 'inline-flex', flex: 'none', width: '16px' }),
  note: css.class({ margin: 0, paddingInline: 1, paddingBlock: 0.5, fontSize: 'sm', color: 'fg-muted' }),
  failed: css.class({ margin: 0, paddingInline: 1, paddingBlock: 0.5, fontSize: 'sm', color: 'danger-ink' }),
  banner: css.class({
    display: 'flex',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 1,
    flex: 'none',
    paddingInline: 2,
    paddingBlock: 1,
    fontSize: 'sm',
    backgroundColor: 'warning-subtle',
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: 'border',
  }),
  bannerText: css.class({ flex: '1 1 200px', minWidth: 0 }),
  bannerActions: css.class({ display: 'flex', alignItems: 'center', gap: 1 }),
  body: css.class({ position: 'relative', flex: '1 1 0px', minHeight: 0, overflow: 'auto' }),
  code: css.class({ margin: 0, paddingBlock: 1, fontFamily: 'mono', fontSize: 'sm', lineHeight: 'normal', minWidth: 'max-content' }),
  line: css.class({ display: 'flex', minHeight: '20px', _hover: { backgroundColor: 'bg-hover' } }),
  lineSelected: css.class({ display: 'flex', minHeight: '20px', backgroundColor: 'accent-subtle' }),
  gutter: css.class({
    flex: 'none',
    width: '56px',
    paddingRight: 2,
    border: 0,
    backgroundColor: 'transparent',
    color: 'fg-subtle',
    font: 'inherit',
    textAlign: 'end',
    fontVariantNumeric: 'tabular-nums',
    cursor: 'pointer',
    userSelect: 'none',
    _hover: { color: 'fg' },
  }),
  text: css.class({ whiteSpace: 'pre', paddingRight: 3 }),
  editor: css.class({
    display: 'block',
    boxSizing: 'border-box',
    width: '100%',
    height: '100%',
    margin: 0,
    paddingBlock: 1,
    paddingInline: 2,
    border: 0,
    resize: 'none',
    backgroundColor: 'bg',
    color: 'fg',
    fontFamily: 'mono',
    fontSize: 'sm',
    lineHeight: 'normal',
    whiteSpace: 'pre',
    tabSize: 2,
    _focusVisible: { outline: 'none' },
    // 16 px on a phone, so focusing the text box does not zoom the page (iOS zooms anything smaller).
    phone: { fontSize: 'base' },
  }),
  preview: css.class({ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 2, padding: 3, minHeight: '100%' }),
  image: css.class({ maxWidth: '100%', maxHeight: '70vh', objectFit: 'contain' }),
  status: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 2,
    flex: 'none',
    minHeight: '24px',
    paddingInline: 2,
    fontSize: 'xs',
    color: 'fg-muted',
    borderTopWidth: '1px',
    borderTopStyle: 'solid',
    borderTopColor: 'border',
  }),
  statusPath: css.class({ flex: '1 1 0px', minWidth: 0, fontFamily: 'mono' }),
}

const FilesDef = Html.component({ name: 'Files', model: FilesModel, message: FilesMessage, events: IslandEvents })
type H = Html.H<FilesMessage>

const icon = (h: H, mask: string) => h.span.attr('aria-hidden', 'true').class(classes(mask, styles.icon))

/** One folder's rows, its open subfolders nested under it, as dshfiles' tree draws them. */
const folderRows = (h: H, model: FilesModel, folder: string, depth: number): View.Children<FilesMessage> => {
  const state = model.dirs[folder]
  const indent = `${4 + depth * 12}px`
  if (state === undefined || state.status === 'loading')
    return [h.li.attr('role', 'none').class(styles.note).style({ paddingInlineStart: indent }).children('Loading…')]
  if (state.status === 'failed') return [h.li.attr('role', 'none').attr('data-files-list-error', folder).class(styles.failed).children(state.error)]
  const rows = state.entries.flatMap(entry => {
    const path = joinPath(folder, entry.name)
    if (entry.kind === 'directory') {
      const open = model.expanded.includes(path)
      return [
        h.li
          .key(path)
          .attr('role', 'treeitem')
          .attr('data-files-node', path)
          .attr('aria-expanded', String(open))
          .children(
            h.button
              .attr('type', 'button')
              .attr('data-files-folder', path)
              .attr('title', path)
              .class(classes(styles.row, entry.ignored && styles.rowIgnored))
              .style({ paddingInlineStart: indent })
              .on('click', FilesMessage.ClickedFolder({ path }))
              .children(
                h.span.attr('aria-hidden', 'true').class(open ? iconMasks.chevronDown : iconMasks.chevron),
                icon(h, iconMasks.folder),
                h.span.class(truncate).children(entry.name),
              ),
            open
              ? h.ul
                  .attr('role', 'group')
                  .class(styles.group)
                  .children(...folderRows(h, model, path, depth + 1))
              : null,
          ),
      ]
    }
    const active = path === model.file
    return [
      h.li
        .key(path)
        .attr('role', 'treeitem')
        .attr('aria-selected', String(active))
        .children(
          h.button
            .attr('type', 'button')
            .attr('data-files-file', path)
            .attr('title', path)
            .attr('aria-current', active ? 'true' : 'false')
            .class(classes(active ? styles.rowActive : styles.row, entry.ignored && styles.rowIgnored))
            .style({ paddingInlineStart: indent })
            .on('click', FilesMessage.ClickedFile({ path }))
            .children(h.span.class(styles.spacer), icon(h, iconMasks.file), h.span.class(truncate).children(entry.name)),
        ),
    ]
  })
  const empty = state.entries.length === 0 ? [h.li.attr('role', 'none').class(styles.note).style({ paddingInlineStart: indent }).children('Empty folder')] : []
  const more = state.truncated ? [h.li.attr('role', 'none').class(styles.note).children('More entries are not shown.')] : []
  return [...rows, ...empty, ...more]
}

const viewer = (h: H, model: FilesModel) => {
  const lines = model.text.split('\n')
  if (lines.at(-1) === '' && lines.length > 1) lines.pop()
  return h.div
    .attr('data-files-viewer', model.file)
    .attr('role', 'region')
    .attr('aria-label', model.file)
    .class(styles.code)
    .children(
      ...lines.slice(0, drawnLines).map((text, index) => {
        const number = index + 1
        const selected = number === model.line
        const row = h.div
          .key(String(number))
          .attr('data-files-line', String(number))
          .class(selected ? styles.lineSelected : styles.line)
        return (selected ? row.ref(lineRef) : row).children(
          h.button
            .attr('type', 'button')
            .attr('aria-label', `Line ${number}`)
            .class(styles.gutter)
            .on('click', FilesMessage.ClickedLine({ line: number }))
            .children(String(number)),
          h.span.class(styles.text).children(text === '' ? ' ' : text),
        )
      }),
      lines.length > drawnLines
        ? h.p.class(styles.note).children(`${lines.length - drawnLines} more lines are not drawn: open the file in your editor.`)
        : null,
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
      return model.editing
        ? h.textarea
            .attr('data-files-editor', model.file)
            .attr('aria-label', `Edit ${model.file}`)
            .attr('spellcheck', 'false')
            .attr('autocapitalize', 'off')
            .class(styles.editor)
            .disabled(model.saving)
            .value(model.draft)
            .on('input', ({ value }) => FilesMessage.TypedDraft({ value }))
            .on('keydown', ({ key, meta, ctrl }) => ((meta || ctrl) && key.toLowerCase() === 's' ? FilesMessage.ClickedSave() : undefined), {
              preventDefault: true,
            })
        : viewer(h, model)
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

export const FilesNoDeps = FilesDef.make({
  init: $ =>
    $.set({
      thread: '',
      refusal: '',
      dirs: {},
      expanded: [''],
      showTree: true,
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
    }).run(StartFiles.make()),
  update: {
    Started: ($, { thread, file, line }) => {
      const started = $.evolve({ thread, dirs: { '': loadingDir } }).run(ListFolder.make({ thread, path: '' }))
      return file === '' ? started : openFile(started, file, line)
    },
    Refused: ($, { hint }) => $.evolve({ refusal: hint }),
    ReadUrl: ($, { file, line }) => {
      if ($.model.thread === '' || dirty($.model)) return $
      if (file === $.model.file) return $.evolve({ line: lineOf(line) })
      return openFile($, file, lineOf(line))
    },
    Listed: ($, { path, entries, truncated }) =>
      $.evolve({ dirs: { ...$.model.dirs, [path]: { status: 'loaded', entries: [...entries], truncated, error: '' } } }),
    ListFailed: ($, { path, message }) => $.evolve({ dirs: { ...$.model.dirs, [path]: { status: 'failed', entries: [], truncated: false, error: message } } }),
    ClickedFolder: ($, { path }) => {
      const open = $.model.expanded.includes(path)
      if (open) return $.evolve({ expanded: $.model.expanded.filter(folder => folder !== path) })
      const opened = $.evolve({ expanded: [...$.model.expanded, path] })
      return $.model.dirs[path]?.status === 'loaded' ? opened : opened.evolve({ dirs: { ...$.model.dirs, [path]: loadingDir } }).run(listFolder($.model, path))
    },
    ClickedFile: ($, { path }) => {
      if (dirty($.model)) return $.evolve({ notice: 'Save or cancel the edit first.' })
      if (path === $.model.file && $.model.doc !== 'failed') return $
      return openFile($.run(filesUrl.save({ file: path, line: '' }, 'push')), path, 0)
    },
    ClickedLine: ($, { line }) => $.evolve({ line }).run(filesUrl.save({ line: String(line) })),
    ClickedTree: $ => $.evolve({ showTree: !$.model.showTree }),
    ClickedRefresh: $ => {
      const folders = $.model.expanded.filter(folder => $.model.dirs[folder] !== undefined)
      const relisted = $.run(...folders.map(folder => listFolder($.model, folder)))
      return $.model.file === '' || $.model.editing ? relisted : relisted.run(OpenFile.make({ thread: $.model.thread, path: $.model.file }))
    },
    Opened: ($, { path, text, bytes }) => {
      if (path !== $.model.file) return $
      const opened = $.evolve({ doc: 'text', text, bytes, error: '' })
      return $.model.line > 0 ? opened.run(HtmlCommand.scrollIntoView(lineRef, () => FilesMessage.Scrolled(), { block: 'center' })) : opened
    },
    OpenedImage: ($, { path, src, bytes }) => (path === $.model.file ? $.evolve({ doc: 'image', image: src, bytes, text: '', error: '' }) : $),
    OpenedBinary: ($, { path }) => (path === $.model.file ? $.evolve({ doc: 'binary', text: '', bytes: 0, error: '' }) : $),
    OpenFailed: ($, { path, message }) => (path === $.model.file ? $.evolve({ doc: 'failed', error: message }) : $),
    ClickedEdit: $ => ($.model.doc === 'text' ? $.evolve({ editing: true, draft: $.model.text, notice: '' }) : $),
    TypedDraft: ($, { value }) => $.evolve({ draft: value }),
    ClickedSave: $ =>
      !dirty($.model) || $.model.saving || $.model.conflict
        ? $
        : $.evolve({ saving: true, notice: '' }).run(SaveFile.make({ thread: $.model.thread, path: $.model.file, text: $.model.draft, overwrite: false })),
    ClickedCancel: $ => $.evolve({ editing: false, draft: '', conflict: false, notice: '' }),
    Saved: ($, { path, text }) =>
      path === $.model.file
        ? $.evolve({ saving: false, editing: false, conflict: false, text, draft: '', bytes: new TextEncoder().encode(text).length, notice: 'Saved' })
        : $,
    SaveConflict: $ => $.evolve({ saving: false, conflict: true }),
    SaveFailed: ($, { message }) => $.evolve({ saving: false, notice: message }),
    ClickedReload: $ =>
      $.evolve({ editing: false, draft: '', conflict: false, doc: 'loading' }).run(OpenFile.make({ thread: $.model.thread, path: $.model.file })),
    ClickedOverwrite: $ =>
      $.evolve({ saving: true, conflict: false }).run(SaveFile.make({ thread: $.model.thread, path: $.model.file, text: $.model.draft, overwrite: true })),
    Scrolled: $ => $,
  },
  subscriptions: () => [Subscription.make('filesUrl', filesUrl.changes.pipe(Stream.map(values => FilesMessage.ReadUrl(values))))],
  view: (h, model) => {
    if (model.refusal !== '')
      return h.section
        .attr('data-files-panel', '')
        .class(styles.root)
        .children(PanelParts.empty(h, { icon: iconMasks.folder, title: 'No thread', text: model.refusal }))
    return h.section
      .attr('data-files-panel', model.thread)
      .attr('aria-label', 'Files')
      .class(styles.root)
      .children(
        h.div.class(classes(styles.bar, phoneTargets)).children(
          h.button
            .attr('type', 'button')
            .attr('data-files-action', 'tree')
            .attr('aria-label', 'File tree')
            .attr('aria-pressed', String(model.showTree))
            .class(classes(buttonClasses.iconSm, model.showTree && styles.pressed))
            .on('click', FilesMessage.ClickedTree())
            .children(h.span.attr('aria-hidden', 'true').class(iconMasks.sidebar)),
          h.span.attr('data-files-crumb', '').attr('title', model.file).class(classes(styles.crumb, truncate)).children(model.file),
          ...actions(h, model),
          h.button
            .attr('type', 'button')
            .attr('data-files-action', 'refresh')
            .attr('aria-label', 'Refresh files')
            .attr('data-tip', 'Refresh files')
            .class(buttonClasses.iconSm)
            .on('click', FilesMessage.ClickedRefresh())
            .children(h.span.attr('aria-hidden', 'true').class(iconMasks.refresh)),
        ),
        model.showTree
          ? h.nav
              .attr('data-files-tree', '')
              .attr('aria-label', 'Workspace files')
              .class(classes(styles.tree, phoneTargets))
              .children(
                h.p.class(styles.treeHeading).children('Files'),
                h.ul
                  .attr('role', 'tree')
                  .class(styles.group)
                  .children(...folderRows(h, model, '', 0)),
              )
          : null,
        model.conflict
          ? h.div
              .attr('role', 'alert')
              .attr('data-files-conflict', '')
              .class(classes(styles.banner, phoneTargets))
              .children(
                h.span.class(styles.bannerText).children('This file changed on disk after you opened it, often by an agent turn.'),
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
          : null,
        h.div.class(styles.body).children(content(h, model)),
        h.div
          .attr('data-files-status', '')
          .class(styles.status)
          .children(
            h.span.class(classes(styles.statusPath, truncate)).children(model.line > 0 ? `${model.file}:${model.line}` : model.file),
            h.span.attr('role', 'status').attr('data-files-state', '').children(statusOf(model)),
          ),
      )
  },
})

export const Files = FilesNoDeps.pipe(Component.provide([StartFiles.layer, ListFolder.layer, OpenFile.layer, SaveFile.layer], { local: true }))

export default { component: Files, events: IslandEvents } satisfies IslandModule
