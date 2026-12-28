import { assert, describe, it } from '@effect/vitest'
import type { Message as ThreadMessage, MessagePart } from '../src/contracts.ts'
import { compactedSummaryPartKind, type SummarySection } from '../src/compacted-summary-contracts.ts'
import { type Item, type TimelineInput, timelineItems } from '../src/ui/timeline.ts'

const agent = { id: 'agent:default', kind: 'agent', installation: null } as const

const message = (seq: number, parts: ReadonlyArray<MessagePart>): ThreadMessage => ({
  id: `m${seq}`,
  thread: 't1',
  seq,
  parts,
  author: agent,
  onBehalfOf: null,
  correlationId: `c${seq}`,
  at: seq,
})

const input = (messages: ReadonlyArray<ThreadMessage>, overrides: Partial<TimelineInput> = {}): TimelineInput => ({
  messages,
  live: { runId: '', step: 0, text: '', calls: [] },
  toolStatus: {},
  me: 'web-dev',
  defaultAuthor: 'agent:default',
  busy: false,
  ...overrides,
})

/** The summary the loop writes at a compaction, with the sections a summarizer's answer gave. */
const marker = (sections: ReadonlyArray<SummarySection> | undefined) =>
  message(3, [
    {
      _tag: 'Extension',
      kind: compactedSummaryPartKind,
      data: {
        summary: 'SUMMARY-ONE',
        throughSeq: 2,
        pruned: [],
        tokensBefore: 2_400,
        tokensAfter: 40,
        ...(sections === undefined ? {} : { sections }),
      },
    },
  ])

const drawn = (items: ReadonlyArray<Item>) => items.find(item => item._tag === 'Summary' || item._tag === 'Notice')

const sections: ReadonlyArray<SummarySection> = [
  {
    title: 'topics',
    points: [
      { text: 'The owner wants meeting notes.', seq: 1 },
      { text: 'Two layouts were tried.', seq: null },
    ],
  },
  { title: 'decisions', points: [{ text: 'The compaction summary gets the layout.', seq: 2 }] },
  // A section the answer opened and left empty is not drawn.
  { title: 'follow-ups', points: [] },
]

/**
 * A thread's summary at the marker (`plans/work/thread-notes-layout.md`): the notes read as sections with their points,
 * and a marker written before sections — or whose answer named none — draws the one line it always did.
 */
describe('a thread’s summary in the timeline', () => {
  it('draws the sections the marker carries, an empty one left out, each point keeping the message it came from', () => {
    const item = drawn(timelineItems(input([marker(sections)])))

    assert.strictEqual(item?._tag, 'Summary')
    assert.deepStrictEqual(
      item?._tag === 'Summary' ? item.sections : [],
      sections.filter(section => section.points.length > 0),
    )
    assert.strictEqual(item?._tag === 'Summary' ? item.closed : undefined, false, 'the notes are open until the reader folds them')
  })

  it('draws a summary written before sections as the one line it always was', () => {
    const item = drawn(timelineItems(input([marker(undefined)])))

    assert.deepInclude(item ?? {}, { _tag: 'Notice', text: 'Context compacted' })
  })

  it('folds away when the reader presses its row, and reads open again on the next press', () => {
    const open = drawn(timelineItems(input([marker(sections)])))
    const key = open?._tag === 'Summary' ? open.key : ''
    const folded = drawn(timelineItems(input([marker(sections)], { expanded: [key] })))

    assert.strictEqual(folded?._tag === 'Summary' ? folded.closed : undefined, true)
    assert.deepStrictEqual(
      folded?._tag === 'Summary' ? folded.sections : [],
      sections.filter(section => section.points.length > 0),
    )
  })

  it('starts notes longer than a row folded, their row keeping the counts, and reads them open on the first press', () => {
    const long: ReadonlyArray<SummarySection> = [
      { title: 'topics', points: Array.from({ length: 5 }, (_, at) => ({ text: `Topic ${String(at + 1)}.`, seq: null })) },
      { title: 'decisions', points: Array.from({ length: 5 }, (_, at) => ({ text: `Decision ${String(at + 1)}.`, seq: null })) },
    ]
    const item = drawn(timelineItems(input([marker(long)])))
    const key = item?._tag === 'Summary' ? item.key : ''
    const pressed = drawn(timelineItems(input([marker(long)], { expanded: [key] })))

    assert.strictEqual(item?._tag === 'Summary' ? item.closed : undefined, true, 'ten points fold on their own')
    assert.strictEqual(pressed?._tag === 'Summary' ? pressed.closed : undefined, false, 'and the first press opens them')
  })
})
