import { assert, describe, it } from '@effect/vitest'
import { WorkstreamHeadline } from '../src/headline.ts'

/**
 * A ledger line reads `**STATE** what — source; where` (plans/work/open-work-2026-12-07.md): the board shows the what as
 * the title and reads the author's state to stage the row; the raw Markdown and the author's own status word never reach
 * a row (owner, council round 4: every row said `Not started`).
 */
describe('WorkstreamHeadline.of', () => {
  it('splits the bold status word from the title, the way the owner writes the ledger', () => {
    assert.deepStrictEqual(WorkstreamHeadline.of('**NOT STARTED** Images reach Claude Code and Codex turns (B2) — queue C; no workspace'), {
      title: 'Images reach Claude Code and Codex turns (B2)',
      label: 'Not started',
      note: 'Images reach Claude Code and Codex turns (B2) — queue C; no workspace',
    })
  })

  it('drops inline code and emphasis marks from the words', () => {
    assert.deepStrictEqual(WorkstreamHeadline.of('**IN FLIGHT** `mao chat --permission-mode` — `typwxyuu` in **agent-web-ux**'), {
      title: 'mao chat --permission-mode',
      label: 'In flight',
      note: 'mao chat --permission-mode — typwxyuu in agent-web-ux',
    })
  })

  it('keeps a plain line whole', () => {
    assert.deepStrictEqual(WorkstreamHeadline.of('Reveal in Finder and open in editor from Files'), {
      title: 'Reveal in Finder and open in editor from Files',
      label: null,
      note: 'Reveal in Finder and open in editor from Files',
    })
  })

  it('keeps a line that starts with its dash as its title', () => {
    assert.deepStrictEqual(WorkstreamHeadline.of('**PARTIAL** — only a note'), { title: 'only a note', label: 'Partial', note: 'only a note' })
  })

  it('reads the whole line, marks dropped, as the sheet’s note', () => {
    const note = WorkstreamHeadline.of('**IN FLIGHT** No step cap unless configured (t5) — `xplkmwrn` in thread-cf6b125b, unreviewed').note
    assert.strictEqual(note, 'No step cap unless configured (t5) — xplkmwrn in thread-cf6b125b, unreviewed')
  })

  it('reads a link as its words', () => {
    assert.strictEqual(WorkstreamHeadline.of('See [the plan](plans/x.md) first').title, 'See the plan first')
  })

  it('never leaves the status word in the title, whatever the ledger capitalises', () => {
    for (const [line, title] of [
      [
        '**NOT STARTED** The thread list is stale until a reload ⚠ not reproduced here — queue C',
        'The thread list is stale until a reload ⚠ not reproduced here',
      ],
      ['**IN FLIGHT** No step cap unless configured (t5) — `xplkmwrn` in thread-cf6b125b, unreviewed', 'No step cap unless configured (t5)'],
      ['**LANDED** Settings content width — queue C', 'Settings content width'],
    ] as const) {
      const headline = WorkstreamHeadline.of(line)
      assert.strictEqual(headline.title, title)
      assert.notInclude(headline.title, 'NOT STARTED')
      assert.notInclude(headline.title, 'IN FLIGHT')
      assert.notInclude(headline.title, 'LANDED')
    }
  })
})
