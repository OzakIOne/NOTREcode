import { assert, describe, it } from '@effect/vitest'
import { Schema } from 'effect'
import { type DraftMark, DraftNames } from '../src/ui/draft-names.ts'
import catalogueJson from './fixtures/draft-names/catalogue.json' with { type: 'json' }
import namingJson from './fixtures/draft-names/naming.json' with { type: 'json' }
import ordinaryJson from './fixtures/draft-names/ordinary.json' with { type: 'json' }

/**
 * The drafts are invented (Opus 5.6 and Haiku 5.5 wrote them, 2026-12-27) against the names of an invented billing app:
 * 200 that name something, with what they name, and 598 that name nothing.
 */
const Naming = Schema.Array(
  Schema.Struct({
    text: Schema.String,
    marks: Schema.Array(Schema.Struct({ text: Schema.String, kind: Schema.String, ids: Schema.Array(Schema.String) })),
  }),
)
const naming = Schema.decodeUnknownSync(Naming)(namingJson)
const names = new DraftNames(catalogueJson)

const idOf = (mark: DraftMark) => (mark.kind === 'value' ? `${mark.property}:${mark.numbers.join(' ')}` : (mark.options[0]?.id ?? ''))

/** The marks as `words → first guess`, the way a failure should read. */
const read = (text: string, from = names) => from.read(text).map(mark => `${text.slice(mark.start, mark.end)} → ${idOf(mark)}`)

describe('names in an unsent message', () => {
  it('guesses right at least 97 times in 100, and finds four of five names', () => {
    let right = 0
    let expected = 0
    const wrong: Array<string> = []
    for (const draft of naming) {
      expected += draft.marks.length
      for (const mark of names.read(draft.text)) {
        const fits = draft.marks.some(want => {
          const start = draft.text.indexOf(want.text)
          return want.kind === mark.kind && want.ids.includes(idOf(mark)) && mark.start < start + want.text.length && mark.end > start
        })
        if (fits) right++
        else wrong.push(`${draft.text} → ${idOf(mark)}`)
      }
    }
    assert.isAtLeast(right / (right + wrong.length), 0.97, wrong.join('\n'))
    assert.isAtLeast(right / expected, 0.8)
  })

  it('leaves ordinary messages alone, but for three known ones', () => {
    assert.deepStrictEqual(
      ordinaryJson.flatMap(text => read(text)),
      ['date range → DateRangeMenu', 'search bar → SearchBox', 'date picker → DateRangeMenu'],
    )
  })

  it('marks the part and the value of one sentence, and offers what stands inside the part', () => {
    const text = 'make the side panel have 24px padding'
    assert.deepStrictEqual(read(text), ['side panel → RightPanel', '24px padding → padding:24'])
    const [part] = names.read(text)
    assert.deepStrictEqual(part?.kind === 'part' ? part.options.map(option => option.id) : [], ['RightPanel', 'PropertiesSection', 'LayersList'])
  })

  it('takes one file of a name without a question, and asks when two share it', () => {
    const files = new DraftNames({ parts: [], threads: [], files: ['src/a/index.ts', 'src/b/index.ts', 'src/a/totals.ts'] })
    const [totals] = files.read('look at totals.ts')
    const [index] = files.read('look at index.ts')
    assert.strictEqual(totals?.kind === 'file' && totals.sure, true)
    assert.strictEqual(index?.kind === 'file' && index.sure, false)
    assert.strictEqual(index?.kind === 'file' ? index.options.length : 0, 2)
  })

  it('does not take an everyday word for a file that happens to be called that', () => {
    const files = new DraftNames({ parts: [], threads: [], files: ['fixtures/main', 'fixtures/line', 'src/file.ts', 'src/log.ts'] })
    assert.deepStrictEqual(read('are we up to date with main, or is line 40 of my log file off?', files), [])
    assert.deepStrictEqual(read('open the log file', files), ['log file → src/log.ts'])
  })

  it('never reads code, quotes, links or finished references', () => {
    for (const text of [
      '`side panel` is the class',
      'the label says "side panel"',
      'see https://example.test/src/billing/totals.ts',
      '> the side panel',
      'open @file:src/billing/totals.ts',
      '```\nside panel\n',
    ]) {
      assert.deepStrictEqual(read(text), [], text)
    }
  })

  it('reads a message the same letter by letter as at once', () => {
    const typed = new DraftNames(catalogueJson)
    const text = 'Continue the postgres thread, then open totals.ts. Make the side panel have 24px padding (see `the search box`).'
    for (let length = 1; length <= text.length; length++) {
      const now = text.slice(0, length)
      assert.deepStrictEqual(typed.read(now), new DraftNames(catalogueJson).read(now), now)
    }
  })

  it('finds a file added after the names were first read', () => {
    const files = new DraftNames({ parts: [], threads: [], files: [] })
    assert.deepStrictEqual(read('look at totals.ts', files), [])
    files.addFiles(['src/billing/totals.ts'])
    assert.deepStrictEqual(read('look at totals.ts', files), ['totals.ts → src/billing/totals.ts'])
  })

  it('asks at most two questions in one message', () => {
    const text = 'move the search box, the invoice table and the totals row into the side panel'
    assert.strictEqual(names.read(text).filter(mark => mark.kind !== 'value' && !mark.sure).length, 2)
  })
})
