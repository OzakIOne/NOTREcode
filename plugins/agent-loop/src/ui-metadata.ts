import type { UiContribution } from '@maocode/runtime-contracts/ui'

/**
 * The Questions panel (`docs/research/thread-questions-2026-12-08.md` §8.3): every question of a thread, or the
 * person's across threads, with the asks the workstream contributes, grouped Open / Answered / History. It is its own
 * panel kind, not a lens inside Work, because the list must work with the workstream off; the Work card and Work rows
 * link into it instead of copying it. `multiple: true`: two Questions panels are two views with their own filters in
 * the URL (writing plugins, rule 7). `thread` and `item` are what the thread's Questions card opens it with.
 */
export const questionsPanel = {
  _tag: 'PanelKind',
  plugin: 'agent-loop',
  id: 'questions.questions',
  title: 'Questions',
  description: 'Everything asked and answered in a thread, or your own questions across threads, with the work that resolved them.',
  icon: 'chat',
  multiple: true,
  params: ['thread', 'item'],
  instanceKey: 'thread',
  keywords: 'questions asks answers proposals open answered withdrawn',
  source: { _tag: 'Island', module: '@maocode/agent-loop/ui/questions' },
} satisfies UiContribution

/**
 * The thread context column's Questions card, before Work (rank 340): open questions first, then the newest answer, and
 * a line the person presses to open the panel on that row. Withdrawn and older answers fold into one action whose count
 * the counts carry, so the card stays short.
 */
export const questionsCard = {
  _tag: 'ContextCard',
  plugin: 'agent-loop',
  id: 'questions',
  title: 'Questions',
  icon: 'chat',
  rank: 340,
  query: { operation: 'questions.board', input: { threadId: '{threadId}' } },
  has: { field: 'rows' },
  needs: { field: 'counts.needsYou', reason: ['{counts.needsYou} wait'] },
  summary: ['{counts.answered} answered of {counts.total}'],
  // What changed since this viewer last read the thread, dated: the card's one marker for a person coming back.
  delta: { list: 'rows', at: 'updatedAt', label: ['{count} new'] },
  rows: {
    list: 'card',
    label: ['{text}'],
    detail: ['{cardDetail}'],
    value: ['{age}'],
    // The answered row sits under a thin rule, apart from what still waits.
    divider: { field: 'latestAnswer', label: ['Latest answer'] },
    // An open question says "Needs you" on its own line, in the attention tone: the dot only ever means new.
    needs: 'needsPerson',
    // A row that changed since this viewer last looked carries the panel's one dot.
    newer: 'updatedAt',
    links: {
      list: 'link',
      label: ['{kind} {label}', '{kind} {value}'],
      command: 'page.panel.open',
      input: { kind: 'vcs-history', params: { threadId: '{threadId}', revision: '{value}' } },
    },
    open: { command: 'page.panel.open', input: { kind: 'questions.questions', params: { thread: '{threadId}', item: '{id}' } } },
  },
  actions: [
    {
      id: 'open-questions',
      title: 'Open in Questions',
      icon: 'chat',
      command: 'page.panel.open',
      input: { kind: 'questions.questions', params: { thread: '{threadId}' } },
      // One plain button: the dock's places menu beside it read as an unlabelled caret.
      places: false,
    },
  ],
} satisfies UiContribution
