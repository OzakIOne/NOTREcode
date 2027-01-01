import { assert, describe, it } from '@effect/vitest'
import { pickTitle, titleChecks, titleLimit } from '../src/picker.ts'
import fixture from './fixtures/picker.json' with { type: 'json' }

describe('title picker', () => {
  it('picks what picker.py picks, over beam titles of invented messages and hand cases', () => {
    for (const { candidates, message, title, passed } of fixture.cases)
      assert.deepStrictEqual(pickTitle(candidates, message), { title, passed }, message.slice(0, 80))
  })

  it('repairs a broken word from the message, keeping its capital', () => {
    assert.deepStrictEqual(pickTitle(['Fix n ⁇ o login', 'other'], 'Por que não funciona o login'), { title: 'Fix não login', passed: true })
    assert.deepStrictEqual(pickTitle(['Autentica ⁇ o falha'], 'A autenticação falha no servidor'), { title: 'Autenticação falha', passed: true })
  })

  it('skips a title that repeats a word or reads as another language, and cuts the first one when none passes', () => {
    assert.strictEqual(pickTitle(['deploy deploy again', 'Deploy once'], 'please deploy the app').title, 'Deploy once')
    assert.isFalse(titleChecks('Le build échoue pour le projet', 'Why does the build fail for this project and the next one').language)
    const long = 'A'.repeat(titleLimit + 10)
    assert.deepStrictEqual(pickTitle([long, 'B'.repeat(70)], 'short message'), { title: 'A'.repeat(titleLimit), passed: false })
  })

  it('counts the limit in characters, not UTF-16 units', () => {
    const title = '🚀'.repeat(titleLimit)
    assert.isTrue(titleChecks(title, 'a message').whole)
  })
})
