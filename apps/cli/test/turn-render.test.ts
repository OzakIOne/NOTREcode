import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, type Scope } from 'effect'
import { bufferedOutput } from '../src/output.ts'
import { CliSettings, type CliSettingsShape } from '../src/settings.ts'
import type { TurnEvent } from '../src/turn.ts'
import { turnRender } from '../src/turn-render.ts'
import { runCliIn, scratch } from './harness.ts'

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout?: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), timeout)

const settingsOf = (verbose: boolean): CliSettingsShape => ({ json: false, quiet: false, color: false, verbose })

/** The stderr a turn writes for these events, with `--verbose` on or off. */
const rendered = (events: ReadonlyArray<TurnEvent>, verbose: boolean) =>
  Effect.gen(function* () {
    const buffered = yield* bufferedOutput
    yield* Effect.forEach(events, event => turnRender.textRenderer(() => '')({ runId: 'run-1', event }), { discard: true }).pipe(
      Effect.provide(buffered.layer),
      Effect.provideService(CliSettings, settingsOf(verbose)),
    )
    return yield* buffered.stderr
  })

const activity: TurnEvent = { type: 'run_activity', name: 'step:1:model', status: 'started', error: null }

describe('turn rendering', () => {
  it.live('a normal turn carries no run trace: activity steps and queued/running stay out of stderr', () =>
    Effect.gen(function* () {
      const stderr = yield* rendered([activity, { type: 'run', state: 'queued', reason: null }, { type: 'run', state: 'running', reason: null }], false)
      assert.strictEqual(stderr, '')
    }),
  )

  it.live("a failed run prints its state once; the failure sentence is the command's to render", () =>
    Effect.gen(function* () {
      const stderr = yield* rendered(
        [
          { type: 'run', state: 'completed', reason: null },
          { type: 'approval', callId: 'c1', reason: 'shell.run: node add.test.js' },
          { type: 'run', state: 'failed', reason: 'boom' },
        ],
        false,
      )
      assert.notInclude(stderr, '[run completed]')
      assert.include(stderr, '[approval needed: shell.run: node add.test.js]')
      assert.include(stderr, '[run failed]')
      // One failure, one sentence: the reason is not spliced into the state line on top of the command's error line.
      assert.notInclude(stderr, 'boom')
    }),
  )

  it.live('a tool call keeps its line: the answer is calm, not silent', () =>
    Effect.gen(function* () {
      const stderr = yield* rendered([{ type: 'tool_call', callId: 'c1', operationId: 'fs.read', input: {} }], false)
      assert.include(stderr, '[tool fs.read]')
    }),
  )

  it.live('a successful tool result confirms the call finished', () =>
    Effect.gen(function* () {
      const stderr = yield* rendered([{ type: 'tool_result', callId: 'c1', isError: false }], false)
      assert.include(stderr, '[done]')
    }),
  )

  it.live('--verbose shows the run trace the default hides', () =>
    Effect.gen(function* () {
      const stderr = yield* rendered([activity, { type: 'run', state: 'queued', reason: null }], true)
      assert.include(stderr, '[run activity step:1:model started]')
      assert.include(stderr, '[run queued]')
    }),
  )
})

describe('mao -p text mode', () => {
  live(
    'stderr carries no run activity by default; --verbose brings the trace back',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* dirs.writeFile(dirs.file('turns.json'), JSON.stringify([{ text: ['Quiet answer.'] }]))
        const quiet = yield* runCliIn({
          home: dirs.home,
          project: dirs.project,
          args: ['-p', 'hi'],
          env: { MAOCODE_SCRIPTED_MODEL: dirs.file('turns.json') },
        })
        assert.isTrue(quiet.success, quiet.output)
        assert.include(quiet.stdout, 'Quiet answer.')
        assert.notInclude(quiet.stderr, '[run activity')
        assert.notInclude(quiet.stderr, '[run queued]')
        // One status line for one answer: `run <id>: completed`, printed by the command, never a second marker beside it.
        assert.strictEqual(quiet.stderr.match(/completed/gu)?.length, 1, quiet.stderr)
        assert.include(quiet.stderr, ': completed')

        const verbose = yield* runCliIn({
          home: dirs.home,
          project: dirs.project,
          args: ['-p', 'hi', '--verbose'],
          env: { MAOCODE_SCRIPTED_MODEL: dirs.file('turns.json') },
        })
        assert.isTrue(verbose.success, verbose.output)
        assert.include(verbose.stderr, '[run activity step:1:model started]')
      }),
    20_000,
  )
})
