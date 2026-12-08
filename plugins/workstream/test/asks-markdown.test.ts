import { assert, describe, it } from '@effect/vitest'
import { WorkstreamMarkdown } from '@maocode/workstream'

/**
 * An ask is a line kind beside the checklist item (plans/work/work-hierarchy.md WH30): a checklist-like line carrying
 * `^id` and `state:` plus `seen:`, `answer:`, `rev:`, `owner:`, `dupe:` and `reason:`. Under it, an indented sub-list
 * carries the question, its 2–4 options, the recommended one and, once decided, the chosen option with its date and who.
 * An unknown state or a malformed block is reported, never guessed; a plain checklist line stays an item; a state whose
 * evidence is missing reads claimed.
 */

const doc = (front: ReadonlyArray<string>, body: ReadonlyArray<string>) => ['---', ...front, '---', '# Asks', '', ...body].join('\n')
const asks = doc(
  ['work: workstream', 'id: ws102030'],
  [
    "- [ ] The comment popover's layout feels wrong ^k7f2m9qa state:closed-by-owner seen:#42033 answer:#42067 rev:5676b538",
    '- [ ] Files: reveal in Finder ^a4b5c6d7 state:answered answer:#42851 owner:agent',
    '- [ ] Diffs: flat or folder tree ^e8f9a0b1 state:declined reason:"folds into the Review redesign"',
    '- [ ] Ship the asks checker ^b5e6h7j8 state:built rev:a4b5c6d7,e8f9a0b1 owner:person',
    '- [ ] An answer and no commit ^c6f7g8h9 state:answered',
    '- [ ] Plain checklist row ^d7h8j9k1',
  ],
)
const withQuestions = doc(
  ['work: workstream', 'id: ws102030'],
  [
    '- [ ] Remember where each panel kind was last placed ^ask00012 state:decided owner:person',
    '  - question: Should a panel open where its kind was last placed?',
    '  - option A: Remember the last place per panel kind, per device, with a reset in the chevron',
    '  - option B: Always open at the view declared default',
    '  - recommended: A',
    '  - decision: A by owner on 2026-12-08',
    '- [ ] Which workstream backend goes first ^ask00013 state:open owner:person',
    '  - question: Which tracker goes first?',
    '  - option A: Linear first',
    '  - option B: GitHub Issues first',
    '  - option C: Both',
    '  - recommended: A',
    '  - a note after the block ends it',
    '- [ ] Plain row ^aaaa0001',
  ],
)

describe('WorkstreamMarkdown asks', () => {
  it('reads asks beside items, each field typed', () => {
    const read = WorkstreamMarkdown.read({ path: 'plans/work/asks.md', text: asks })
    assert.strictEqual(read._tag, 'Work')
    if (read._tag !== 'Work') return
    assert.deepStrictEqual(
      read.file.asks.map(ask => [ask.id, ask.state, ask.seen, ask.answer, ask.revs, ask.owner, ask.dupe, ask.reason, ask.claimed, ask.line]),
      [
        ['k7f2m9qa', 'closed-by-owner', '#42033', '#42067', ['5676b538'], null, null, null, false, 7],
        ['a4b5c6d7', 'answered', null, '#42851', [], 'agent', null, null, false, 8],
        ['e8f9a0b1', 'declined', null, null, [], null, null, 'folds into the Review redesign', false, 9],
        ['b5e6h7j8', 'built', null, null, ['a4b5c6d7', 'e8f9a0b1'], 'person', null, null, false, 10],
        ['c6f7g8h9', 'answered', null, null, [], null, null, null, true, 11],
      ],
    )
    assert.deepStrictEqual(
      read.file.items.map(item => [item.id, item.text]),
      [['d7h8j9k1', 'Plain checklist row']],
      'an ask is not a checklist item, and a plain row still is one',
    )
  })

  it('reads the question, options, recommendation and decision under an ask line', () => {
    const read = WorkstreamMarkdown.read({ path: 'plans/work/asks.md', text: withQuestions })
    assert.strictEqual(read._tag, 'Work')
    if (read._tag !== 'Work') return
    const [remember, open] = read.file.asks
    assert.deepStrictEqual(remember?.questions, [
      {
        question: 'Should a panel open where its kind was last placed?',
        options: [
          { label: 'A', text: 'Remember the last place per panel kind, per device, with a reset in the chevron' },
          { label: 'B', text: 'Always open at the view declared default' },
        ],
        recommended: 'A',
        decision: { option: 'A', date: '2026-12-08', by: 'owner' },
      },
    ])
    assert.deepStrictEqual(remember?.lineEnd, 12, 'the block ends on its last sub-line')
    assert.strictEqual(remember?.claimed, false, 'a decision block is the evidence a decided ask was decided')
    assert.deepStrictEqual(open?.questions, [
      {
        question: 'Which tracker goes first?',
        options: [
          { label: 'A', text: 'Linear first' },
          { label: 'B', text: 'GitHub Issues first' },
          { label: 'C', text: 'Both' },
        ],
        recommended: 'A',
        decision: null,
      },
    ])
    assert.deepStrictEqual(open?.lineEnd, 18, 'a note after the block does not extend it')
    assert.deepStrictEqual(
      read.file.items.map(item => item.text),
      ['Plain row'],
      'the indented sub-list is not a checklist item',
    )
  })

  it('refuses a malformed question block, naming the sub-line', () => {
    const cases = [
      ['  - option A: no question above it', 8],
      ['  - question: Only one option?\n  - option A: yes', 9],
      ['  - question: Too many?\n  - option A: a\n  - option B: b\n  - option C: c\n  - option D: d\n  - option E: e', 13],
      ['  - question: Twice A?\n  - option A: a\n  - option A: b', 10],
      ['  - question: Unknown recommendation?\n  - option A: a\n  - option B: b\n  - recommended: C', 11],
      ['  - question: Unknown decision?\n  - option A: a\n  - option B: b\n  - decision: C by owner on 2026-12-08', 11],
      ['  - question: Bad date?\n  - option A: a\n  - option B: b\n  - decision: A by owner on 2026-02-31', 11],
      ['  - question: Lowercase label?\n  - option a: a\n  - option B: b', 9],
      ['  - question', 8],
    ] as const
    for (const [body, line] of cases) {
      const read = WorkstreamMarkdown.read({
        path: 'plans/work/asks.md',
        text: doc(['work: workstream', 'id: ws102030'], ['- [ ] An ask ^aaaa0001 state:decided', ...body.split('\n')]),
      })
      assert.strictEqual(read._tag, 'Malformed', body)
      if (read._tag !== 'Malformed') continue
      assert.deepStrictEqual(
        read.issues.map(issue => issue.line),
        [line],
        `a malformed block reports its own sub-line: ${body}`,
      )
    }
  })

  it('refuses an unknown state, an ask without an id, and two states on one line', () => {
    const cases = [
      '- [ ] Bad state ^aaaa0001 state:maybe',
      '- [ ] No id state:open',
      '- [ ] Two states ^aaaa0002 state:open state:built',
      '- [ ] Bad reason ^aaaa0003 state:declined reason:no-quotes',
      '- [ ] Bad rev ^aaaa0004 state:built rev:NOTACOMMIT',
    ]
    for (const [index, line] of cases.entries()) {
      const read = WorkstreamMarkdown.read({ path: 'plans/work/asks.md', text: doc(['work: workstream', 'id: ws102030'], [line]) })
      assert.strictEqual(read._tag, 'Malformed', `case ${String(index)}: ${line}`)
      if (read._tag !== 'Malformed') continue
      assert.strictEqual(read.issues[0]?.line, 7, `case ${String(index)} reports the line`)
    }
  })

  it('renders an ask with no question block back to the one line it was read from', () => {
    const read = WorkstreamMarkdown.read({ path: 'plans/work/asks.md', text: asks })
    assert.strictEqual(read._tag, 'Work')
    if (read._tag !== 'Work') return
    for (const ask of read.file.asks) {
      const rendered = WorkstreamMarkdown.renderAsk(ask)
      assert.strictEqual(rendered.includes('\n'), false)
      const again = WorkstreamMarkdown.read({ path: 'plans/work/asks.md', text: doc(['work: workstream', 'id: ws102030'], [rendered]) })
      assert.strictEqual(again._tag, 'Work')
      if (again._tag !== 'Work') continue
      assert.deepStrictEqual({ ...again.file.asks[0], line: 0, lineEnd: 0 }, { ...ask, line: 0, lineEnd: 0 })
    }
  })

  it('renders a question block back to the lines it was read from', () => {
    const read = WorkstreamMarkdown.read({ path: 'plans/work/asks.md', text: withQuestions })
    assert.strictEqual(read._tag, 'Work')
    if (read._tag !== 'Work') return
    for (const ask of read.file.asks) {
      if (ask.questions.length === 0) continue
      const again = WorkstreamMarkdown.read({
        path: 'plans/work/asks.md',
        text: doc(['work: workstream', 'id: ws102030'], [WorkstreamMarkdown.renderAsk(ask)]),
      })
      assert.strictEqual(again._tag, 'Work')
      if (again._tag !== 'Work') continue
      assert.deepStrictEqual({ ...again.file.asks[0], line: 0, lineEnd: 0 }, { ...ask, line: 0, lineEnd: 0 })
    }
  })
})
