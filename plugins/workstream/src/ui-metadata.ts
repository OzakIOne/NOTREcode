import { PageCommands } from '@maocode/runtime-contracts/page-commands'
import type { UiContribution } from '@maocode/runtime-contracts/ui'
import { Schema } from 'effect'

/**
 * The Work panel (owner 2026-12-07, docs/research/work-panel-2026-12-07.md): every work item and ask of every project by
 * stage, as a list, a board or the landed changelog. An island, so the page loads its code from `./ui/work` only when it
 * opens. `multiple: true`: two Work panels are two views with their own filters in the URL (writing plugins, rule 7).
 * `thread` and `item` are what the thread's Work card opens it with: that thread's rows, and the row it pressed.
 */
export const workPanel = {
  _tag: 'PanelKind',
  plugin: 'workstream',
  id: 'workstream.work',
  title: 'Work',
  description: 'Every work item and ask across projects, by stage, with the landed changelog.',
  icon: 'listChecks',
  multiple: true,
  params: ['thread', 'item'],
  instanceKey: 'thread',
  keywords: 'workstream asks changelog landed queued board',
  source: { _tag: 'Island', module: '@maocode/workstream/ui/work' },
} satisfies UiContribution

/**
 * Open Work (daily-driver report 2026-12-08, H2): the palette's "Open Work" row is the plugin's own, declared next to the
 * panel it opens, rather than the shell's generic opener wording one for it. The panel is this page's view inside the
 * layout (it writes nothing), so an agent may run it as a person does; ⌘K › Open Work is one step from anywhere.
 */
export const workOpenCommand = {
  _tag: 'PageCommand',
  plugin: 'workstream',
  id: 'page.workstream.open',
  title: 'Open Work',
  description:
    'Open the Work panel: every work item and ask across projects by stage (queued, in progress, built, landed, closed), what waits for your close or decision, and the landed Changelog lines. Read-only.',
  input: PageCommands.input(Schema.Struct({})),
  authority: 'any',
  readOnly: true,
  run: { _tag: 'OpenPanel', kind: 'workstream.work', params: {} },
  palette: [{ label: 'Open Work', keywords: 'workstream asks items plans stage board changelog landed queue needs you', input: {} }],
} satisfies UiContribution

/**
 * The context column's Work card (t3code's and Claude's right-side cards): the items and asks this thread works on, each
 * with its stage, from the same `workstream.board` read as the panel, limited to the thread. Pinned first while an ask
 * waits for the person's close or decision; a row opens the Work panel on it, where Close and Decline are.
 */
export const workCard = {
  _tag: 'ContextCard',
  plugin: 'workstream',
  id: 'work',
  title: 'Work',
  icon: 'plan',
  // After where the thread runs and its changes, before the agent's own scratch plan (agent-plan's card is 400).
  rank: 350,
  query: { operation: 'workstream.board', input: { threadId: '{threadId}' } },
  has: { field: 'rows' },
  needs: { field: 'counts.needsYou', reason: ['{counts.needsYou} waiting for your close or decision'] },
  summary: ['{counts.landed} of {count} landed'],
  rows: {
    list: 'rows',
    label: ['{text}'],
    detail: ['{stageText}'],
    state: 'mark',
    open: { command: 'page.panel.open', input: { kind: 'workstream.work', params: { thread: '{threadId}', item: '{key}' } } },
  },
  actions: [
    {
      id: 'open-work',
      title: 'Open in Work',
      icon: 'listChecks',
      command: 'page.panel.open',
      input: { kind: 'workstream.work', params: { thread: '{threadId}' } },
    },
  ],
} satisfies UiContribution
