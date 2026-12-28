import { assert, describe, it } from '@effect/vitest'
import { notesLimit, partsOf, summarySectionsOf } from '../src/summary-sections.ts'

/**
 * An answer holds two things: the working summary the agent continues from, then the notes a person reads. The line
 * `--- notes ---` is the whole of what separates them, and an answer without it is the working summary alone — a model
 * that ignored the layout costs the reader the notes, never the agent its memory.
 */
describe('a summarizer’s answer', () => {
  it('splits the working summary from the notes at the separator line, whatever ruled it', () => {
    const answer = ['The goal was a layout. The plan stands.', '--- notes ---', '## Topics', '- The layout. [#4]'].join('\n')

    assert.deepStrictEqual(partsOf(answer), { summary: 'The goal was a layout. The plan stands.', notes: '## Topics\n- The layout. [#4]' })
    assert.deepStrictEqual(partsOf('Prose first.\n=== NOTES ===\n## Topics\n- One.'), { summary: 'Prose first.', notes: '## Topics\n- One.' })
    assert.deepStrictEqual(partsOf('Prose first.\n*** notes ***\n- One.'), { summary: 'Prose first.', notes: '- One.' })
  })

  it('keeps the whole answer as the working summary when the separator or the part before it is missing', () => {
    const prose = 'The goal was a layout, and the plan stands. [#4]'
    const opened = '--- notes ---\n## Topics\n- The layout. [#4]'

    assert.deepStrictEqual(partsOf(prose), { summary: prose, notes: undefined })
    assert.deepStrictEqual(partsOf(opened), { summary: opened, notes: undefined })
    assert.deepStrictEqual(partsOf('Prose first.\n--- notes ---\n'), { summary: 'Prose first.', notes: undefined })
  })
})

/**
 * The answer a summarizer writes is read back into the data the timeline draws (`plans/work/thread-notes-layout.md`):
 * three sections, one point per line, `[#12]` naming the message a point came from. A section no point reached is left
 * out rather than drawn empty, and an answer that names none of the three headings gives no sections at all, so a marker
 * written before the layout reads as it always did.
 */
describe('a summary’s sections', () => {
  it('reads the three sections in the order they were written, each point with the message it came from', () => {
    const answer = [
      '## Topics',
      '- The owner wants a thread’s summary laid out as meeting notes. [#12]',
      '- Two layouts were tried.',
      '## Decisions',
      '- The compaction summary is the one that gets the layout. [#14]',
      '## Follow-ups',
      '1. Look at the phone at 390 px. [#15]',
    ].join('\n')

    assert.deepStrictEqual(summarySectionsOf(answer, 20), [
      {
        title: 'topics',
        points: [
          { text: 'The owner wants a thread’s summary laid out as meeting notes.', seq: 12 },
          { text: 'Two layouts were tried.', seq: null },
        ],
      },
      { title: 'decisions', points: [{ text: 'The compaction summary is the one that gets the layout.', seq: 14 }] },
      { title: 'follow-ups', points: [{ text: 'Look at the phone at 390 px.', seq: 15 }] },
    ])
  })

  it('leaves out a section with no point, and a citation outside the summarized part names no message', () => {
    const answer = ['## Topics', '- Only this one. [#99]', '## Decisions', ''].join('\n')

    assert.deepStrictEqual(summarySectionsOf(answer, 5), [{ title: 'topics', points: [{ text: 'Only this one.', seq: null }] }])
  })

  it('gives no sections for an answer that names none of the three headings', () => {
    assert.deepStrictEqual(summarySectionsOf('The thread built a layout and then checked it. [#3]', 10), [])
    assert.deepStrictEqual(summarySectionsOf('## Notes\n- Something else entirely. [#3]', 10), [])
    assert.deepStrictEqual(summarySectionsOf('', 10), [])
  })

  it('keeps a heading the model repeated in a later chunk in the same section, in writing order', () => {
    const answer = ['## Topics', '- First.', '## Decisions', '- Decided.', '## Topics', '- Second. [#7]'].join('\n')

    assert.deepStrictEqual(summarySectionsOf(answer, 10), [
      {
        title: 'topics',
        points: [
          { text: 'First.', seq: null },
          { text: 'Second.', seq: 7 },
        ],
      },
      { title: 'decisions', points: [{ text: 'Decided.', seq: null }] },
    ])
  })

  it('cuts the points past the brief’s limit, so a long answer cannot fill the phone screen it is read on', () => {
    const answer = ['## Topics', ...Array.from({ length: notesLimit + 1 }, (_, at) => `- Point ${String(at + 1)}.`)].join('\n')
    const points = summarySectionsOf(answer, 30).flatMap(section => section.points)

    assert.strictEqual(points.length, notesLimit)
    assert.strictEqual(points.at(-1)?.text, `Point ${String(notesLimit)}.`)
  })

  it('cuts at the end of the longest section, so a full Follow-ups list survives six topics', () => {
    const pointsOf = (count: number) => Array.from({ length: count }, (_, at) => `- Point ${String(at + 1)}.`)
    const answer = ['## Topics', ...pointsOf(6), '## Decisions', ...pointsOf(5), '## Follow-ups', ...pointsOf(4)].join('\n')
    const sections = summarySectionsOf(answer, 30)

    // 6 + 5 + 4 is three past the twelve: one off Topics, one off Decisions, and the tie takes Topics again.
    assert.deepStrictEqual(
      sections.map(section => [section.title, section.points.length]),
      [
        ['topics', 4],
        ['decisions', 4],
        ['follow-ups', 4],
      ],
    )
  })
})
