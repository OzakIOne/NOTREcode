import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Archive, Codec } from '@notrecode/replay'
import { Effect, Fiber, Stream } from 'effect'
import * as Terminal from 'effect/Terminal'
import { tuiReplay } from '../src/tui/player.ts'
import { startTuiRecording } from '../src/tui/recorder.ts'
import { tuiReplayOperations as tuiOperations, tuiReplayProjectors as projectors } from '../src/tui/scene.ts'
import { tuiLoop, loopFrame, runTui, makeFrames, makeTestTerminal, scratchHome, bootedConnection, loadedBoot } from '@notrecode/cli-plugin/testing/tui'

await loadedBoot()

/**
 * A message and ctrl+q in one batch: the loop applies both, the first forks a command and the second ends the session.
 * The command was asked for, so the recording must hold the call it makes, as the replay folds every command the update
 * returns and makes that call. Before the fix the command fiber had not started when quit closed the loop's scope, the
 * archive held the input but no call, and the replay stopped on an `extra` call the recording never had (the CI failure:
 * an inbox delivery and the quit key in one batch, `questions.list` missing).
 */
describe('a session that quits in the batch that asked for a command', () => {
  it.live('records the call the command made, so the replay folds the same session', () =>
    Effect.gen(function* () {
      const home = yield* scratchHome({
        plugins: { builtin: { 'agent-loop': { config: { agents: [{ id: 'default', tools: [], approvalMode: 'ask' }] } } } },
      })
      const live = yield* bootedConnection({
        home,
        project: null,
        capabilities: ['models', 'agent-loop'],
        scripted: [{ text: ['never shown'] }],
      })
      yield* Effect.addFinalizer(() => live.close)
      const term = yield* makeTestTerminal({ columns: 80, rows: 24 })
      const frames = yield* makeFrames
      const recording = yield* startTuiRecording({ size: { columns: 80, rows: 24 }, projectors, producer: { name: 'notre tui', revision: 'test' } })
      const session = yield* runTui({
        connection: recording.connection(live),
        color: '256',
        input: Stream.fromQueue(term.rawInput),
        onMessage: recording.onMessage,
        onFrame: (frame, model, bytes) => Effect.andThen(recording.onFrame(loopFrame(frame, bytes)), frames.onFrame(frame, model)),
      }).pipe(Effect.provideService(Terminal.Terminal, term.terminal), Effect.forkScoped)

      yield* frames.until(seen => seen.model.connection === 'ready' && seen.text.includes('no threads yet'))
      yield* term.bytes('Quit right after')
      yield* frames.until(seen => seen.text.includes('Quit right after'))
      // One stdin chunk: Enter (which forks the thread it creates) and ctrl+q are decoded together and applied in one batch.
      yield* term.bytes('\r\u0011')
      yield* Fiber.join(session)

      const outcome = yield* recording.finish({ durationMillis: 0 })
      if (outcome.kind !== 'written') return yield* Effect.die(new Error('the capture was refused'))
      const records = Archive.recordsOf(yield* Codec.decodeArchive(outcome.bytes))
      const quitAt = records.findLastIndex(record => record.kind === 'ui-input')
      assert.isTrue(
        records.slice(quitAt).some(record => record.kind === 'call'),
        'the command the Enter asked for made its call, even though ctrl+q ended the session in the same batch',
      )

      const replay = yield* tuiReplay({ loop: tuiLoop, archive: outcome.bytes, operations: tuiOperations })
      const run = yield* replay.run()
      assert.isTrue(
        run.transcript.some(name => name === 'CreateThread'),
        `the replay folded the thread the Enter created; transcript: ${run.transcript.join(', ')}`,
      )
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
