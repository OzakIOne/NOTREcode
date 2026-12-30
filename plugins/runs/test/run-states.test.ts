import { assert, describe, it } from '@effect/vitest'
import { Effect, Option, Stream } from 'effect'
import { RunState, RunStates, type RunEvent } from '../src/contracts.ts'

const lifecycle = (cursor: number, state: RunState): RunEvent => ({
  cursor,
  runId: 'r1',
  at: cursor,
  event: { _tag: 'Lifecycle', state, reason: null, pendingApproval: null },
})

describe('run states', () => {
  it('maps run snapshots and live states to the same activity', () => {
    for (const [state, held, activity, background] of [
      ['running', false, 'working'],
      ['waiting', false, 'working'], // Background jobs and timers still work.
      ['waiting', false, 'waiting', true],
      ['running', false, null, true],
      ['running', true, 'waiting'],
      ['queued', true, 'waiting'],
      ['queued', false, 'waiting'],
      ['paused', false, 'waiting'],
      ['waitingApproval', false, 'waiting'],
      ['completed', false, null],
      ['failed', false, null],
      ['cancelled', false, null],
    ] as const) {
      assert.strictEqual(RunStates.activity(state, held, background), activity, state)
    }
  })

  it('classifies every state: terminal is a subset of resting, an active run is in neither', () => {
    for (const state of RunState.literals) {
      if (RunStates.isTerminal(state)) assert.isTrue(RunStates.isResting(state), `${state} is terminal but not resting`)
    }
    assert.deepStrictEqual([...RunStates.terminal], ['completed', 'failed', 'cancelled'])
    assert.deepStrictEqual([...RunStates.resting], ['waitingApproval', 'waiting', 'paused', 'completed', 'failed', 'cancelled'])
    for (const state of ['queued', 'running'] as const) {
      assert.isFalse(RunStates.isResting(state))
      assert.isFalse(RunStates.isTerminal(state))
    }
    assert.isFalse(RunStates.isTerminal('superseded'))
  })

  it.effect('untilResting answers the first entry where the run rests', () =>
    Effect.gen(function* () {
      const rested = yield* RunStates.untilResting(Stream.make(lifecycle(1, 'running'), lifecycle(2, 'waitingApproval'), lifecycle(3, 'completed')))
      assert.deepStrictEqual(
        Option.map(rested, entry => entry.cursor),
        Option.some(2),
      )
      const never = yield* RunStates.untilResting(Stream.make(lifecycle(1, 'queued'), lifecycle(2, 'running')))
      assert.isTrue(Option.isNone(never))
    }),
  )
})
