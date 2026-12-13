import { assert, describe, it } from '@effect/vitest'
import { bothViewports, desktop, isPhone, phone } from '../src/viewports.ts'

describe('the shared viewports', () => {
  it('are the 1280 × 800 desk and the 390 × 844 touch phone, wide first', () => {
    assert.deepStrictEqual(bothViewports, [desktop, phone])
    assert.deepStrictEqual([desktop.width, desktop.height, desktop.touch], [1280, 800, undefined])
    assert.deepStrictEqual([phone.width, phone.height, phone.touch], [390, 844, true])
  })

  it('call a phone what the layout calls one: narrower than its 768 px breakpoint', () => {
    assert.isTrue(isPhone(phone))
    assert.isTrue(isPhone({ width: 767 }))
    assert.isFalse(isPhone({ width: 768 }))
    assert.isFalse(isPhone(desktop))
  })
})
