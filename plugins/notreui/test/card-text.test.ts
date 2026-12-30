import { assert, describe, it } from '@effect/vitest'
import { cardText } from '../src/card-text.ts'
import { exampleProgram } from '../src/instructions.ts'

/** What a card says where no card is drawn: every figure of the program, as Markdown. */
describe('a card read as text', () => {
  it('the taught example keeps its figures, its table and its progress', () => {
    assert.strictEqual(
      cardText(exampleProgram),
      [
        '**Build speed**',
        '- Tests passed: 412 (+8)\n- Failed: 2',
        '| Step | Before | After |\n| --- | --- | --- |\n| Lint | 41 s | 9 s |\n| Types | 3 min | failed |',
        '- Lint agent: 100% (done)',
        '- Types agent: 60% (6 of 10 files)',
      ].join('\n\n'),
    )
  })

  it('a chart becomes the table of its numbers, and one unnamed series a list', () => {
    assert.strictEqual(
      cardText('root = LineChart("Runs", ["Mon", "Tue"], [Series("Ok", [3, 5]), Series("Failed", [1, 0])])'),
      '**Runs**\n\n|  | Ok | Failed |\n| --- | --- | --- |\n| Mon | 3 | 1 |\n| Tue | 5 | 0 |',
    )
    assert.strictEqual(cardText('root = BarChart("Runs", [["Mon", 3], ["Tue", 5]])'), '**Runs**\n\n- Mon: 3\n- Tue: 5')
  })

  it('lists, steps, facts and notices keep their words, without the icon, the tone or the button', () => {
    const program = [
      'root = Card("Trip", [note, facts, steps, files, Button("Go", reply("go"))])',
      'note = Notice("Pick the Air", "cheaper", "success")',
      'facts = KeyValue([["Owner", "Ana"], ["Status", "In review", "warning"]])',
      'steps = Steps(["Plan", "Build", Step("Ship", "Friday")], 1)',
      'files = List("Files", [Item("a.mp3", "voice", "3 s", "audio", copy("a.mp3"))])',
    ].join('\n')
    assert.strictEqual(
      cardText(program),
      [
        '**Trip**',
        '> Pick the Air — cheaper',
        '- Owner: Ana\n- Status: In review',
        '- ✓ Plan\n- → Build\n- · Ship — Friday',
        '**Files**',
        '- a.mp3 — voice · 3 s',
      ].join('\n\n'),
    )
  })

  it('a cell holding a pipe stays one cell', () => {
    assert.include(cardText('root = Table(["Command", "Time"], [["a | b", "3 s"]])'), '| a \\| b | 3 s |')
  })

  it('a component with no form of its own gives its words, and a program that draws nothing is shown as written', () => {
    assert.include(cardText('root = Card("Now", [Weather("Paris", "12°", "Rain")])'), 'Paris — 12° — Rain')
    assert.strictEqual(cardText('card "Hi"'), '```\ncard "Hi"\n```')
  })

  it('a TestRun gives its summary line and a bullet per failure', () => {
    assert.strictEqual(
      cardText('root = TestRun([14, 1, 2], "6.3s", [["src/a.test.ts:18", "test name", "message"]])'),
      '1 failed, 14 passed, 2 skipped in 6.3s\n\n- src/a.test.ts:18 — test name — message',
    )
    assert.strictEqual(cardText('root = TestRun([5, 0])'), '5 passed')
  })

  it('Changes gives its total line and a bullet per file with its path and counts', () => {
    assert.strictEqual(cardText('root = Changes([["src/a.ts", 12, 3], ["src/b.ts", 5]])'), '2 files changed, +17 −3\n\n- src/a.ts — +12 −3\n- src/b.ts — +5')
    assert.strictEqual(cardText('root = Changes([])'), 'No changes')
  })
})
