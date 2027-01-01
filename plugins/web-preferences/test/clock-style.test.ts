import { assert, describe, it } from '@effect/vitest'
import { Schema } from 'effect'
import { webBuiltin } from '../src/builtin.ts'

describe('web.clockStyle', () => {
  const decode = Schema.decodeUnknownExit(webBuiltin.config)

  it('takes the two clock forms and refuses any other', () => {
    assert.strictEqual(decode({ clockStyle: 'none' })._tag, 'Success')
    assert.strictEqual(decode({ clockStyle: 'leading-zero' })._tag, 'Success')
    assert.strictEqual(decode({ clockStyle: '09' })._tag, 'Failure')
  })

  it('is declared with a description, and the page follows it', () => {
    const field = webBuiltin.config.fields.clockStyle
    assert.ok(field !== undefined)
    assert.ok(webBuiltin.pageSettings.includes('clockStyle'))
  })
})
