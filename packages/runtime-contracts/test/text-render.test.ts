import { assert, describe, it } from '@effect/vitest'
import { Schema } from 'effect'
import { Text, TextError, Texts, type TextCatalogue, type TextReader } from '../src/texts/text.ts'

const holdersEn = '{count, plural, =0 {no holders} one {# holder} other {# holders}}'
const holdersFr = '{count, plural, =0 {aucun détenteur} one {# détenteur} other {# détenteurs}}'

/** The catalogue a French surface holds: the English each plugin declares, and what French says for it. */
const catalogue: TextCatalogue = {
  'keep-awake.holders': { en: holdersEn, messages: { fr: holdersFr } },
  'keep-awake.owner': { en: '{name} (owner)', messages: { fr: '{name} (propriétaire)' } },
  'keep-awake.joined': { en: 'Welcome {who}', messages: { fr: 'Bienvenue {who}' } },
  'keep-awake.held': { en: 'The screen stays on.', messages: { fr: 'L’écran reste allumé.' } },
  'keep-awake.release': { en: 'Release the hold that is on the screen first.', messages: { fr: 'Relâchez d’abord la retenue.' } },
}

const holders = (count: number) => Texts.of({ key: 'keep-awake.holders', en: holdersEn, params: { count } })

describe('a Text', () => {
  it('travels as its key, its English and the hash of that English, and round-trips through its schema', () => {
    const who = Texts.of({ key: 'keep-awake.owner', en: '{name} (owner)', params: { name: 'Ada' } })
    const text = Texts.of({
      key: 'keep-awake.holders',
      en: '{count, plural, one {# holder} other {# holders}} for {who} at {at}',
      params: { count: 2, who, at: { _tag: 'date', at: Date.UTC(2026, 10, 27), now: Date.UTC(2026, 11, 4) } },
    })
    // `h` is the hash of the English, so a wording change is another text and another version of the plugin.
    assert.match(text.h, /^[0-9a-f]{8}$/u)
    assert.notStrictEqual(Texts.of({ key: 'keep-awake.holders', en: '{count} holders' }).h, text.h)
    const wire = JSON.parse(JSON.stringify(Schema.encodeSync(Text)(text)))
    assert.deepStrictEqual(Schema.decodeUnknownSync(Text)(wire), text)
  })

  it('refuses a parameter that is not words, a number, a typed date, duration or list, or another text', () => {
    assert.throws(() => Schema.decodeUnknownSync(Text)({ key: 'k', en: '{flag}', h: '00000000', params: { flag: true } }))
  })
})

describe('render', () => {
  it('writes the message in the reader’s language, and the English of the text when it has no catalogue', () => {
    assert.strictEqual(Texts.render(holders(2), { language: 'fr', catalogue }), '2 détenteurs')
    assert.strictEqual(Texts.render(holders(2), { language: 'en', catalogue }), '2 holders')
    // No catalogue is a log, a model or a CLI before its first fetch: the English the text carries, never wrong words.
    assert.strictEqual(Texts.render(holders(2), { language: 'fr' }), '2 holders')
    // A region with no translation of its own reads its language.
    assert.strictEqual(Texts.render(holders(2), { language: 'fr-CH', catalogue }), '2 détenteurs')
    // The branches the language has win over the English ones, an exact count first.
    assert.strictEqual(Texts.render(holders(0), { language: 'fr', catalogue }), 'aucun détenteur')
    assert.strictEqual(Texts.render(holders(1), { language: 'fr', catalogue }), '1 détenteur')
  })

  it('writes a number as the language of the message writes it', () => {
    const text = Texts.of({ key: 'keep-awake.files', en: '{count, number} files', params: { count: 1_234 } })
    const files: TextCatalogue = { 'keep-awake.files': { en: '{count, number} files', messages: { fr: '{count, number} fichier' } } }
    assert.strictEqual(Texts.render(text, { language: 'en', catalogue: files }), '1,234 files')
    // French groups with a narrow no-break space: the language's formatter, not the English one.
    assert.match(Texts.render(text, { language: 'fr', catalogue: files }), /^1\s234 fichier$/u)
  })

  it('writes a typed date, a duration and a list through TextKit and the reader’s list', () => {
    const text = Texts.of({
      key: 'keep-awake.span',
      en: '{at}, {ran}, {names}',
      params: {
        at: { _tag: 'date', at: Date.UTC(2026, 10, 27), now: Date.UTC(2026, 11, 4) },
        ran: { _tag: 'duration', millis: 4_200 },
        names: { _tag: 'list', items: ['a', 'b', 'c'] },
      },
    })
    // TextKit writes the date and the duration, the list joins the way the reader's language joins it.
    assert.strictEqual(Texts.render(text, { language: 'en' }), 'Nov 27, 4.2s, a, b, and c')
    assert.strictEqual(Texts.render(text, { language: 'fr' }), 'Nov 27, 4.2s, a, b et c')
  })

  it('renders a nested text in the same reader’s language', () => {
    const who = Texts.of({ key: 'keep-awake.owner', en: '{name} (owner)', params: { name: 'Ada' } })
    const welcome = Texts.of({ key: 'keep-awake.joined', en: 'Welcome {who}', params: { who } })
    assert.strictEqual(Texts.render(welcome, { language: 'en', catalogue }), 'Welcome Ada (owner)')
    assert.strictEqual(Texts.render(welcome, { language: 'fr', catalogue }), 'Bienvenue Ada (propriétaire)')
  })

  it('renders the English for a text another version of the plugin wrote', () => {
    const older = Texts.of({ key: 'keep-awake.holders', en: '{count} holder(s)', params: { count: 2 } })
    // The catalogue's English is not this text's: its French words belong to other parameters, so English is the answer.
    assert.strictEqual(Texts.render(older, { language: 'fr', catalogue }), '2 holder(s)')
  })

  it('reads a catalogue message the formatter refuses as the English', () => {
    const broken: TextCatalogue = { 'keep-awake.holders': { en: holdersEn, messages: { fr: '{count, plural, one {# détenteur' } } }
    assert.strictEqual(Texts.render(holders(2), { language: 'fr', catalogue: broken }), '2 holders')
  })
})

describe('two readers at once', () => {
  const english: TextReader = { language: 'en', catalogue }
  const french: TextReader = { language: 'fr', catalogue }
  const german: TextCatalogue = { 'keep-awake.holders': { en: holdersEn, messages: { de: '{count, plural, one {# Halter} other {# Halter}}' } } }

  it('never swap the languages of two readers rendering at the same time', () => {
    const text = holders(2)
    // Interleaved, and again once the other reader rendered: the language belongs to the reader, never to the process.
    for (let round = 0; round < 3; round += 1) {
      assert.strictEqual(Texts.render(text, french), '2 détenteurs')
      assert.strictEqual(Texts.render(text, english), '2 holders')
      assert.strictEqual(Texts.render(text, { language: 'de', catalogue: german }), '2 Halter')
      assert.strictEqual(Texts.render(text, { language: 'ja', catalogue }), '2 holders')
    }
  })
})

describe('a TextError', () => {
  class HoldFailed extends Schema.TaggedError<HoldFailed>()('HoldFailed', { ...TextError.fields, operationId: Schema.String }) {}

  const held = Texts.of({ key: 'keep-awake.held', en: 'The screen stays on.' })
  const release = Texts.of({ key: 'keep-awake.release', en: 'Release the hold that is on the screen first.' })

  it('fills `message` and `hint` with the English, and keeps the two texts a surface renders', () => {
    const failure = new HoldFailed({ ...Texts.error({ text: held, hintText: release }), operationId: 'keep-awake.hold' })
    assert.strictEqual(failure.message, 'The screen stays on.')
    assert.strictEqual(failure.hint, 'Release the hold that is on the screen first.')
    assert.deepStrictEqual(failure.text, held)
    assert.deepStrictEqual(failure.hintText, release)
    // The log line, the stack and the model read English, never `[object Object]`.
    assert.ok(failure instanceof Error)
    assert.match(String(failure), /The screen stays on\./u)
    assert.notInclude(String(failure), '[object Object]')
    // The same failure reads French on a French surface.
    const text = failure.text ?? held
    assert.strictEqual(Texts.render(text, { language: 'fr', catalogue }), 'L’écran reste allumé.')
  })

  it('keeps the words no catalogue holds as they were written', () => {
    const fields = Texts.error({ message: 'The hold is already on.', hint: 'Release it first.' })
    assert.deepStrictEqual(fields, { message: 'The hold is already on.', hint: 'Release it first.' })
  })
})
