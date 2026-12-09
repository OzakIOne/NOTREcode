import type { QuestionRow } from '@maocode/agent-loop/questions'
import type { BoardRow } from './contracts.ts'

/**
 * The workstream's half of the Questions list (`docs/research/thread-questions-2026-12-08.md` §8.1, decision 1): every
 * ask (WH30) of the ledger reads as a row of `questions.board`, with the commits, the plan and the work file it points at
 * as its links, so the person's list shows "You asked" beside "Asked you" without a second ask projection. The rows keep
 * the ask's own stages; only the direction and the detail line are normalized.
 */

const askStatus = {
  open: 'open',
  answered: 'answered',
  decided: 'decided',
  built: 'built',
  landed: 'landed',
  'closed-by-owner': 'closed',
  declined: 'declined',
} as const

type AskState = keyof typeof askStatus

/** The ask states of WH30, not the item states a work row can also hold. */
const isAskState = (state: string): state is AskState => state in askStatus

const statusOf = (state: string): QuestionRow['status'] => (isAskState(state) ? askStatus[state] : 'open')

const closed: ReadonlySet<string> = new Set(['closed', 'declined'])

const workKinds: ReadonlySet<string> = new Set(['change', 'commit', 'revset', 'pr'])

/** One ask as a row of the list: its stage, its words, and the work it names as links by explicit id. */
const askRowOf = (row: BoardRow): QuestionRow => {
  const status = statusOf(row.state)
  const plan = row.plan === null ? [] : [{ kind: 'plan' as const, value: `${row.path}#${row.plan.id}`, label: row.plan.title }]
  const commits = row.commits.map(commit => ({ kind: 'commit' as const, value: commit.id, label: commit.onTrunk ? 'on trunk' : 'not on trunk' }))
  const links = [...plan, ...commits]
  return {
    id: `a:${row.id}`,
    source: 'ask',
    direction: 'me-asked',
    directionText: 'You asked',
    participant: null,
    threadId: row.threads[0]?.id ?? null,
    anchor: null,
    text: row.text,
    detail: row.stageText,
    cardDetail: '',
    cardValue: '',
    cardWho: '',
    cardWhoName: '',
    cardMark: '',
    cardNewAt: null,
    othersAnsweredAt: null,
    age: '',
    latestAnswer: false,
    mark: row.mark,
    status,
    options: [],
    multiSelect: false,
    allowCustom: false,
    answer: null,
    proposal: null,
    links,
    askedAt: row.threads[0]?.at ?? null,
    answeredAt: null,
    updatedAt: row.attention?.since ?? row.stalled?.since ?? null,
    expiresAt: null,
    needsPerson: row.attention !== null,
    followUp: true,
    missingWorkLink: !closed.has(status) && !links.some(link => workKinds.has(link.kind)),
    path: row.path,
    line: row.line,
    link: links.find(link => ['change', 'commit', 'revset'].includes(link.kind)) ?? null,
  }
}

/** The ask rows of one board read. */
export const askRowsOf = (rows: ReadonlyArray<BoardRow>): ReadonlyArray<QuestionRow> => rows.filter(row => row.kind === 'ask').map(askRowOf)
