import { assert, describe, it } from '@effect/vitest'
import { type KernelShape, withInvocation } from '@notrecode/kernel'
import { human } from '@notrecode/kernel-test/invocation'
import { Effect, Stream } from 'effect'
import { RunStates, runsApprove, runsReject, runsStart, runsWatch } from '../src/index.ts'
import { platform, restart, scratch } from './fixtures.ts'

/** `deploy` parks the fixture run on an approval, so an answer lands on a parked run at once. */
const parked = (file: string, runId: string) => ({ kind: 'fixture.lines', input: { path: file, lines: ['deploy'] }, runId })

/** Every `answered` the run's lifecycle events carry, in journal order, up to its end. */
const answers = (kernel: KernelShape, runId: string) =>
  kernel.stream(runsWatch, { runId }).pipe(
    Stream.takeUntil(entry => entry.event._tag === 'Lifecycle' && RunStates.isTerminal(entry.event.state)),
    Stream.runCollect,
    Effect.map(entries => entries.flatMap(entry => (entry.event._tag === 'Lifecycle' && entry.event.answered !== undefined ? [entry.event.answered] : []))),
  )

/**
 * Multiplayer M5 (research/multiplayer-web-2026-12-06.md): everyone watching a run reads who answered its approval,
 * not only the person who lost the race. The lifecycle event the answer causes names the kind and the participant.
 */
describe('who answered a run’s approval', () => {
  it.effect('the lifecycle event an approval or a rejection causes names who answered it', () =>
    Effect.gen(function* () {
      const { db, file } = yield* scratch
      yield* restart({
        db,
        plugins: [],
        use: session =>
          Effect.gen(function* () {
            yield* session.kernel.invoke(runsStart, parked(file, 'approved'))
            yield* session.kernel.invoke(runsApprove, { runId: 'approved' }).pipe(withInvocation(human('bea')))
            assert.deepStrictEqual(yield* answers(session.kernel, 'approved'), [{ kind: 'approve', by: 'bea' }])

            yield* session.kernel.invoke(runsStart, parked(file, 'rejected'))
            yield* session.kernel.invoke(runsReject, { runId: 'rejected', reason: 'not now' }).pipe(withInvocation(human('cy')))
            assert.deepStrictEqual(yield* answers(session.kernel, 'rejected'), [{ kind: 'reject', by: 'cy' }])
          }),
      })
    }).pipe(Effect.provide(platform)),
  )
})
