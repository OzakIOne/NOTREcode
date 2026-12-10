import { assert, describe, it } from '@effect/vitest'
import { foldRecap, type TurnRow } from '@maocode/catch-up/fold'
import type { Message, MessagePart } from '@maocode/threads/contracts'

/**
 * The recap after a reader's place: only what someone else posted after it counts, the turns are told apart by their
 * step stamps, and the newest of those turns says how it ended.
 */

const me = 'person-1'
const agent = 'agent-1'

const message = (seq: number, author: string, parts: ReadonlyArray<MessagePart>): Message => ({
  id: `m${String(seq)}`,
  thread: 't1',
  seq,
  parts,
  author: { id: author, kind: author === me ? 'human' : 'agent', installation: null },
  onBehalfOf: null,
  correlationId: `c${String(seq)}`,
  at: seq * 1_000,
})

const step = (runId: string): MessagePart => ({ _tag: 'Extension', kind: 'agent.step', data: { runId, step: 1 } })
const call = (callId: string): MessagePart => ({ _tag: 'ToolCall', callId, tool: 'fs.edit', input: { path: 'a.ts' } })
const text = (value: string): MessagePart => ({ _tag: 'Text', text: value })

const turn = (runId: string, state: string, startedAt: number, edited: ReadonlyArray<string>): TurnRow => ({ runId, state, startedAt, counts: { edited } })

const messages = [
  message(1, me, [text('Start')]),
  message(2, agent, [step('r1'), text('Read before you left.')]),
  message(3, me, [text('Go on')]),
  message(4, agent, [step('r2'), call('c1'), call('c2')]),
  message(5, agent, [step('r2'), text('\n  Edited two files.\nDetails follow.')]),
  message(6, me, [text('And tests?')]),
  message(7, agent, [step('r3'), call('c3')]),
  message(8, agent, [step('r3'), text('Tests fail on CI.')]),
]

const turns = [turn('r1', 'completed', 2_000, ['old.ts']), turn('r2', 'completed', 4_000, ['a.ts', 'b.ts']), turn('r3', 'failed', 7_000, ['b.ts', 'c.ts'])]

describe('catch-up recap fold', () => {
  it('counts only what others posted after the place, and the newest turn says how it ended', () => {
    const recap = foldRecap({ threadId: 't1', after: 3, me, messages, turns })
    assert.deepStrictEqual(recap, {
      threadId: 't1',
      after: 3,
      messages: 4,
      turns: 2,
      toolCalls: 3,
      changedFiles: ['a.ts', 'b.ts', 'c.ts'],
      status: 'failed',
      runId: 'r3',
      subagentsRunning: 0,
      lastAnswer: 'Tests fail on CI.',
      since: 4_000,
      complete: true,
    })
  })

  it('takes the first non-empty line of the last answer, and a turn parked on a person needs you', () => {
    const waiting = [turn('r2', 'waitingApproval', 4_000, [])]
    const recap = foldRecap({ threadId: 't1', after: 3, me, messages: messages.slice(0, 5), turns: waiting })
    assert.strictEqual(recap.lastAnswer, 'Edited two files.')
    assert.strictEqual(recap.status, 'needs-you')
  })

  it('is empty once the place is at the end, and knows no status without the agent loop', () => {
    const read = foldRecap({ threadId: 't1', after: 8, me, messages, turns })
    assert.deepStrictEqual([read.messages, read.turns, read.toolCalls, read.since, read.lastAnswer], [0, 0, 0, null, ''])
    const blind = foldRecap({ threadId: 't1', after: 3, me, messages, turns: [] })
    assert.deepStrictEqual([blind.turns, blind.status, blind.changedFiles], [2, 'unknown', []])
  })

  it("an unstamped message (a trigger's report of the subagents) is not the last answer", () => {
    const report = message(9, 'delegation:t1', [text('Subagent results (3 reported):'), { _tag: 'Extension', kind: 'delegation.results', data: {} }])
    const recap = foldRecap({ threadId: 't1', after: 3, me, messages: [...messages, report], turns })
    assert.strictEqual(recap.lastAnswer, 'Tests fail on CI.')
  })
})
