import { assert, describe, it } from '@effect/vitest'
import { openThread, ThreadTurns, ThreadViewMessage, type ThreadViewModel, ThreadViewPart } from '../src/web/shell/thread/thread-view-part.ts'

/**
 * Daily-drive P1: after a `mao serve` restart (or a reload, which forgets the page's own picks) a Codex thread's next send
 * ran the installation default. The composer reopens a thread on the agent and model its last run recorded.
 */

const send = (model: ThreadViewModel, message: ThreadViewMessage) => ThreadViewPart.update(model, message).model

const context = ThreadViewMessage.ReceivedContext({ me: 'sam', agentId: 'builder', model: 'scripted/default', agents: { builder: 'Builder' }, profiles: [] })

describe('the composer after a restart', () => {
  it('reopens a thread on the agent and model of its last run, not the installation default', () => {
    const opened = send(openThread(ThreadViewPart.init().model, 't1', 'Fix', undefined), context)
    const reopened = send(opened, ThreadViewMessage.ReceivedLastRun({ runId: 'r1', active: false, agent: 'codex', model: 'gpt-6.2-sol' }))
    assert.deepStrictEqual(reopened.agent, { id: 'codex', model: 'gpt-6.2-sol' })
  })

  it("keeps a pick made on this page over the last run's agent", () => {
    const picked = openThread(ThreadViewPart.init().model, 't1', 'Fix', { id: 'claude-code', model: 'claude-opus-5-5' })
    const reopened = send(send(picked, context), ThreadViewMessage.ReceivedLastRun({ runId: 'r1', active: false, agent: 'codex', model: 'gpt-6.2-sol' }))
    assert.deepStrictEqual(reopened.agent, { id: 'claude-code', model: 'claude-opus-5-5' })
  })

  it('a last run that names no agent leaves the default', () => {
    const opened = send(openThread(ThreadViewPart.init().model, 't1', 'Fix', undefined), context)
    const reopened = send(opened, ThreadViewMessage.ReceivedLastRun({ runId: 'r1', active: false, agent: '', model: '' }))
    assert.deepStrictEqual(reopened.agent, { id: 'builder', model: 'scripted/default' })
  })
})

// Owner 2026-12-12: with only background subagents at work, a run waiting on them read as "Working · Thinking".
describe("the thread's latest turn", () => {
  it('is the newest run that names an agent: a run waiting on background work is no turn', () => {
    const waiting = { runId: 'background-k-12', state: 'waiting' }
    const turn = { runId: 'turn-1', state: 'completed', agent: { id: 'claude-code', model: 'opus' } }
    assert.strictEqual(ThreadTurns.latest([waiting, turn])?.runId, 'turn-1')
    assert.isUndefined(ThreadTurns.latest([waiting]))
  })
})
