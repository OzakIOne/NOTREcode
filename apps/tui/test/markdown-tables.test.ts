import { assert, describe, expect, it } from '@effect/vitest'
import { Effect } from 'effect'
import { markdownLines } from '../src/app/markdown.ts'
import { darkTheme, monoTheme, type Theme } from '../src/app/theme.ts'
import { Canvas } from '../src/render/screen.ts'

/** The rows a Markdown source draws, one string per terminal row. */
const draw = (source: string, width: number, theme: Theme = darkTheme): ReadonlyArray<string> =>
  markdownLines(source, width, theme).map(line => line.spans.map(span => span.text).join(''))

/** A GFM table written the way a model writes one: a header row, an alignment row, then body rows. */
const table = (header: string, align: string, rows: ReadonlyArray<string>): string => [header, align, ...rows].join('\n')

/** One frame of `answer` at `columns` × `rows`, as plain text: what a snapshot compares. */
const frame = (answer: string, columns: number, rows: number): string => {
  const screen = Canvas.create(columns, rows)
  markdownLines(answer, columns, darkTheme).forEach((line, y) => {
    let x = 0
    for (const span of line.spans) x = Canvas.put(screen, x, y, span.text, span.style)
  })
  return Canvas.toPlainText(screen)
}

const answer = [
  'What each step costs:',
  '',
  '| Step | Where | Cost | Notes |',
  '| :--- | :---: | ---: | :--- |',
  '| build | local | 12 s | cached |',
  '| deploy | edge | 1 min | cold start measured |',
  '| 検証 | remote | 3 s | flaky once |',
].join('\n')

describe('markdown tables', () => {
  it('aligns a three-column table under a header rule', () => {
    const source = table('| Name | Kind | Notes |', '| --- | --- | --- |', ['| a | fast | ok |', '| bb | slow | still going |'])
    assert.deepStrictEqual(draw(source, 80), ['Name │ Kind │ Notes', '─────┼──────┼────────────', 'a    │ fast │ ok', 'bb   │ slow │ still going'])
  })

  it('honors the alignment row: left, center and right', () => {
    const source = table('| left | mid | right |', '| :--- | :-: | ---: |', ['| a | b | c |', '| dd | ee | ff |'])
    assert.deepStrictEqual(draw(source, 80), ['left │ mid │ right', '─────┼─────┼──────', 'a    │  b  │     c', 'dd   │ ee  │    ff'])
  })

  it('draws the box in ASCII when the theme has no color', () => {
    const source = table('| Name | Kind | Notes |', '| --- | --- | --- |', ['| a | fast | ok |', '| bb | slow | still going |'])
    assert.deepStrictEqual(draw(source, 80, monoTheme), ['Name | Kind | Notes', '-----+------+------------', 'a    | fast | ok', 'bb   | slow | still going'])
  })

  it('shrinks the widest column with an ellipsis instead of wrapping a row', () => {
    const source = table('| Name | Kind | Notes |', '| --- | --- | --- |', ['| a | fast | ok |', '| bb | slow | still going |'])
    const rows = draw(source, 20)
    assert.deepStrictEqual(rows, ['Name │ Kind │ Notes', '─────┼──────┼───────', 'a    │ fast │ ok', 'bb   │ slow │ still…'])
    for (const row of rows) assert.isAtMost(row.length, 20, 'every row fits the width')
  })

  it('measures a cell in terminal columns, so a wide character counts twice', () => {
    const source = table('| lang | sample |', '| --- | --- |', ['| ja | 日本語 |'])
    assert.deepStrictEqual(draw(source, 80), ['lang │ sample', '─────┼───────', 'ja   │ 日本語'])
    assert.deepStrictEqual(draw(source, 11), ['lang │ sam…', '─────┼─────', 'ja   │ 日…'])
  })

  it('falls back to one key: value block per row when no shrink is sane', () => {
    const source = table('| Name | Kind | Notes |', '| --- | --- | --- |', ['| a | fast | ok |', '| bb | slow | still going |'])
    assert.deepStrictEqual(draw(source, 12), ['Name: a', 'Kind: fast', 'Notes: ok', '', 'Name: bb', 'Kind: slow', 'Notes: stil…'])
  })

  it('draws a table a list item indented under it, under that item', () => {
    const source = ['- summary', '  | Name | Count |', '  | --- | --- |', '  | a | 1 |', '- next'].join('\n')
    assert.deepStrictEqual(draw(source, 40), ['• summary', '  Name │ Count', '  ─────┼──────', '  a    │ 1', '• next'])
  })

  it('draws a table and a nested list from the one parse the page draws too', () => {
    const source = [table('| Name | Count |', '| --- | --- |', ['| a | 1 |']), '', '- parent', '  - child'].join('\n')
    assert.deepStrictEqual(draw(source, 40), ['Name │ Count', '─────┼──────', 'a    │ 1', '', '• parent', '  • child'])
  })
})

/** A frame as evidence: the answer drawn into a real screen, compared with the file next to it. */
const snapshot = (columns: number, rows: number) =>
  Effect.promise(() => expect(frame(answer, columns, rows)).toMatchFileSnapshot(`./__screens__/markdown-table-${columns}x${rows}.txt`))

describe('markdown table frames', () => {
  it.live('draws the answer at 80x24', () => snapshot(80, 24))
  it.live('draws the answer at 120x40', () => snapshot(120, 40))
  it.live('draws the answer at 40x24, where the widest column shrinks', () => snapshot(40, 24))
})
