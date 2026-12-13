import { PageCommands } from '@notrecode/runtime-contracts/page-commands'
import type { UiContribution } from '@notrecode/runtime-contracts/ui'
import { Schema } from 'effect'

/**
 * Threads: every thread, grouped by state or project, searchable, with its row actions. One list, so no param; the
 * left sidebar holds it by default (the shell's default layout names this kind).
 */
export const threadListPanel = {
  _tag: 'PanelKind',
  plugin: 'threads',
  id: 'threads',
  title: 'Threads',
  icon: 'threads',
  multiple: false,
  description: 'Every thread, grouped by state or project, with search, filters and row actions.',
  // A list that fills a sidebar or a pane, as DSH's thread list does: no centered page.
  pageColumn: false,
  keywords: 'conversations sessions history sidebar',
  source: { _tag: 'Island', module: '@notrecode/threads/ui/thread-list' },
} satisfies UiContribution

/**
 * A thread row (`data-thread`, the list's rows and a thread's message box): Mod+. lists the exposed operations that take
 * a thread, Archive on Enter and Fork on Mod+Enter (Raycast's action panel). Two field names, because `threads.archive`
 * names it `thread` and `threads.fork` `threadId`.
 */
export const threadRowKind = {
  _tag: 'RowKind',
  plugin: 'threads',
  id: 'threads.thread',
  kind: 'thread',
  title: 'Thread',
  attribute: 'data-thread',
  labelPart: 'row-title',
  fields: ['threadId', 'thread'],
  rowActions: ['threads.archive', 'threads.fork', 'threads.rename', 'threads.unarchive', 'threads.export', 'threads.setProject', 'threads.diff'],
} satisfies UiContribution

/**
 * The thread header's breadcrumb (owner 2026-12-12, dshfiles' subagent lineage): `Parent / Current ⌄` on a sub-thread,
 * `3 sub-threads ⌄` on a root that has some, each with its model. First in the bar's start group (plan progress 100,
 * ports 200), and on the bar, never in the ⋯: it is where the thread sits.
 */
export const threadBreadcrumb = {
  _tag: 'SlotItem',
  plugin: 'threads',
  slot: 'thread.header.lead',
  id: 'threads.breadcrumb',
  rank: 50,
  title: 'Thread lineage',
  // A phone folds the start chips into the ⋯: the way up and the family list stay on its one line.
  pinned: true,
  requires: ['threads.tree', 'threads.model', 'threads.facts'],
  source: { _tag: 'Island', module: '@notrecode/threads/ui/breadcrumb' },
} satisfies UiContribution

/**
 * Archive holds: what keeps one thread from archiving (`threads.archiveHolds`), one row per plugin that holds it. One panel
 * per thread, so two threads' holds sit side by side (writing plugins, rule 7).
 */
export const threadHoldsPanel = {
  _tag: 'PanelKind',
  plugin: 'threads',
  id: 'threads.holds',
  title: 'Archive holds',
  icon: 'archive',
  multiple: true,
  params: ['threadId'],
  instanceKey: 'threadId',
  needs: ['threadId'],
  description: 'What keeps a thread from archiving, by plugin, and how to release each hold.',
  keywords: 'holds archive unfinished goal blocks kept release why',
  source: { _tag: 'Island', module: '@notrecode/threads/ui/holds' },
} satisfies UiContribution

/** ⌘K › Archive holds on the focused thread: opens its holds panel; the thread is not changed. */
export const threadHoldsCommand = {
  _tag: 'PageCommand',
  plugin: 'threads',
  id: 'page.threads.holds',
  title: "Show the focused thread's archive holds",
  description:
    'Shows what keeps the focused thread from archiving: one row per plugin that holds it, what it holds for and how to release it (`threads.archiveHolds` is the same list). The thread is not changed.',
  input: PageCommands.input(Schema.Struct({})),
  authority: 'any',
  readOnly: true,
  needsThread: true,
  run: { _tag: 'OpenPanel', kind: 'threads.holds', params: { threadId: '{threadId}' } },
  palette: [{ label: 'Archive holds', keywords: 'holds archive unfinished goal blocks kept release why', input: {} }],
} satisfies UiContribution

/** A phone's new-thread page opens on the threads to resume, above its composer (plans/09-decisions.md, Phone landing). */
export const phoneLandingThreads = {
  _tag: 'SlotItem',
  plugin: 'threads',
  slot: 'shell.phone-landing',
  id: 'threads:landing',
  title: 'Threads',
  rank: 100,
  source: { _tag: 'Island', module: '@notrecode/threads/ui/thread-list-landing' },
} satisfies UiContribution

/**
 * The palette's Threads tab (DSH's ⌘K): its recent threads before anything is typed, each with its state and age read from
 * `threads.facts`, then the threads a query finds by title or text; a pick opens the thread.
 */
export const threadsPaletteScope = {
  _tag: 'PaletteScope',
  plugin: 'threads',
  id: 'threads.threads',
  title: 'Threads',
  prefix: 't',
  rank: 10,
  icon: 'chat',
  search: {
    operation: 'threads.search',
    input: { query: '{query}', limit: '{limit}' },
    list: 'hits',
    target: 'thread.id',
    label: ['{thread.title}'],
    detail: ['{thread.project|tail}', '{facts.state|words}', '{thread.updatedAt|ago}'],
  },
  recent: {
    title: 'Recent threads',
    operation: 'threads.list',
    input: { limit: '{limit}' },
    list: 'threads',
    target: 'id',
    label: ['{title}'],
    detail: ['{project|tail}', '{facts.state|words}', '{updatedAt|ago}'],
  },
  facts: { operation: 'threads.facts', input: { threads: '{targets}' }, list: 'facts', match: 'thread' },
  state: ['{facts.state}'],
  open: { command: 'page.thread.open', input: { threadId: '{target}' } },
} satisfies UiContribution

/** The palette's Messages tab: the message a query matched, under its thread's title; a pick opens that thread. */
export const messagesPaletteScope = {
  _tag: 'PaletteScope',
  plugin: 'threads',
  id: 'threads.messages',
  title: 'Messages',
  prefix: 'm',
  rank: 20,
  icon: 'chat',
  search: {
    operation: 'threads.search',
    input: { query: '{query}', limit: '{limit}' },
    list: 'hits',
    target: 'thread.id',
    label: ['{snippet}', '{thread.title}'],
    detail: ['{thread.title}', '{thread.updatedAt|ago}'],
  },
  open: { command: 'page.thread.open', input: { threadId: '{target}' } },
} satisfies UiContribution
