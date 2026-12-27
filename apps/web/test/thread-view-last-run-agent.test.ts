import { assert, describe, it } from '@effect/vitest'
import { openThread, ThreadTurns, ThreadViewMessage, type ThreadViewModel, ThreadViewPart } from '@notrecode/threads/web/thread-view-part'

/**
 * Daily-drive P1: after a `notre serve` restart (or a reload, which forgets the page's own picks) a Codex thread's next send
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
  it('is the newest run that is not a wait on background work', () => {
    const waiting = { runId: 'background-k-12', kind: 'agent.external.claude-code.background', state: 'waiting' }
    const turn = { runId: 'turn-1', kind: 'agent.external.claude-code', state: 'completed' }
    assert.strictEqual(ThreadTurns.latest([waiting, turn])?.runId, 'turn-1')
    assert.isUndefined(ThreadTurns.latest([waiting]))
  })
})

// A phone drew the Status button as in an idle thread, then folded it into ⋯ once the last run answered: a press in between was lost.
describe('whether a turn runs', () => {
  const opened = openThread(ThreadViewPart.init().model, 't1', 'Fix', undefined)
  const answered = (active: boolean) => send(opened, ThreadViewMessage.ReceivedLastRun({ runId: 'r1', active, agent: '', model: '' }))

  it('is unknown until the last run is read, or the read fails', () => {
    assert.isFalse(opened.turnKnown)
    assert.isTrue(answered(false).turnKnown)
    assert.deepInclude(answered(true), { turnKnown: true, busy: true })
    assert.isTrue(send(opened, ThreadViewMessage.Failed({ message: 'offline' })).turnKnown)
  })

  it('is known for a thread the server does not have: none runs, and nothing kept of it stays', () => {
    const none = ThreadViewMessage.FoundNoThread({ threadId: 't1' })
    for (const before of [opened, answered(true)]) assert.deepInclude(send(before, none), { missing: true, turnKnown: true, busy: false, messages: [] })
    assert.isFalse(send(opened, ThreadViewMessage.FoundNoThread({ threadId: 't2' })).missing, 'an answer about another thread changes nothing')
  })

  it('stays known when an idle thread is shown again, and is asked again for a running or another one', () => {
    assert.isTrue(openThread(answered(false), 't1', 'Fix', undefined).turnKnown)
    assert.isFalse(openThread(answered(true), 't1', 'Fix', undefined).turnKnown)
    assert.isFalse(openThread(answered(false), 't2', 'Other', undefined).turnKnown)
  })
})
