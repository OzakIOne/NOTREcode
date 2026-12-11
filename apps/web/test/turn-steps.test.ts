import { assert, describe, it } from '@effect/vitest'
import type { AgentEvent } from '@maocode/agent-loop/contracts'
import type { RunEvent } from '@maocode/runs/contracts'
import { Effect, Stream } from 'effect'
import { TurnSteps } from '../src/web/shell/turn-steps.ts'

/**
 * The turns a plugin's thread list follows (`@maocode/web-plugin/page-sources`): the shell reduces `agent.events` to what a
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
  it('refreshes the list when a turn starts or finishes, not on every step', () => {
    assert.isTrue(TurnSteps.ofEvent(event('StepStarted', 1)).refresh, 'a new thread is listed while its first turn runs')
    assert.isFalse(TurnSteps.ofEvent(event('StepStarted', 2)).refresh)
    assert.isTrue(TurnSteps.ofEvent(event('TurnFinished', 3)).refresh)
    assert.isFalse(TurnSteps.ofEvent(event('TextDelta', 1)).refresh)
  })

  it('says what the row is doing: running, waiting on a person, or idle once the turn ended', () => {
    assert.deepStrictEqual(TurnSteps.ofEvent(event('TextDelta', 2)), { threadId: 'thread-1', state: 'running', refresh: false })
    assert.strictEqual(TurnSteps.ofEvent(event('ApprovalNeeded', 2)).state, 'waiting')
    assert.isNull(TurnSteps.ofEvent(event('TurnFinished', 2)).state)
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
      refresh: false,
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
      { threadId: 'thread-1', state: 'running', refresh: false },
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
      assert.deepStrictEqual(TurnSteps.ofLifecycle(ended(state), threadOf), { threadId: 'thread-1', state: null, refresh: true }, state)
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
      assert.deepStrictEqual(Array.from(steps), [
        { threadId: 'thread-asked', state: 'running', refresh: false },
        { threadId: 'thread-asked', state: null, refresh: true },
      ])
      assert.deepStrictEqual(looked, ['run-asked'], 'one lookup, and none for a change that moves no row')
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

  // Council round 5 (codex-ask13): the sidebar kept "Needs you" until the run's driver heard the answer, while the
  // header had already moved on.
  it.effect('a question this page answered moves its row at once, before the run says so', () =>
    Effect.gen(function* () {
      const steps = yield* TurnSteps.answeredHere.pipe(
        // The answer may land before the list listens: it repeats until the first step arrives.
        Stream.merge(Stream.fromEffectRepeat(Effect.sync(() => TurnSteps.answered('thread-1'))).pipe(Stream.drain)),
        Stream.take(1),
        Stream.runCollect,
      )
      assert.deepStrictEqual(Array.from(steps), [{ threadId: 'thread-1', state: 'running', refresh: false }])
    }),
  )
})
