import { assert, describe, it } from '@effect/vitest'
import { AskLanguage } from '../src/ask-language.ts'
import { proposeCaptures } from '../src/asks.ts'

/**
 * Which sentences of a message become asks, and which asks wait for an answer (WH30). Losing a request is worse than one
 * ask too many, so each rule stands next to the sentences it must leave alone.
 */

const asksIn = (text: string, existing: Parameters<typeof proposeCaptures>[0]['existing'] = []) =>
  proposeCaptures({ messages: [{ seq: 7, text }], annotations: [], existing })
const textsIn = (text: string) => asksIn(text).proposed.map(proposal => proposal.text)

describe('sentences that become asks', () => {
  it('takes no ask from agreement alone', () => {
    for (const text of [
      'sounds good!',
      'great, thanks for checking',
      'ok awesome thank you',
      'yes, that works for me',
      "looks good to me. that's what i wanted",
    ])
      assert.deepStrictEqual(textsIn(text), [], text)
  })

  it('keeps an agreement that also asks, limits or starts something', () => {
    for (const text of [
      'sounds good, go ahead',
      'yes but only on the phone',
      'perfect, now the other page',
      'yes and stop asking me about these',
      'great, this is done?',
      'looks good except the header',
    ])
      assert.deepStrictEqual(textsIn(text), [text])
  })

  it('leaves an example with the sentence it follows', () => {
    assert.deepStrictEqual(textsIn('sounds good! the importer will be a plugin right? like a calendar plugin or so'), [
      'the importer will be a plugin right? like a calendar plugin or so',
    ])
    assert.deepStrictEqual(textsIn('Warn me about slow jobs.\nlike when one runs for an hour'), ['Warn me about slow jobs. like when one runs for an hour'])
  })

  it('still parts sentences that ask for something of their own', () => {
    assert.deepStrictEqual(textsIn('Is the importer done? like i said, rename the menu'), ['Is the importer done?', 'like i said, rename the menu'])
    assert.deepStrictEqual(textsIn('- Add a calendar plugin\n- like a small one for the phone'), ['Add a calendar plugin', 'like a small one for the phone'])
  })

  it('does not write a sentence again that an earlier capture recorded without its example', () => {
    const again = asksIn('the importer will be a plugin right? like a calendar plugin or so', [
      { id: 'aaaa0001', text: 'the importer will be a plugin right?', state: 'open', seen: '#7' },
    ])
    assert.deepStrictEqual([again.proposed, again.held], [[], ['aaaa0001']])
  })
})

describe('asks that wait for an answer', () => {
  it('reads a question without its question mark', () => {
    for (const text of [
      'does this reset at midnight or keep going',
      'is that also true for the archive',
      'so is the timetable different on sundays',
      'what happens to old drafts',
    ])
      assert.isTrue(AskLanguage.asksForAnswer(text), text)
  })

  it('reads a polite request as work, with or without the mark', () => {
    for (const text of [
      'can we drop the old import page now?',
      'would it be possible to undo a deleted list?',
      'what about showing the date next to each row?',
      'do the same on that page',
      'have the report sent on mondays',
      'can you take the menu out',
    ])
      assert.isFalse(AskLanguage.asksForAnswer(text), text)
  })
})
