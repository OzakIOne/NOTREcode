import { assert, describe, it } from '@effect/vitest'
import { Feed } from '../src/feed.ts'

/** The run one installation reports in its feed row: what a teammate's row reads about the turn of a shared thread. */
describe('the run a feed reports for one of its own threads', () => {
  // Work item eh5trvqk: a teammate's row says what this installation's own row says about the same turn.
  it('names the trust a held turn waits for, and nothing when another setting or no hold is the reason', () => {
    assert.deepStrictEqual(Feed.runOf({ runId: 'run-1', state: 'queued', held: { untrusted: true } }), {
      id: 'run-1',
      status: 'queued',
      heldUntrusted: true,
    })
    // A hold nobody has to trust away keeps the run's own words on the teammate's row.
    assert.deepStrictEqual(Feed.runOf({ runId: 'run-2', state: 'queued', held: { untrusted: false } }), { id: 'run-2', status: 'queued' })
    assert.deepStrictEqual(Feed.runOf({ runId: 'run-3', state: 'running' }), { id: 'run-3', status: 'running' })
  })
})
