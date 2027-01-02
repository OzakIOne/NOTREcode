import { assert, describe, it } from '@effect/vitest'
import { Declarations, defineTexts, DuplicateTextKey, type TextsContribution } from '../src/texts/define.ts'
import { MessageFormat, MessageSyntaxError } from '../src/texts/format.ts'

/**
 * The two mistakes registration exists for, refused while the author is looking at the declaration: a message outside
 * the subset the one formatter reads, and a key two declarations claim. Both say what to write instead, because a
 * plugin that boots with a bad text would ship wrong words to a person.
 */

/** What a declaration or a merge refuses with, so the class is checked by the caller and only the words here. */
type Refusal = DuplicateTextKey | MessageSyntaxError

const refusalOf = (refuse: () => void): Refusal | undefined => {
  try {
    refuse()
  } catch (error) {
    if (error instanceof DuplicateTextKey || error instanceof MessageSyntaxError) return error
    throw error
  }
  return undefined
}

describe('a key declared twice', () => {
  it('is refused, naming the key and both declarations', () => {
    const first = Declarations.of('keep-awake', { holders: 'One thread keeps this machine awake.' })
    const second = Declarations.of('keep-awake', { holders: 'The screen stays on.' })
    const failure = refusalOf(() => Declarations.merge([first, second]))
    assert.ok(failure instanceof DuplicateTextKey)
    assert.strictEqual(failure._tag, 'DuplicateTextKey')
    assert.strictEqual(failure.key, 'keep-awake.holders')
    assert.strictEqual(failure.plugin, 'keep-awake')
    assert.strictEqual(failure.again, 'keep-awake')
    assert.match(failure.message, /`keep-awake\.holders` is declared twice/u)
    // The next step, in the author's words: a key is <plugin>.<name>, so a second file of one plugin needs another name.
    assert.match(failure.hint, /Rename one of the two keys/u)
  })

  it('leaves two plugins’ own keys alone', () => {
    const merged = Declarations.merge([
      Declarations.of('keep-awake', { holders: 'One thread keeps this machine awake.' }),
      Declarations.of('backlog', { count: '{n, number} items' }),
    ])
    assert.deepStrictEqual(Object.keys(merged), ['keep-awake.holders', 'backlog.count'])
  })
})

describe('a message outside the subset', () => {
  const source = '{count, plurals, one {# thread} other {# threads}}'

  it('is refused at the declaration, with the formatter’s message and its next step', () => {
    const failure = refusalOf(() => defineTexts('keep-awake', { holders: source }))
    assert.ok(failure instanceof MessageSyntaxError)
    assert.strictEqual(failure.reason, 'unsupported-type')
    // The key in front of it, so the author knows which text to fix, and the refusal itself kept word for word.
    assert.ok(failure.message.startsWith('keep-awake.holders: '))
    assert.match(failure.message, /`plurals` is not a message format/u)
    const fromFormatter = refusalOf(() => MessageFormat.parse(source))
    assert.ok(fromFormatter instanceof MessageSyntaxError)
    assert.strictEqual(failure.hint, fromFormatter.hint)
    assert.strictEqual(failure.at, fromFormatter.at)
  })

  it('is refused on the data too, for a declaration that never came through `defineTexts`', () => {
    const manifest: TextsContribution = { plugin: 'keep-awake', keys: [{ key: 'keep-awake.at', en: '{at, date}', h: '00000000' }] }
    const failure = refusalOf(() => Declarations.merge([manifest]))
    assert.ok(failure instanceof MessageSyntaxError)
    assert.ok(failure.message.startsWith('keep-awake.at: '))
    // `date` names where a date is written instead: the typed parameter `TextKit` reads in the reader's language.
    assert.match(failure.hint, /TextKit/u)
  })

  it('is refused as a shape when a key is not "<plugin>.<name>"', () => {
    assert.throws(() => Declarations.merge([{ plugin: 'keep-awake', keys: [{ key: 'holders', en: 'One thread keeps.', h: '00000000' }] }]))
    assert.throws(() => Declarations.merge([{ plugin: 'Keep Awake', keys: [] }]))
  })
})
