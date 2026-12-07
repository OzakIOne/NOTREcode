import { assert, describe, it } from '@effect/vitest'
import { WorkstreamMarkdown } from '@maocode/workstream'

/**
 * An ask is a line kind beside the checklist item (plans/work/work-hierarchy.md WH30): a checklist-like line carrying
 * `^id` and `state:` plus `seen:`, `answer:`, `rev:`, `owner:`, `dupe:` and `reason:`. An unknown state is malformed,
 * never guessed; a plain checklist line stays an item; a state whose evidence is missing reads claimed.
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

  it('renders an ask back to the one line it was read from', () => {
    const read = WorkstreamMarkdown.read({ path: 'plans/work/asks.md', text: asks })
    assert.strictEqual(read._tag, 'Work')
    if (read._tag !== 'Work') return
    for (const ask of read.file.asks) {
      const again = WorkstreamMarkdown.read({
        path: 'plans/work/asks.md',
        text: doc(['work: workstream', 'id: ws102030'], [WorkstreamMarkdown.renderAsk(ask)]),
      })
      assert.strictEqual(again._tag, 'Work')
      if (again._tag !== 'Work') continue
      assert.deepStrictEqual({ ...again.file.asks[0], line: 0 }, { ...ask, line: 0 })
    }
  })
})
