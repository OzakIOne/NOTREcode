import { PageCommands } from '@notrecode/runtime-contracts/page-commands'
import type { UiContribution } from '@notrecode/runtime-contracts/ui'
import { Schema } from 'effect'

/**
 * The terminal panel (DSH's terminal drawer, VS Code's integrated terminal): a shell for the thread it opens on, in the
 * layout's bottom dock by default. Several may be open; each instance keeps its own shell.
 */
export const terminalPanel = {
  _tag: 'PanelKind',
  plugin: 'terminal',
  id: 'terminal',
  title: 'Terminal',
  category: 'code',
  description: 'A shell in the thread’s workspace that survives reloads and restarts.',
  icon: 'terminal',
  multiple: true,
  // A shell fills its pane: no centered page, and its edge is the terminal's own (owner 2026-12-08, pageColumn).
  pageColumn: false,
  opensIn: 'bottom',
  paletteLabel: 'Open a terminal',
  keywords: 'shell console pty command line',
  // The shell starts at the pane’s edge.
  header: 'own',
  source: { _tag: 'Island', module: '@notrecode/terminal/ui/terminal' },
} satisfies UiContribution

/** The most `terminal.run` takes: a longer block is copied by hand. */
const longestRun = 65_536

/**
 * Run in terminal: runs the code once, Enter included, in the terminal already open on the thread, as VS Code's "Run
 * Selected Text in Active Terminal" does. With none open, or while each one runs something, a new terminal takes it. The
 * server picks among the open ones (`terminal.run`), since only it knows which shell is at its prompt; the page shows the
 * one it answers.
 */
export const runInTerminalCommand = {
  _tag: 'PageCommand',
  plugin: 'terminal',
  id: 'page.terminal.run',
  title: 'Run in terminal',
  description:
    "Run `text` in the terminal open on a thread, as if typed and followed by Enter; with none open, or while it runs something, in a new terminal in the thread's workspace. `folder` runs it in that folder of the workspace (empty: its root). Owner only; runs only when the user asked.",
  input: PageCommands.input(
    Schema.Struct({
      thread: Schema.NonEmptyString,
      text: Schema.NonEmptyString.check(Schema.isMaxLength(longestRun)),
      folder: Schema.optionalKey(Schema.String),
    }),
  ),
  authority: 'human',
  run: {
    _tag: 'OpenPanel',
    kind: 'terminal',
    params: { thread: '{input.thread}' },
    from: {
      operation: 'terminal.run',
      input: { thread: '{input.thread}', text: '{input.text}', folder: '{input.folder}', open: '{open.key}' },
      params: { key: 'key' },
    },
  },
} satisfies UiContribution

/**
 * The Run in terminal button on a shell block of an answer: the block's code, in the thread the answer is in, at that
 * thread's workspace root (`folder: ''`), so a terminal someone moved elsewhere still runs the block where it belongs.
 */
export const runCodeBlock = {
  _tag: 'CodeBlockAction',
  plugin: 'terminal',
  id: 'run',
  title: 'Run in terminal',
  icon: 'terminal',
  languages: ['sh', 'bash', 'shell', 'zsh', 'fish'],
  command: 'page.terminal.run',
  input: { thread: '{threadId}', text: '{text}', folder: '' },
} satisfies UiContribution
