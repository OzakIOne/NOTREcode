import type { UiContribution } from '@maocode/runtime-contracts/ui'

/**
 * The Subagents panel as data, in the shape `ui.contributions` lists (the `PanelKind` variant of `UiContribution`): the
 * palette, the layout and the TUI reach it without loading a view. Typed by the layout's own contract (`satisfies`, a
 * type-only import), so a field the contract gains or renames is a type error here instead of a panel that silently draws
 * nothing; `plugins/delegation/test/ui.effect.test.ts` pins the exact value.
 *
 * `multiple: true`: two Subagents panels are two independent views, one per coordinator thread (`threadId`), which is
 * what a second panel of one kind means (writing plugins, rule 7).
 */

/** The one thread's children: its own `./ui/children` export, loaded when a panel first draws it. */
export const subagentsPanel = {
  _tag: 'PanelKind',
  plugin: 'delegation',
  id: 'subagents',
  title: 'Subagents',
  icon: 'users',
  multiple: true,
  // One coordinator thread's children: the palette opens it on the focused thread, the launcher leaves it to threads.
  params: ['threadId'],
  source: { _tag: 'Island', module: '@maocode/delegation/ui/children' },
} satisfies UiContribution

/**
 * The stack above the composer's one line for the working subagents ("3 subagents · 1 running ↗", owner round 6, folded
 * in the subagents round 3): a jump to the list of the turn that delegated them. In `thread.composer.dock` under the
 * thread's processes (110) and above the goal (200).
 */
export const subagentRowsItem = {
  _tag: 'SlotItem',
  plugin: 'delegation',
  slot: 'thread.composer.dock',
  id: 'delegation.rows',
  rank: 120,
  title: 'Subagents',
  source: { _tag: 'Island', module: '@maocode/delegation/ui/subagent-rows' },
} satisfies UiContribution

/**
 * The same word on the Working row's line while the delegating turn runs (subagents round 4): "Working 7s · 3 subagents,
 * 1 running ↗", one running line; the dock's own line speaks only once that turn is over.
 */
export const subagentWorkingItem = {
  ...subagentRowsItem,
  slot: 'thread.composer.working',
  id: 'delegation.working',
  rank: 100,
} satisfies UiContribution

/**
 * DSH's per-turn subagent rows (owner item 2): under a finished turn, every subagent it started — a maocode delegation
 * or the external CLI's own `Agent` call — with its state, its task and its outcome or elapsed time; a press opens it.
 */
export const turnSubagentsItem = {
  _tag: 'SlotItem',
  plugin: 'delegation',
  slot: 'timeline.turn.footer',
  id: 'delegation.turn',
  title: 'Subagents of this turn',
  source: { _tag: 'Island', module: '@maocode/delegation/ui/turn-subagents' },
} satisfies UiContribution

/** The same list under a running turn's Working line: a Claude Code turn waits on its `Agent` calls while they run. */
export const turnSubagentsLiveItem = {
  ...turnSubagentsItem,
  slot: 'timeline.turn.live',
  id: 'delegation.turn.live',
} satisfies UiContribution

/**
 * The moment the subagents reported back (DSH's "Subagent run completed 22:04", owner round 11, r11-img4): the message
 * `delegation.report` posts to the coordinator, drawn from its `delegation.results` part in place of its text as one
 * line; each child's state and outcome are the delegating turn's subagent list.
 */
export const resultsNoticeItem = {
  _tag: 'SlotItem',
  plugin: 'delegation',
  slot: 'timeline.part:delegation.results',
  id: 'delegation.results',
  title: 'Subagent results',
  source: { _tag: 'Island', module: '@maocode/delegation/ui/results-notice' },
} satisfies UiContribution

/**
 * The context column's Subagents card (owner round 39, t3code's "Lineage · 4 running"), one line since the subagents
 * round 3: how many still work and a quiet way to the panel that lists every child. Each child's own row is the list of
 * the turn that delegated it, so the column does not repeat it.
 */
export const subagentsCard = {
  _tag: 'ContextCard',
  plugin: 'delegation',
  id: 'subagents',
  title: 'Subagents',
  icon: 'users',
  rank: 300,
  query: { operation: 'delegation.activity', input: { threadId: '{threadId}' } },
  summary: ['{count} running'],
  // The composer stack already says it on a phone ("3 subagents, 1 running ↗" on the Working line or the dock's own):
  // the one-line strip above it does not repeat it. The desktop column keeps the card as navigation.
  strip: false,
  delta: { at: 'startedAt', label: ['{count} started since you looked'] },
  actions: [
    {
      id: 'all',
      title: 'All subagents',
      icon: 'users',
      command: 'page.panel.open',
      input: { kind: 'subagents', params: { threadId: '{threadId}' } },
      places: false,
      quiet: true,
    },
  ],
} satisfies UiContribution
