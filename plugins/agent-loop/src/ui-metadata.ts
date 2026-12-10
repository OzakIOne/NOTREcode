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
  // "Questions · 3 waiting · 1 new": one line that never wraps; the anchor of "new" rides in the tip and a quiet line.
  needs: { field: 'counts.needsYou', reason: ['{counts.needsYou} waiting'] },
  answeredInPlace: ['{counts.needsYou} waiting'],
  summary: ['{settled}', '{counts.answered} answered of {counts.total}'],
  // Every question answered: the strip and the folded card wear the answered check (golden rule 16, not a "✓" in the words).
  settled: { field: 'settled', equals: 'answered', as: 'answered' },
  // What changed since this viewer last read the thread, dated: the card's one marker for a person coming back.
  // Coming back, what others answered while you were away counts too ("2 new · 1 answered"); your own answers never do.
  delta: {
    list: 'card',
    at: 'cardNewAt',
    label: ['{count} new'],
    tip: ['since {sinceDay}, your last visit'],
    short: ['since {sinceDayShort}'],
    also: { list: 'rows', at: 'othersAnsweredAt', label: ['{count} answered'] },
  },
  rows: {
    list: 'card',
    label: ['{text}'],
    detail: ['{cardDetail}'],
    value: ['{cardValue}'],
    // The answer under "Latest answer" carries the answered glyph instead of a dot.
    state: 'cardMark',
    // The answered row sits under a thin rule, apart from what still waits.
    divider: { field: 'latestAnswer', label: ['Latest answer'] },
    // The panel's row grammar: whose it is as a tile, the words, then the age.
    avatar: { id: 'cardWho', name: ['{cardWhoName}'] },
    // A row that changed since this viewer last looked carries the panel's one dot.
    newer: 'cardNewAt',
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
      title: 'See all questions',
      icon: 'panel',
      command: 'page.panel.open',
      input: { kind: 'questions.questions', params: { thread: '{threadId}' } },
      // One quiet text button: the dock's places menu beside it read as an unlabelled caret, and a box beside the rows
      // read as a second card.
      places: false,
      quiet: true,
    },
  ],
} satisfies UiContribution
