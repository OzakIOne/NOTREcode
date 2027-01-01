import { assert, describe, it } from '@effect/vitest'
import { judgePersonGuards } from '../person-guard-verdict.ts'
import { personGuards } from '../rules/person-guards.ts'

const scan = (text: string, path = 'plugins/x/src/plugin.ts') => (personGuards.reads(path) ? personGuards.scan({ path, text }) : 'not read')

describe('person guards', () => {
  it('counts the hand-written person checks of a source file, not their import, a comment or the gate itself', () => {
    assert.strictEqual(scan(`import { callerIsPerson } from '@notrecode/kernel/invocation'\nif (!(yield* callerIsPerson)) return no`), 1)
    assert.strictEqual(scan(`const a = Participants.actsAsPerson(p) && (yield* callerIsPerson)`), 2)
    assert.strictEqual(scan(`// callerIsPerson once guarded this\n * and actsAsPerson too`), undefined)
    assert.strictEqual(scan(`yield* callerIsPerson`, 'packages/runtime-contracts/src/person-only.ts'), 'not read')
    assert.strictEqual(scan(`yield* callerIsPerson`, 'packages/kernel/src/kernel.ts'), 'not read')
    assert.strictEqual(scan(`yield* callerIsPerson`, 'plugins/x/test/a.test.ts'), 'not read')
  })

  it('refuses a new file and a higher count, and asks to lower a count that went down', () => {
    const allowed = new Map([['plugins/a/src/a.ts', 2]])
    const judged = (found: ReadonlyMap<string, number>) => judgePersonGuards(found, allowed).map(offense => offense.message.split(' (', 1)[0]?.split(':', 1)[0])
    assert.deepStrictEqual(judged(new Map([['plugins/a/src/a.ts', 2]])), [])
    assert.deepStrictEqual(
      judged(
        new Map([
          ['plugins/a/src/a.ts', 3],
          ['plugins/b/src/b.ts', 1],
        ]),
      ),
      ['plugins/a/src/a.ts checks by hand whether a person calls', 'plugins/b/src/b.ts checks by hand whether a person calls'],
    )
    assert.include(judgePersonGuards(new Map([['plugins/a/src/a.ts', 1]]), allowed)[0]?.message, 'lower its count')
  })
})
