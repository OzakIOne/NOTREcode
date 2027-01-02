import { assert, describe, it } from '@effect/vitest'
import type { Participant } from '@notrecode/kernel/invocation'
import type { RunSummary } from '@notrecode/runs/contracts'
import type { Message } from '@notrecode/threads/contracts'
import { onlyPersonWrote, postedBy } from '../src/own-turn.ts'

/** The owner, who started the turn; the thread's own agent writes as `agent:claude-code`. */
const owner: Participant = { id: 'local', kind: 'human' }
const agent: Participant = { id: 'claude-code', kind: 'agent' }

// SAFETY: the reads under test name only `runId`, `createdAt` and `state`-free fields; the rest of a run is not read here.
const run = (runId: string, createdAt: number, kind = 'agent.external.claude-code'): RunSummary => ({ runId, createdAt, kind }) as RunSummary

// SAFETY: the reads under test name only `id`, `seq`, `at`, `author`, `onBehalfOf` and `correlationId`; the rest of a message is not read here.
const message = (seq: number, author: { id: string; kind: string }, correlationId: string): Message =>
  ({ id: `m${seq}`, seq, at: seq * 10, author, onBehalfOf: null, correlationId }) as Message

/** Newest first, the order `messages.list` returns them in. */
const reading = (
  messages: ReadonlyArray<Message>,
  options: {
    readonly runs: ReadonlyArray<RunSummary>
    readonly turn: RunSummary
    readonly complete?: boolean
    readonly vouched?: (message: Message) => boolean
    readonly until?: number
  },
) =>
  onlyPersonWrote({
    messages,
    complete: options.complete ?? true,
    runs: options.runs,
    turn: options.turn,
    person: owner,
    vouched: options.vouched ?? (() => false),
    until: options.until,
  })

describe('the messages a run posted', () => {
  it('belong to the run by its id, or a key that starts with the id and a separator', () => {
    assert.isTrue(postedBy('run-1', 'run-1'))
    assert.isTrue(postedBy('run-1/step:3', 'run-1'))
    assert.isTrue(postedBy('run-1:cli-question:9', 'run-1'))
    assert.isFalse(postedBy('run-10', 'run-1'))
    assert.isFalse(postedBy('wake-run-1', 'run-1'))
  })
})

describe('whose words a turn reads', () => {
  const earlier = run('run-0', 100)
  const turn = run('run-1', 200)
  const runs = [earlier, turn]

  it('takes a helper’s brief for the person’s words only when that very message is vouched for', () => {
    const brief = message(1, { id: 'delegation:parent', kind: 'automation' }, 'delegate-1')
    const later = message(5, { id: 'delegation:parent', kind: 'automation' }, 'delegate-2')
    const messages = [message(4, agent, 'run-1'), brief]
    const vouchedBrief = (read: Message) => read.id === brief.id

    assert.isFalse(reading(messages, { runs, turn }))
    assert.isTrue(reading(messages, { runs, turn, vouched: vouchedBrief }))
    assert.isFalse(reading([later, ...messages], { runs, turn, vouched: vouchedBrief }), 'a later brief of the same writer is asked for itself')
    assert.isFalse(reading([message(5, { id: 'mail', kind: 'automation' }, 'mail-1'), ...messages], { runs, turn, vouched: vouchedBrief }))
  })

  it('reads only what was written by `until`: a run judged as it stood when it posted a brief', () => {
    const messages = [
      message(6, { id: 'mail', kind: 'automation' }, 'mail-1'),
      message(4, agent, 'run-1'),
      message(3, owner, 'send-b'),
      message(2, agent, 'run-0'),
    ]

    assert.isFalse(reading(messages, { runs, turn }))
    assert.isTrue(reading(messages, { runs, turn, until: 45 }))
  })

  it('is only the person when the turn reads nothing but its own messages', () => {
    const messages = [
      message(5, agent, 'run-1/step:2'),
      message(4, agent, 'run-1'),
      message(3, owner, 'send-b'),
      message(2, agent, 'run-0/step:1'),
      message(1, owner, 'send-a'),
    ]

    assert.isTrue(reading(messages, { runs, turn }))
  })

  it('is only the person when the owner wrote a message the turn reads', () => {
    const messages = [
      message(6, owner, 'mail-1'),
      message(5, agent, 'run-1/step:2'),
      message(4, agent, 'run-1'),
      message(2, agent, 'run-0/step:1'),
      message(1, owner, 'send-a'),
    ]

    assert.isTrue(reading(messages, { runs, turn }))
  })

  it('asks for a message of another thread’s agent with the same author id, after the turn began', () => {
    const otherThread = message(6, { id: 'claude-code', kind: 'agent' }, 'thread-b-run-7/step:1')
    const messages = [
      otherThread,
      message(5, agent, 'run-1/step:2'),
      message(4, agent, 'run-1'),
      message(2, agent, 'run-0/step:1'),
      message(1, owner, 'send-a'),
    ]

    assert.isFalse(reading(messages, { runs, turn }))
  })

  it('asks for a message of someone who acts for another person', () => {
    // SAFETY: as in `message`: only `onBehalfOf` and the author are read, and the message is otherwise the one above.
    const delegated = { ...message(6, owner, 'mail-1'), onBehalfOf: { id: 'guest', kind: 'human' } } as Message
    const messages = [delegated, message(4, agent, 'run-1'), message(2, agent, 'run-0/step:1'), message(1, owner, 'send-a')]

    assert.isFalse(reading(messages, { runs, turn }))
  })

  it('reads a command-line turn as the agent’s own when its messages carry the run id', () => {
    const cli = run('cli-run-1', 200, 'agent.external.codex')
    const messages = [
      message(4, agent, 'cli-run-1:cli-question:1'),
      message(3, agent, 'cli-run-1'),
      message(2, agent, 'run-0/step:1'),
      message(1, owner, 'send-a'),
    ]

    assert.isTrue(reading(messages, { runs: [earlier, cli], turn: cli }))
  })

  it('asks when the page does not reach the start point and no earlier own message is in it', () => {
    const messages = [message(9, owner, 'mail-1'), message(8, agent, 'run-1')]

    assert.isFalse(reading(messages, { runs, turn, complete: false }))
  })

  it('reads from the thread’s first message when no earlier run of the thread wrote', () => {
    const messages = [message(3, agent, 'run-1'), message(2, owner, 'mail-1'), message(1, owner, 'send-a')]

    assert.isTrue(reading(messages, { runs: [turn], turn }))
  })
})
