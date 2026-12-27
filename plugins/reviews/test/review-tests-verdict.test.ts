import { assert, describe, it } from '@effect/vitest'
import { testsOf } from '../src/test-verdict.ts'

const run = (command: string, exitCode: number | null, isTest = true) => ({ command, exitCode, isTest })

describe('the test verdict of a review', () => {
  it('claims nothing when no test ran', () => {
    assert.deepStrictEqual(testsOf([run('ls', 0, false)]), { count: 0, passed: null })
  })

  it('judges each command by its last run', () => {
    assert.deepStrictEqual(testsOf([run('vitest a', 1), run('vitest a', 0)]), { count: 1, passed: true })
    assert.deepStrictEqual(testsOf([run('vitest a', 0), run('vitest b', 1)]), { count: 2, passed: false })
  })

  it('says unknown when an exit code is unknown, and red when another one failed', () => {
    assert.deepStrictEqual(testsOf([run('vitest a', 0), run('vitest b', null)]), { count: 2, passed: null })
    assert.deepStrictEqual(testsOf([run('vitest a', 1), run('vitest b', null)]), { count: 2, passed: false })
  })
})
