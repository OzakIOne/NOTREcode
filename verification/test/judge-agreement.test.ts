import { assert, it } from '@effect/vitest'
import { agreement } from '../bench/judge-agreement/report.ts'

it('counts both directions of disagreement and keeps unanswered transcripts in the denominator', () => {
  assert.deepStrictEqual(agreement('fixture', new Map(Object.entries({ a: false, b: true, c: true, d: 'false', e: true, f: false, g: false }))), {
    model: 'fixture',
    agreed: 4,
    total: 8,
    missing: ['d', 'h'],
    falseDone: ['b'],
    falseNotDone: ['a'],
  })
})
