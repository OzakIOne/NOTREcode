import { assert, it } from '@effect/vitest'
import { landingSummary } from '../src/landing-summary.ts'

it('distinguishes a local landing from a configured push and a missing measurement', () => {
  assert.include(landingSummary({ push: 0 }, false), '0ms local landing, no push')
  assert.include(landingSummary({ push: 20 }, true), '20ms landing with push enabled')
  assert.include(landingSummary({}, false), 'landing time unavailable')
  assert.notInclude(landingSummary({}, true), '0ms push')
})
