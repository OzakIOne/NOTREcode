import { assert, describe, it } from '@effect/vitest'
import { ThreadPullRequest } from '../src/ui/thread-pr-chip.ts'

/** Owner 2026-12-12: the thread header names its pull request, as GitHub's `#412` chip does. */
const pr = (number: number, state: 'open' | 'closed') => ({
  number,
  title: `PR ${String(number)}`,
  url: `https://github.com/o/r/pull/${String(number)}`,
  state,
  head: 'b',
  base: 'main',
})

describe('the pull request a thread header names', () => {
  it('is the open one, else the newest', () => {
    assert.strictEqual(ThreadPullRequest.of([pr(3, 'closed'), pr(5, 'open'), pr(7, 'closed')])?.number, 5)
    assert.strictEqual(ThreadPullRequest.of([pr(3, 'closed'), pr(7, 'closed')])?.number, 7)
    assert.isNull(ThreadPullRequest.of([]))
  })
})
