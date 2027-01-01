import { assert, describe, it } from '@effect/vitest'
import { Option } from 'effect'
import { regatingNote } from '../src/landing-lane.ts'
import { pullRequestOfSubject } from '../src/landing-push.ts'

describe('a main that moved by a GitHub merge', () => {
  it('reads the pull request a squash merge names at the end of the head of main', () => {
    assert.deepStrictEqual(pullRequestOfSubject('fix(threads): the message box keeps every button inside at any width (#159)'), Option.some(159))
    assert.deepStrictEqual(pullRequestOfSubject('fix(threads): a lane pushed a commit without a tail'), Option.none())
  })

  it('names the pull request in the ledger row of the batch gated again', () => {
    assert.strictEqual(regatingNote(2, Option.some(159)), 're-gating on new main (lane 2, main moved by a GitHub merge of pull request #159)')
  })

  it('keeps the words of another lane push when the head of main has no pull request', () => {
    assert.strictEqual(regatingNote(2, Option.none()), 're-gating on new main (lane 2, the other lane pushed first)')
  })
})
