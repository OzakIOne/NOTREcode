import { assert, describe, it } from '@effect/vitest'
import {
  MessageFormat,
  MessageRefusal,
  MessageSyntaxError,
  type ApostropheIssue,
  type MessageFormatInput,
  type MessageNode,
  type MessageParam,
  type MessageParams,
  type MessagePart,
  type ParsedMessage,
} from '../src/texts/format.ts'

const parsed = (source: string): ParsedMessage => MessageFormat.parse(source)

const format = (source: string, params: MessageParams, language: string): ReadonlyArray<MessagePart> => {
  const input: MessageFormatInput = { message: parsed(source), language, params }
  return MessageFormat.format(input)
}

const said = (source: string, params: MessageParams = {}, language = 'en'): string => MessageFormat.text(format(source, params, language))

/** The refusal a source gets; a source that parses is the test's own failure, not a passing silence. */
const refusalOf = (source: string): MessageSyntaxError => {
  try {
    parsed(source)
  } catch (error) {
    if (error instanceof MessageSyntaxError) return error
    throw error
  }
  throw new Error(`${source} was accepted`)
}

/** Every category CLDR has, spelled as itself: the case that fits is the one `Intl.PluralRules` picks. */
const categories = '{n, plural, zero {zero} one {one} two {two} few {few} many {many} other {other}}'

describe('the message formatter', () => {
  describe('plural categories', () => {
    // The six categories, one language each where the shape differs: English has two, French puts 0 in `one` and a
    // million in `many`, Russian splits by the last digits, Arabic has all six, and Japanese has one.
    const cases: ReadonlyArray<readonly [string, number, string]> = [
      ['en', 0, 'other'],
      ['en', 1, 'one'],
      ['en', 2, 'other'],
      ['fr', 0, 'one'],
      ['fr', 1, 'one'],
      ['fr', 2, 'other'],
      ['fr', 1_000_000, 'many'],
      ['ru', 1, 'one'],
      ['ru', 2, 'few'],
      ['ru', 5, 'many'],
      ['ru', 21, 'one'],
      ['ru', 1.5, 'other'],
      ['ar', 0, 'zero'],
      ['ar', 1, 'one'],
      ['ar', 2, 'two'],
      ['ar', 3, 'few'],
      ['ar', 11, 'many'],
      ['ar', 100, 'other'],
      ['ja', 1, 'other'],
      ['ja', 5, 'other'],
    ]
    for (const [language, count, category] of cases) {
      it(`writes ${category} for ${count} in ${language}`, () => {
        assert.strictEqual(said(categories, { n: count }, language), category)
      })
    }
  })

  it('picks an =0 case before the category a language puts 0 in', () => {
    const source = '{n, plural, =0 {no files} one {# file} other {# files}}'
    // French counts 0 as `one`; the exact case still wins.
    assert.strictEqual(said(source, { n: 0 }, 'fr'), 'no files')
    assert.strictEqual(said(source, { n: 1 }, 'fr'), '1 file')
    assert.strictEqual(said(source, { n: 2 }, 'en'), '2 files')
  })

  it('formats a number as its language writes it, with one formatter per language', () => {
    const english = said('{n, number} files', { n: 1234 }, 'en')
    assert.strictEqual(english, '1,234 files')
    // French groups with a narrow no-break space: a different formatter, not the English one with another language.
    assert.match(said('{n, number} files', { n: 1234 }, 'fr'), /^1\s234 files$/u)
    assert.strictEqual(said('{n, number} files', { n: 1234 }, 'en'), english)
  })

  it('parses each kind of piece, and takes a number or a text for a plain parameter', () => {
    const nodes: ReadonlyArray<MessageNode> = parsed('{name} has {n, number}').nodes
    assert.deepStrictEqual(
      nodes.map(node => node._tag),
      ['Argument', 'Text', 'Number'],
    )
    const count: MessageParam = 3
    assert.strictEqual(said('{n} and {name}', { n: count, name: 'Ada' }), '3 and Ada')
  })

  it('reads # as the innermost plural, through a select and through a nested plural', () => {
    const picked = '{kind, select, folder {{count, plural, =1 {# file} other {# files}}} other {nothing}}'
    assert.strictEqual(said(picked, { kind: 'folder', count: 1 }), '1 file')
    assert.strictEqual(said(picked, { kind: 'folder', count: 3 }), '3 files')
    assert.strictEqual(said(picked, { kind: 'run', count: 3 }), 'nothing')

    const nested = '{a, plural, one {# inner} other {{b, plural, one {# inner} other {# inners}}}}'
    assert.strictEqual(said(nested, { a: 2, b: 3 }), '3 inners')
  })

  describe('tags', () => {
    it('returns a tag pair as a part, nested in a plural branch', () => {
      const parts = format('{n, plural, one {<link># file</link>} other {<link># files</link>}}', { n: 2 }, 'en')
      assert.deepStrictEqual(parts, [{ _tag: 'Tag', tag: 'link', children: [{ _tag: 'Text', value: '2 files' }] }])
    })

    it('keeps a tag’s text and drops its pair in the plain string', () => {
      assert.strictEqual(said('Open <link>Settings</link> to change {name}.', { name: 'Ada' }), 'Open Settings to change Ada.')
      assert.deepStrictEqual(format('a <b>bold</b> c', {}, 'en'), [
        { _tag: 'Text', value: 'a ' },
        { _tag: 'Tag', tag: 'b', children: [{ _tag: 'Text', value: 'bold' }] },
        { _tag: 'Text', value: ' c' },
      ])
      // A `<` that opens no tag is text the reader sees.
      assert.strictEqual(said('a < b'), 'a < b')
    })
  })

  describe('the apostrophe rule', () => {
    it('quotes the characters ICU reads as syntax, and prints the quoted character', () => {
      assert.strictEqual(said("'{'"), '{')
      assert.strictEqual(said("'>'"), '>')
      assert.strictEqual(said("'{name}'"), '{name}')
      assert.strictEqual(said("{n, plural, other {'#' #}}", { n: 2 }), '# 2')
    })

    it('writes one apostrophe for two', () => {
      assert.strictEqual(said("it''s"), "it's")
    })

    it('keeps an apostrophe that is not before syntax', () => {
      assert.strictEqual(said("it's fine"), "it's fine")
      assert.strictEqual(said("don't stop {name}", { name: 'Ada' }), "don't stop Ada")
      // `#` is syntax only where it stands for a count, and a bar is never syntax: their apostrophes stay as written.
      assert.strictEqual(said("'#'"), "'#'")
      assert.strictEqual(said("'|'"), "'|'")
    })

    it('shows what an ASCII apostrophe before a placeholder does, and refuses it', () => {
      // ICU reads that apostrophe as a quote: French `l'{tool}` prints braces and no value. That is why `texts check`
      // refuses it and names the typographic `’`, which prints as itself.
      assert.strictEqual(said("l'{tool}", { tool: 'outil' }), 'l{tool}')
      const issues: ReadonlyArray<ApostropheIssue> = MessageFormat.apostrophes("l'{tool}")
      assert.strictEqual(issues.length, 1)
      assert.strictEqual(issues[0]?.at, 1)
      assert.match(issues[0]?.hint ?? '', /’/u)
      // `''` is the form that does mean a lone apostrophe, and the placeholder after it is a placeholder.
      assert.deepStrictEqual(MessageFormat.apostrophes("it''s {name}"), [])
      assert.deepStrictEqual(MessageFormat.apostrophes("it's {name}"), [])
      assert.deepStrictEqual(MessageFormat.apostrophes('l’{tool}'), [])
    })
  })

  describe('refusals', () => {
    const cases: ReadonlyArray<readonly [string, MessageRefusal, RegExp]> = [
      ['{n, selectordinal, one {#st} other {#th}}', 'unsupported-type', /Split into two keys/u],
      ['{d, date}', 'unsupported-type', /TextKit/u],
      ['{t, time, short}', 'unsupported-type', /TextKit/u],
      ['{n, spellout}', 'unsupported-type', /Write `\{name\}`, `\{n, number\}`/u],
      ['{n, number, ::currency/EUR}', 'unsupported-style', /Drop the style/u],
      ['{n, number, integer}', 'unsupported-style', /Drop the style/u],
      ['{n, plural, one {# file}}', 'missing-other', /other \{…\}/u],
      ['{v, select, a {x}}', 'missing-other', /other \{…\}/u],
      ['{n, plural, 0 {none} other {#}}', 'invalid-selector', /=0/u],
      ['{n, plural one {a}}', 'missing-comma', /plural, …/u],
      ['Hello {name', 'unbalanced-brace', /Close it with `\}`/u],
      ['a } b', 'unbalanced-brace', /Open it with `\{`/u],
      ['<link>text', 'unbalanced-tag', /Close it with `<\/link>`/u],
      ['text</link>', 'unbalanced-tag', /Open it with `<link>`/u],
      ['<a>x</b>', 'unbalanced-tag', /Close `<\/a>` first/u],
      ['{, number}', 'missing-name', /Name it/u],
    ]
    for (const [source, reason, hint] of cases) {
      it(`refuses ${source} as ${reason}, with the next step`, () => {
        const refused = refusalOf(source)
        assert.ok(MessageRefusal.literals.includes(reason))
        assert.strictEqual(refused.reason, reason)
        assert.match(refused.hint, hint)
        assert.ok(refused.message.length > 0)
        assert.ok(refused.at >= 0)
      })
    }
  })
})
