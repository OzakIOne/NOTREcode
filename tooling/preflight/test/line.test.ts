import { assert, describe, it } from '@effect/vitest'
import type { StepOutcome } from '../../lint-all/main.ts'
import { LineVerdict } from '../line.ts'
import { QuickPreflight } from '../quick.ts'

const outcome = (name: string, code = 0, stdout = ''): StepOutcome => ({ name, code, millis: 10, stdout, stderr: '' })
const rules = outcome('rules', 0, ' Test Files  40 passed (40)\n      Tests  310 passed (310)\n')
const verdict = (...outcomes: ReadonlyArray<StepOutcome>) => QuickPreflight.verdictOf({ outcomes: [rules, ...outcomes], millis: 5, host: 'fleet-a' })
const crash = 'fmt: crashed on fleet-a (exit 139), not checked: run it again on another host'

describe('the check of a pushed line', () => {
  it('is "not checked" for a step that crashed, never red and never green, and is not kept', () => {
    const line = verdict(outcome('typecheck'), outcome('fmt', 139))
    assert.deepStrictEqual(LineVerdict.settle({ line }), { reds: [], crashes: [crash], mains: [], compared: true, code: 2 })
    assert.isFalse(LineVerdict.reusable(line))
  })

  it('stays red for its own red beside a crash, and asks main only about that red', () => {
    const line = verdict(outcome('oxlint', 1), outcome('fmt', 139))
    assert.deepStrictEqual(LineVerdict.redsOf(line).found, ['oxlint'])
    assert.deepStrictEqual(LineVerdict.settle({ line, main: verdict(outcome('oxlint')) }), {
      reds: ['oxlint'],
      crashes: [crash],
      mains: [],
      compared: true,
      code: 1,
    })
  })

  it('does not pass a crash because the other red is main’s', () => {
    const settled = LineVerdict.settle({ line: verdict(outcome('oxlint', 1), outcome('fmt', 139)), main: verdict(outcome('oxlint', 1)) })
    assert.deepStrictEqual([settled.reds, settled.mains, settled.code], [[], ['oxlint'], 2])
  })

  it('keeps the red and says main could not be compared when main’s own check crashed or gave no answer', () => {
    const line = verdict(outcome('oxlint', 1))
    for (const main of [verdict(outcome('oxlint', 134)), undefined]) {
      const settled = LineVerdict.settle({ line, main })
      assert.deepStrictEqual([settled.reds, settled.compared, settled.code], [['oxlint'], false, 1])
    }
  })

  it('is green, and kept, when every step ended well', () => {
    const line = verdict(outcome('typecheck'), outcome('fmt'))
    assert.strictEqual(LineVerdict.settle({ line }).code, 0)
    assert.isTrue(LineVerdict.reusable(line))
  })
})
