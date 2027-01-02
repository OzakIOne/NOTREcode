import { ContentHash } from '@notrecode/kernel/hash'
import { assert, describe, it } from '@effect/vitest'
import { expectTypeOf } from 'vitest'
import { Declarations, defineTexts } from '../src/texts/define.ts'
import { Texts, type Text, type TextParam } from '../src/texts/text.ts'

/**
 * What `defineTexts` promises the author: the parameters of a call are read from the key's message, so a missing or a
 * wrong one is a compile error here and never a `{count}` on a screen. A `@ts-expect-error` that stops being an error
 * fails `node --run typecheck` with "Unused '@ts-expect-error' directive": the annotations are the proof, not a comment.
 */

const holdersEn = '{count, plural, =0 {no thread keeps} one {# thread keeps} other {# threads keep}} this machine awake'

const texts = defineTexts('keep-awake', {
  holders: holdersEn,
  noInhibitor: { en: 'No sleep inhibitor on {platform}.', note: 'the status line; platform is linux, darwin or win32' },
  installHint: 'Install {tool}, then retry.',
  files: '{count, number} of {total, number} files stayed',
  actor: '{name} released the hold',
  mode: '{mode, select, all {Every thread} most {Most threads} other {Some threads}} counted',
  linked: 'Open <link>settings</link> to change it',
})

describe('a declared text', () => {
  it('reads its parameters from the message: words, numbers, a select’s own words and a number a plural writes', () => {
    expectTypeOf(texts.holders).parameter(0).toEqualTypeOf<{ readonly count: number }>()
    expectTypeOf(texts.noInhibitor).parameter(0).toEqualTypeOf<{ readonly platform: TextParam }>()
    expectTypeOf(texts.actor).parameter(0).toEqualTypeOf<{ readonly name: TextParam }>()
    expectTypeOf(texts.files).parameter(0).toEqualTypeOf<{ readonly count: number; readonly total: number }>()
    expectTypeOf(texts.installHint).parameter(0).toEqualTypeOf<{ readonly tool: TextParam }>()
    expectTypeOf(texts.mode).parameter(0).toEqualTypeOf<{ readonly mode: 'all' | 'most' | 'other' }>()
  })

  it('takes no argument when its message names no placeholder, a tag pair included', () => {
    expectTypeOf(texts.linked).toEqualTypeOf<() => Text>()
  })

  it('returns a Text, which is what a surface renders where the reader is known', () => {
    expectTypeOf(texts.holders({ count: 2 })).toEqualTypeOf<Text>()
    expectTypeOf(texts.linked()).toEqualTypeOf<Text>()
  })

  it('does not compile a call that leaves a parameter out', () => {
    // @ts-expect-error -- `holders` fills `count`, so the call needs it
    texts.holders()
    // @ts-expect-error -- a message with no placeholder takes no argument at all
    texts.linked({})
    assert.ok(true)
  })

  it('does not compile a parameter of the wrong kind', () => {
    // @ts-expect-error -- the number a `plural` writes is a number, never its words
    texts.holders({ count: 'many' })
    // @ts-expect-error -- a `select` takes one of the words its branches declare
    texts.mode({ mode: 'some' })
    // @ts-expect-error -- `installHint` fills `tool` and nothing else
    texts.installHint({ tool: 'systemd-inhibit', extra: true })
    assert.ok(true)
  })
})

describe('the text a call makes', () => {
  it('names its key, its English, the hash of that English and the values it fills in', () => {
    assert.deepStrictEqual(texts.holders({ count: 2 }), {
      key: 'keep-awake.holders',
      en: holdersEn,
      h: ContentHash.short(holdersEn),
      params: { count: 2 },
    })
    assert.deepStrictEqual(texts.linked(), {
      key: 'keep-awake.linked',
      en: 'Open <link>settings</link> to change it',
      h: ContentHash.short('Open <link>settings</link> to change it'),
    })
  })

  it('renders in the reader’s language, and reads the English with no catalogue', () => {
    assert.strictEqual(Texts.render(texts.holders({ count: 2 }), { language: 'en' }), '2 threads keep this machine awake')
    assert.strictEqual(Texts.render(texts.holders({ count: 0 }), { language: 'en' }), 'no thread keeps this machine awake')
    assert.strictEqual(Texts.render(texts.holders({ count: 7 }), { language: 'fr' }), '7 threads keep this machine awake')
  })
})

describe('the contribution a declaration is', () => {
  it('lists every key with its English, the hash of it and the note it carries', () => {
    const contribution = Declarations.contributionOf(texts)
    assert.strictEqual(contribution.plugin, 'keep-awake')
    assert.deepStrictEqual(
      contribution.keys.map(entry => entry.key),
      [
        'keep-awake.holders',
        'keep-awake.noInhibitor',
        'keep-awake.installHint',
        'keep-awake.files',
        'keep-awake.actor',
        'keep-awake.mode',
        'keep-awake.linked',
      ],
    )
    const noted = contribution.keys.filter(entry => entry.note !== undefined)
    assert.deepStrictEqual(noted, [
      {
        key: 'keep-awake.noInhibitor',
        en: 'No sleep inhibitor on {platform}.',
        h: ContentHash.short('No sleep inhibitor on {platform}.'),
        note: 'the status line; platform is linux, darwin or win32',
      },
    ])
    for (const entry of contribution.keys) assert.strictEqual(entry.h, ContentHash.short(entry.en))
  })

  it('is not one of the keys the object reads as, so a surface walking it finds only the calls', () => {
    assert.deepStrictEqual(Object.keys(texts), ['holders', 'noInhibitor', 'installHint', 'files', 'actor', 'mode', 'linked'])
  })
})

describe('the catalogue over a declaration', () => {
  const french = (message: string) => ({ fr: { 'keep-awake.holders': message } })

  it('keeps each key’s English as its plugin declared it, and the last layer that names a key wins', () => {
    const catalogue = Declarations.catalogue(
      [Declarations.contributionOf(texts)],
      [french('{count, plural, one {# fil} other {# fils}}'), french('{count, plural, one {# fil restant} other {# fils restants}}')],
    )
    assert.strictEqual(catalogue['keep-awake.holders']?.en, holdersEn)
    assert.strictEqual(Texts.render(texts.holders({ count: 2 }), { language: 'fr', catalogue }), '2 fils restants')
    // A language no layer writes reads the English, and so does a reader with no catalogue at all.
    assert.strictEqual(Texts.render(texts.holders({ count: 2 }), { language: 'de', catalogue }), '2 threads keep this machine awake')
    assert.strictEqual(
      Texts.render(texts.holders({ count: 2 }), { language: 'fr', catalogue: Declarations.catalogue([Declarations.contributionOf(texts)]) }),
      '2 threads keep this machine awake',
    )
  })

  it('writes nothing for a key no declaration holds: it has no English for a text of that key to match', () => {
    const catalogue = Declarations.catalogue([Declarations.contributionOf(texts)], [{ fr: { 'other-plugin.thing': 'Chose' } }])
    assert.isFalse('other-plugin.thing' in catalogue)
  })
})
