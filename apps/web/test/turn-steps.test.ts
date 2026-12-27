import { assert, describe, it } from '@effect/vitest'
import type { AgentEvent } from '@notrecode/agent-loop/contracts'
import type { RunEvent } from '@notrecode/runs/contracts'
import { Effect, Stream } from 'effect'
import { TurnSteps } from '../src/web/shell/turn-steps.ts'

/**
 * The turns a plugin's thread list follows (`@notrecode/web-plugin/page-sources`): the shell reduces `agent.events` to what a
 * row needs, so the threads plugin reads no agent contract (agent-loop depends on threads).
 */
const event = (tag: 'StepStarted' | 'TurnFinished' | 'TextDelta' | 'ApprovalNeeded', step: number): AgentEvent =>
  tag === 'TextDelta'
    ? { _tag: 'TextDelta', runId: 'run-1', threadId: 'thread-1', step, delta: 'x' }
    : tag === 'StepStarted'
      ? { _tag: 'StepStarted', runId: 'run-1', threadId: 'thread-1', step }
      : tag === 'ApprovalNeeded'
        ? { _tag: 'ApprovalNeeded', runId: 'run-1', threadId: 'thread-1', step, callId: 'c1', reason: 'Write a file' }
        : { _tag: 'TurnFinished', runId: 'run-1', threadId: 'thread-1', step, stopReason: 'stop' }

describe('a turn step as the thread list reads it', () => {
  it('says what the row is doing: running, waiting on a person, or idle once the turn ended', () => {
    assert.deepStrictEqual(TurnSteps.ofEvent(event('TextDelta', 2)), { threadId: 'thread-1', state: 'running' })
    assert.strictEqual(TurnSteps.ofEvent(event('ApprovalNeeded', 2)).state, 'waiting')
    assert.isNull(TurnSteps.ofEvent(event('TurnFinished', 2)).state)
  })

  it('a fleet stop clears Running without a local run lifecycle', () => {
    const threadId = 'server:b/thread-1'
    const step = TurnSteps.ofEvent({
      _tag: 'Interrupted',
      runId: 'server:b/run-1',
      threadId,
      step: 0,
      state: 'cancelled',
      by: { id: 'web-dev', as: 'person' },
      reason: null,
    })
    assert.deepStrictEqual(step, { threadId, state: null })
  })

  // M6 leftover: the decision is in the run's lifecycle the moment it is made; the turn's next step can be a long tool away.
  it('stops waiting as soon as the approval is answered, by anyone', () => {
    const lifecycle = (state: 'running' | 'waitingApproval', answered?: { readonly kind: 'approve' | 'reject'; readonly by: string }): RunEvent => ({
      cursor: 7,
      runId: 'run-1',
      at: 0,
      event:
        answered === undefined
          ? { _tag: 'Lifecycle', state, reason: null, pendingApproval: null }
          : { _tag: 'Lifecycle', state, reason: null, pendingApproval: null, answered },
    })
    const threadOf = (runId: string) => (runId === 'run-1' ? 'thread-1' : undefined)
    assert.deepStrictEqual(TurnSteps.ofLifecycle(lifecycle('running', { kind: 'approve', by: 'bea' }), threadOf), {
      threadId: 'thread-1',
      state: 'running',
    })
    assert.deepStrictEqual(TurnSteps.ofLifecycle(lifecycle('running', { kind: 'reject', by: 'bea' }), threadOf)?.state, 'running')
    assert.isUndefined(TurnSteps.ofLifecycle(lifecycle('running'), threadOf), 'a lifecycle change nobody answered is the turn’s own')
    assert.isUndefined(
      TurnSteps.ofLifecycle({ ...lifecycle('running', { kind: 'approve', by: 'bea' }), runId: 'run-2' }, threadOf),
      'a run no turn on this page named',
    )
  })

  // Owner 2026-12-11: a CLI session still running background tasks after its turn read as idle.
  it('reads a run parked on work that goes on as working', () => {
    const waiting: RunEvent = {
      cursor: 8,
      runId: 'background-1',
      at: 0,
      event: { _tag: 'Lifecycle', state: 'waiting', reason: null, pendingApproval: null },
    }
    assert.deepStrictEqual(
      TurnSteps.ofLifecycle(waiting, () => 'thread-1'),
      { threadId: 'thread-1', state: 'running' },
    )
  })

  // Daily-drive: a stopped turn kept reading "Thinking", and an external turn (which published no TurnFinished) "running",
  // until a reload. A run that ends says so in its lifecycle whatever its runtime published.
  it('a run that ends without a TurnFinished (stopped, failed, an external CLI) leaves its row idle and reads the facts again', () => {
    const ended = (state: 'cancelled' | 'failed' | 'completed'): RunEvent => ({
      cursor: 9,
      runId: 'run-1',
      at: 0,
      event: { _tag: 'Lifecycle', state, reason: state === 'cancelled' ? 'stopped' : null, pendingApproval: null },
    })
    const threadOf = (runId: string) => (runId === 'run-1' ? 'thread-1' : undefined)
    for (const state of ['cancelled', 'failed', 'completed'] as const)
      assert.deepStrictEqual(TurnSteps.ofLifecycle(ended(state), threadOf), { threadId: 'thread-1', state: null }, state)
  })
})

describe('the rows the runs’ lifecycle moves', () => {
  const answered: RunEvent = {
    cursor: 3,
    runId: 'run-asked',
    at: 0,
    event: { _tag: 'Lifecycle', state: 'running', reason: null, pendingApproval: null, answered: { kind: 'approve', by: 'bea' } },
  }
  const progressed: RunEvent = { ...answered, cursor: 4, event: { _tag: 'Lifecycle', state: 'running', reason: null, pendingApproval: null } }
  const ended: RunEvent = { ...answered, cursor: 5, event: { _tag: 'Lifecycle', state: 'completed', reason: null, pendingApproval: null } }

  // Codex-ask12: a question answered on a page opened after the run parked left the thread under "Needs you".
  it.effect('a run this page saw no turn step of is looked up once, and its answer moves its row', () =>
    Effect.gen(function* () {
      const looked: Array<string> = []
      const steps = yield* TurnSteps.ofLifecycles({
        entries: Stream.make(progressed, answered, ended),
        threads: new Map(),
        threadOf: runId => Effect.sync(() => (looked.push(runId), 'thread-asked')),
      }).pipe(Stream.runCollect)
      assert.deepStrictEqual(
        Array.from(steps, entry => entry.step),
        [
          { threadId: 'thread-asked', state: 'running' },
          { threadId: 'thread-asked', state: null },
        ],
      )
      assert.deepStrictEqual(looked, ['run-asked'], 'one lookup, and none for a change that moves no row')
    }),
  )

  it.effect('a run held back for its project clears its row’s live step, and so does the next change that ends the hold', () =>
    Effect.gen(function* () {
      const held: RunEvent = {
        ...progressed,
        event: {
          _tag: 'Lifecycle',
          state: 'running',
          reason: 'waits',
          pendingApproval: null,
          held: { needsYou: true, why: 'w', command: 'c', project: null, untrusted: false },
        },
      }
      const steps = yield* TurnSteps.ofLifecycles({
        entries: Stream.make(held, progressed, progressed),
        threads: new Map(),
        threadOf: () => Effect.succeed('thread-held'),
      }).pipe(Stream.runCollect)
      assert.deepStrictEqual(
        Array.from(steps, entry => entry.step),
        [
          { threadId: 'thread-held', state: null },
          { threadId: 'thread-held', state: null },
        ],
      )
    }),
  )

  // Owner 2026-12-20: a lead whose background task ended mid-turn dropped to Idle, then back to Active at its next step.
  it.effect('a run that ends leaves its row working while another run on that thread moved it since', () =>
    Effect.gen(function* () {
      const steps = yield* TurnSteps.held(
        Stream.make(
          { runId: 'background-1', step: { threadId: 'lead', state: 'running' } },
          { runId: 'turn-1', step: { threadId: 'lead', state: 'running' } },
          { runId: 'background-1', step: { threadId: 'lead', state: null } },
          { runId: 'turn-1', step: { threadId: 'lead', state: null } },
          { runId: 'background-2', step: { threadId: 'other', state: null } },
        ),
      ).pipe(Stream.runCollect)
      assert.deepStrictEqual(Array.from(steps), [
        { threadId: 'lead', state: 'running' },
        { threadId: 'lead', state: 'running' },
        { threadId: 'lead', state: null },
        { threadId: 'other', state: null },
      ])
    }),
  )

  // 2026-12-25: a paired server's turn that ended while the connection was lost left its row on Working until a reload.
  it.effect('lets every held row go once the connection is back, and holds the next turn again', () =>
    Effect.gen(function* () {
      const running = (runId: string, threadId: string) => ({ runId, step: { threadId, state: 'running' as const } })
      const steps = yield* TurnSteps.held(
        Stream.make(running('r1', 'server:vps/t1'), running('r2', 'mine'), TurnSteps.returned, running('r2', 'mine'), TurnSteps.returned),
      ).pipe(Stream.runCollect)
      assert.deepStrictEqual(Array.from(steps), [
        { threadId: 'server:vps/t1', state: 'running' },
        { threadId: 'mine', state: 'running' },
        { threadId: 'server:vps/t1', state: null },
        { threadId: 'mine', state: null },
        { threadId: 'mine', state: 'running' },
        { threadId: 'mine', state: null },
      ])
    }),
  )

  // 2026-12-26: an agent that waited for a yes on the owner's Chrome stayed under Working on an open page.
  it.effect('a row waits while a plugin’s question holds its turn, whatever its tools still say, and reads the facts again after', () =>
    Effect.gen(function* () {
      const running = { runId: 'turn-1', step: { threadId: 'chrome', state: 'running' as const } }
      const steps = yield* TurnSteps.held(
        Stream.make(running, { threadId: 'chrome', waits: true }, running, { threadId: 'chrome', waits: false }, running, {
          runId: 'turn-1',
          step: { threadId: 'chrome', state: null },
        }),
      ).pipe(Stream.runCollect)
      assert.deepStrictEqual(
        Array.from(steps, step => step.state),
        ['running', 'waiting', null, 'running', null],
      )
    }),
  )

  it.effect('a run on no thread moves nothing', () =>
    Effect.gen(function* () {
      const steps = yield* TurnSteps.ofLifecycles({ entries: Stream.make(answered), threads: new Map(), threadOf: () => Effect.succeed(null) }).pipe(
        Stream.runCollect,
      )
      assert.strictEqual(Array.from(steps).length, 0)
    }),
  )
})
