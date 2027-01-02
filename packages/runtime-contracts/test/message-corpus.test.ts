import { assert, describe, it } from '@effect/vitest'
import IntlMessageFormat, { type FormatXMLElementFn } from 'intl-messageformat'
import { MessageFormat, type MessagePart } from '../src/texts/format.ts'
import corpus from './fixtures/message-corpus.json' with { type: 'json' }

/**
 * The subset is a strict part of ICU MessageFormat 1 so that `intl-messageformat` can replace our formatter without a
 * catalogue changing: the day our formatter refuses more than we want, or grows, the way out is that library and not a
 * parser we keep growing (`plans/work/i18n.md`, option E). This test is what keeps that true: one corpus of messages in
 * five languages, drawn by both formatters, byte for byte.
 */

interface CorpusCase {
  readonly what: string
  readonly params: ReadonlyArray<Readonly<Record<string, string | number>>>
  readonly messages: Readonly<Record<string, string>>
}

const cases: ReadonlyArray<CorpusCase> = corpus.cases

/** A case's message in one language; a corpus that lost one is the test's own failure, not a passing silence. */
const messageIn = (one: CorpusCase, language: string): string => {
  const source = one.messages[language]
  if (source === undefined) throw new Error(`${one.what} has no ${language} message`)
  return source
}

/**
 * Every tag the corpus writes, read out of the messages themselves: a handler cannot go missing on one side, because
 * both sides are given a handler for each name the corpus holds.
 */
const tagNames: ReadonlyArray<string> = [
  ...new Set(cases.flatMap(one => Object.values(one.messages).flatMap(source => [...source.matchAll(/<([A-Za-z][\w-]*)>/gu)].map(match => match.at(1) ?? '')))),
].filter(name => name !== '')

/** One tag's handler, the same on both sides: the tag's own name around its text, so what each draws is comparable. */
const marked =
  (tag: string) =>
  (chunks: ReadonlyArray<string>): string =>
    `<${tag}>${chunks.join('')}</${tag}>`

/** What `intl-messageformat` gets: the tag handlers every message may name, and the case's own values. */
const valuesFor = (params: Readonly<Record<string, string | number>>) => {
  const rows: Array<readonly [string, FormatXMLElementFn<string>]> = []
  for (const tag of tagNames) rows.push([tag, marked(tag)])
  return { ...Object.fromEntries(rows), ...params }
}

/** Our side as one string: a tag draws its own name around its text, as the handler above does for the other side. */
const drawnByUs = (parts: ReadonlyArray<MessagePart>): string =>
  parts.map(part => (part._tag === 'Tag' ? marked(part.tag)([drawnByUs(part.children)]) : part.value)).join('')

const drawnByIntlMessageFormat = (source: string, language: string, params: Readonly<Record<string, string | number>>): string =>
  new IntlMessageFormat(source, language)
    .formatToParts<string>(valuesFor(params))
    .map(part => part.value)
    .join('')

/** Every case is written in each language the corpus names, so a language cannot be dropped by leaving a key out. */
const shapes = (): ReadonlyArray<string> =>
  cases.flatMap(one => {
    const written = Object.keys(one.messages).toSorted()
    const named = corpus.languages.toSorted()
    return written.join() === named.join() ? [] : [`${one.what} writes ${written.join()} where the corpus names ${named.join()}`]
  })

/**
 * The corpus through both formatters, one line per mismatch: a difference is as loud for one language as for twenty, and
 * the line names the count that hit it.
 */
const differencesIn = (one: CorpusCase): ReadonlyArray<string> => {
  const found: Array<string> = []
  for (const language of corpus.languages) {
    const source = messageIn(one, language)
    for (const params of one.params) {
      const ours = drawnByUs(MessageFormat.format({ message: MessageFormat.parse(source), language, params }))
      const theirs = drawnByIntlMessageFormat(source, language, params)
      if (ours !== theirs) found.push(`${language} ${JSON.stringify(params)}: ours ${JSON.stringify(ours)}, intl-messageformat ${JSON.stringify(theirs)}`)
    }
  }
  return found
}

describe('the shared message corpus, through our formatter and through intl-messageformat', () => {
  it('names the five languages the first catalogues are written in', () => {
    assert.deepStrictEqual([...corpus.languages], ['en', 'fr', 'ru', 'ar', 'ja'])
  })

  it('writes every case in every one of them', () => {
    assert.deepStrictEqual(shapes(), [])
  })

  for (const one of cases) {
    it(`${one.what}: byte for byte`, () => {
      assert.deepStrictEqual(differencesIn(one), [])
    })
  }

  /**
   * The one difference we keep, and it is not the corpus's: `#` is the enclosing plural's count wherever a branch is
   * read, and a `select` in between does not end that plural. Our formatter reads it through the `select`, which is the
   * rule the subset documents and the reason the flag travels through `select`. `intl-messageformat` reads `#` there as
   * the character `#`, because its parser knows only the branch it stands in. A catalogue that writes it would print `#`
   * on E, so the swap has to change this line first; every corpus case is free of it.
   */
  it('reads # through a select nested in a plural, where intl-messageformat prints the character', () => {
    const source = '{n, plural, other {{kind, select, a {# here} other {# there}}}}'
    const params = { n: 2, kind: 'a' }
    assert.strictEqual(drawnByUs(MessageFormat.format({ message: MessageFormat.parse(source), language: 'en', params })), '2 here')
    assert.strictEqual(drawnByIntlMessageFormat(source, 'en', params), '# here')
  })
})
