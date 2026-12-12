import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { Paint } from '../src/render/paint.ts'
import { Canvas, type Rect, type Screen } from '../src/render/screen.ts'
import { Colors, plain, type Style } from '../src/render/style.ts'
import { Text } from '../src/render/text.ts'
import { replay } from './harness.ts'

/**
 * A wide grapheme is one canvas unit: its lead cell and the continuation after it. Painting over either half must not
 * leave the other half behind, or the terminal shows half a glyph and everything drawn after it lands one column off.
 */

const columns = 16
const rows = 2

const glyph: Style = { bold: true, bg: Colors.rgb('#303030') }
const highlight: Style = { inverse: true }

const canvas = (draw: (screen: Screen) => void): Screen => {
  const screen = Canvas.create(columns, rows)
  Canvas.put(screen, 0, 0, 'abcdefgh')
  Canvas.put(screen, 4, 0, '界', glyph)
  draw(screen)
  return screen
}

/** A line's cells in terminal columns: a wide grapheme takes its cell and the one after, where the floor paints ''. */
const cells = (line: string): ReadonlyArray<string> => {
  const out: Array<string> = []
  for (const grapheme of Text.graphemes(line)) {
    out.push(grapheme)
    if (Text.graphemeWidth(grapheme) === 2) out.push('')
  }
  return out
}

/** What the terminal shows after `previous` was on screen and `next` was painted as a diff over it. */
const painted = (previous: Screen, next: Screen): ReadonlyArray<string> =>
  cells(
    replay(
      Paint.frame({ previous: undefined, next: previous, depth: 'none', cursor: null }) +
        Paint.frame({ previous, next, depth: 'none', cursor: null, previousCursor: null }),
      { columns: next.width, rows: next.height },
    ).split('\n')[0] ?? '',
  )

describe('wide overwrite', () => {
  it('filling only the continuation blanks the lead too, and the ASCII after it keeps its column', () => {
    const before = canvas(() => {})
    const after = canvas(screen => Canvas.fill(screen, { x: 5, y: 0, width: 1, height: 1 }, highlight))
    assert.strictEqual(Canvas.toPlainText(before).split('\n')[0], 'abcd界gh', 'the glyph covers columns 4 and 5, which join to no character')
    assert.strictEqual(after.chars[4], ' ', 'the lead half cannot stay behind')
    assert.strictEqual(after.chars[5], ' ')
    assert.strictEqual(after.chars[3], 'd', 'an unrelated cell is not blanked')
    assert.strictEqual(after.chars[6], 'g')
    assert.deepStrictEqual(after.styles[4], glyph, 'the blanked neighbour keeps its own style')
    assert.deepStrictEqual(after.styles[5], highlight)
    assert.deepStrictEqual(after.styles[3], plain)
    assert.strictEqual(Canvas.toPlainText(after).split('\n')[0], 'abcd  gh')
    assert.strictEqual(Canvas.toPlainText(after).split('\n')[1], '', 'the other row is untouched')
  })

  it('the painted diff leaves the next ASCII cell in its original column', () => {
    const before = canvas(() => {})
    const after = canvas(screen => Canvas.fill(screen, { x: 5, y: 0, width: 1, height: 1 }, highlight))
    const shown = painted(before, after)
    assert.strictEqual(shown[4], ' ', 'no half glyph survives on screen')
    assert.strictEqual(shown[5], ' ')
    assert.strictEqual(shown[6], 'g', 'g stays in column 6')
    assert.strictEqual(shown[7], 'h')
  })

  it('filling only the lead blanks the continuation, leaving no leadless cell', () => {
    const after = canvas(screen => Canvas.fill(screen, { x: 4, y: 0, width: 1, height: 1 }, highlight))
    assert.strictEqual(after.chars[4], ' ')
    assert.strictEqual(after.chars[5], ' ', 'a continuation with no lead is not a cell the diff can paint')
    assert.strictEqual(Canvas.toPlainText(after).split('\n')[0], 'abcd  gh')
    const shown = painted(
      canvas(() => {}),
      after,
    )
    assert.strictEqual(shown[3], 'd')
    assert.deepStrictEqual(shown.slice(4, 6), [' ', ' '])
    assert.strictEqual(shown[6], 'g')
  })

  it('narrow text over the lead does not leave the continuation behind', () => {
    const after = canvas(screen => Canvas.put(screen, 4, 0, 'X'))
    assert.strictEqual(after.chars[4], 'X')
    assert.strictEqual(after.chars[5], ' ')
    assert.strictEqual(Canvas.toPlainText(after).split('\n')[0], 'abcdX gh')
    const shown = painted(
      canvas(() => {}),
      after,
    )
    assert.strictEqual(shown[5], ' ', 'the terminal has no second cell of a glyph that is gone')
    assert.strictEqual(shown[6], 'g')
  })

  it('narrow text over the continuation blanks the lead first', () => {
    const after = canvas(screen => Canvas.put(screen, 5, 0, 'X'))
    assert.strictEqual(after.chars[4], ' ', 'the glyph is cleared before the covering cell is painted')
    assert.strictEqual(after.chars[5], 'X')
    assert.strictEqual(Canvas.toPlainText(after).split('\n')[0], 'abcd Xgh')
    const shown = painted(
      canvas(() => {}),
      after,
    )
    assert.strictEqual(shown[4], ' ')
    assert.strictEqual(shown[5], 'X')
    assert.strictEqual(shown[6], 'g')
  })

  it('a wide grapheme started left of the first column paints no leadless continuation', () => {
    const screen = Canvas.create(columns, rows)
    Canvas.put(screen, -1, 0, '界ab')
    assert.strictEqual(screen.chars[0], ' ', 'column 0 is not the continuation of a column -1 lead')
    assert.strictEqual(screen.chars[1], 'a')
    assert.strictEqual(screen.chars[2], 'b')
  })
})

/** Its first glyph 日 covers columns 2 and 3, so a one-column fill can cover either half of it on purpose. */
const line = '日本語のテキスト wide ascii follows'
const overlay: Rect = { x: 3, y: 1, width: 1, height: 2 }

const sample = (width: number, draw: (screen: Screen) => void): Screen => {
  const screen = Canvas.create(width, 5)
  Canvas.box(screen, { x: 0, y: 0, width, height: 5 }, plain)
  Canvas.put(screen, 2, 1, Text.fit(line, width - 4))
  Canvas.put(screen, 2, 2, Text.fit('ascii after it stays in its column', width - 4))
  draw(screen)
  return screen
}

/** The captured samples: the same overwrite at a narrow and a wide width, as the canvas and as the diff bytes. */
const samples = (): string => {
  const parts: Array<string> = [
    'wide glyph overwrite: a wide grapheme is one canvas unit, so covering either half blanks both',
    'apps/tui/src/render/screen.ts fills and puts through unitSpan; apps/tui/src/render/paint.ts paints the diff',
    'the overlay below fills column 3, the continuation of 日 at column 2, at 24 and 64 columns',
  ]
  for (const width of [24, 64]) {
    const before = sample(width, () => {})
    const after = sample(width, screen => Canvas.fill(screen, overlay, highlight))
    const bytes = Paint.frame({ previous: before, next: after, depth: 'none', cursor: null, previousCursor: null })
    parts.push(
      '',
      `-- ${width} columns --`,
      'before:',
      Canvas.toPlainText(before),
      'after the fill (both halves of 日 blank, the ASCII after it in its original column):',
      Canvas.toPlainText(after),
      `diff bytes: ${JSON.stringify(bytes)}`,
    )
  }
  return parts.join('\n')
}

describe('wide overwrite samples', () => {
  it.layer(NodeServices.layer)(it => {
    it.effect('the captured samples are what the canvas and the diff render', () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const file = path.join(import.meta.dirname, '..', 'artifacts', 'e2-wide-overwrite.txt')
        const text = `${samples()}\n`
        if (process.env['NOTRECODE_SCREENSHOTS'] === '1') yield* fs.writeFileString(file, text)
        assert.strictEqual(yield* fs.readFileString(file), text, 'apps/tui/artifacts/e2-wide-overwrite.txt drifted; refresh it with NOTRECODE_SCREENSHOTS=1')
      }),
    )
  })
})
