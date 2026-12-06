import { PageCommands } from '@maocode/runtime-contracts/page-commands'
import type { UiContribution } from '@maocode/runtime-contracts/ui'
import { Schema } from 'effect'

/** Approval mode: one control per thread, read from the panel’s `threadId`, so two threads’ panels stay apart. */
export const approvalModePanel = {
  _tag: 'PanelKind',
  plugin: 'tools-core',
  id: 'approval-mode',
  title: 'Approval mode',
  icon: 'check',
  multiple: true,
  params: ['threadId'],
  description: 'Which tool calls in this thread wait for a person.',
  source: { _tag: 'Island', module: '@maocode/tools-core/ui/approval-mode' },
} satisfies UiContribution

/**
 * The Files panel (dshfiles' editor: a workspace tree, the file with line numbers, Edit and Save): one thread's
 * workspace, from its `threadId`. `path` and `line` are what an opener names (a mention, a diff row, a check failure);
 * a panel already showing that file is focused instead of opened again.
 */
export const filesPanel = {
  _tag: 'PanelKind',
  plugin: 'tools-core',
  id: 'files',
  title: 'Files',
  icon: 'folder',
  multiple: true,
  params: ['threadId', 'path', 'line'],
  instanceKey: 'path',
  description: 'Browse, read and edit the files in the thread’s workspace.',
  paletteLabel: 'Open the file tree',
  keywords: 'file tree explorer editor workspace browse code viewer',
  source: { _tag: 'Island', module: '@maocode/tools-core/ui/files' },
} satisfies UiContribution

/** The composer's `@f:`: the workspace's files and folders, ranked by `fs.mentions` (the .gitignore-aware walk). */
export const filesMentionSource = {
  _tag: 'MentionSource',
  plugin: 'tools-core',
  id: 'tools-core.files',
  kind: 'file',
  alias: 'f',
  title: 'Threads and files',
  icon: 'file',
  rank: 30,
  operation: 'fs.mentions',
  input: { query: '{query}', limit: '{limit}' },
  list: 'paths',
  layout: 'paths',
  needsThread: true,
  chip: {
    label: ['{target|name}'],
    card: ['{target}'],
    actions: [
      { label: 'Show in folder', macLabel: 'Show in Finder', command: 'page.toolscore.reveal', input: { path: '{target}' }, local: true },
      { label: 'Open in Files', command: 'page.toolscore.files.open', input: { path: '{target}' } },
    ],
  },
} satisfies UiContribution

/**
 * Open the focused thread's Files panel at a file and line (a mention chip's Open in Files, an agent pointing at code):
 * a layout move that changes nothing on disk, so an agent may run it as a person does.
 */
export const filesOpenCommand = {
  _tag: 'PageCommand',
  plugin: 'tools-core',
  id: 'page.toolscore.files.open',
  title: 'Open a file in the Files panel',
  description:
    "Open the focused thread's Files panel at `path` (a workspace file) and `line`, or on its tree when neither is given; a panel already showing that file is focused instead.",
  input: PageCommands.input(
    Schema.Struct({ path: Schema.optionalKey(Schema.String), line: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))) }),
  ),
  authority: 'any',
  run: { _tag: 'OpenPanel', kind: 'files', params: { threadId: '{threadId}', path: '{input.path}', line: '{input.line}' } },
} satisfies UiContribution

/** A file reference's Show in Finder, as a typed page command: a person's choice, since a window opens on the server's screen. */
export const revealPageCommand = {
  _tag: 'PageCommand',
  plugin: 'tools-core',
  id: 'page.toolscore.reveal',
  title: 'Show a file in Finder',
  description:
    "Show a workspace file or folder in the file manager of the machine maocode runs on (`fs.reveal`), as a file reference's Show in Finder does. Only on that machine; run only when the user asked.",
  input: PageCommands.input(Schema.Struct({ path: Schema.NonEmptyString })),
  authority: 'human',
  run: { _tag: 'Operation', operation: 'fs.reveal', input: { path: '{input.path}' } },
} satisfies UiContribution

/**
 * The palette's Files tab (`f:`): the focused thread's workspace files a query names; a pick mentions the file in that
 * thread's message box, as the composer's `@f:` does.
 */
export const filesPaletteScope = {
  _tag: 'PaletteScope',
  plugin: 'tools-core',
  id: 'tools-core.files',
  title: 'Files',
  prefix: 'f',
  rank: 30,
  icon: 'file',
  search: { operation: 'fs.mentions', input: { query: '{query}', limit: '{limit}' }, list: 'paths' },
  open: { command: 'page.composer.type', input: { text: ' @file:{target} ', append: true } },
  needsThread: true,
} satisfies UiContribution
