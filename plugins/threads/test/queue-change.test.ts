import { assert, describe, it } from '@effect/vitest'
import { queueVersion } from '../src/ui/queue-change.ts'

describe('queue refreshes', () => {
  const view = { queued: 0, busy: true, runId: 'turn-1' }

  it('keeps the subscription through approval and the return to work', () => {
    const keys = ['running', 'waitingApproval', 'running'].map(state => queueVersion(view, 0, state))
    assert.strictEqual(new Set(keys).size, 1)
  })

  it('reads again for holds, edits, deliveries and turn boundaries', () => {
    const running = queueVersion(view, 0, 'running')
    for (const state of ['queued', 'waiting', 'paused', 'failed', 'cancelled', 'completed']) {
      assert.notStrictEqual(queueVersion(view, 0, state), running)
    }
    assert.notStrictEqual(queueVersion(view, 1, 'running'), running)
    assert.notStrictEqual(queueVersion({ ...view, queued: 1 }, 0, 'running'), running)
    assert.notStrictEqual(queueVersion({ ...view, runId: 'turn-2' }, 0, 'running'), running)
    const idle = { ...view, busy: false }
    assert.notStrictEqual(queueVersion(idle, 0, 'completed'), running)
    assert.strictEqual(queueVersion(idle, 0, 'running'), queueVersion(idle, 0, 'completed'))
  })
})
