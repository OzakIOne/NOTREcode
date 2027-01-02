import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import * as Terminal from 'effect/Terminal'
import { runTui } from '../src/runtime.ts'
import { bootedConnection, loadedBoot } from './booted-connection.ts'
import { makeFrames, makeTestTerminal, scratchHome, type Seen } from './harness.ts'

await loadedBoot()

/**
 * The model a thread runs on, and every change of it, on the frame a person sees at 80x24 (owner ask, 2026-11-29 15:58:
 * "does each thread show which model they're using & when they swapped"). The status line names the model that
 * answered, and the swap is a notice row in the transcript that reads old → new.
 *
 * The turn under test is a real failover: `models.fallbacks` chains `scripted/default` to `scripted/alt`, the first
 * answer lands on the default, and the next call is rate-limited, so the chain answers on the fallback. Nothing is
 * mocked: the models plugin's fallback contribution and the agent loop record the change, and the TUI draws what
 * `threads.model` reads. `plugins/threads/test/model-change.system.test.ts` is the same proof on the web app's header chip and
 * timeline at 1280 and 390 px, where the row is wide enough to carry the reason too.
 */

const width = 80
const height = 24

/** A frame's text with its soft wraps folded, so a row wider than the box still reads as one sentence. */
const folded = (seen: Seen) => seen.text.replace(/\s+/gu, ' ')

describe('the TUI names the model a thread runs on, and the swap that changed it', () => {
  it.layer(NodeServices.layer)(it => {
    it.effect(
      'draws a failover in the status line and as a notice row, at 80x24',
      () =>
        Effect.gen(function* () {
          const home = yield* scratchHome({
            plugins: {
              builtin: {
                models: { config: { fallbacks: [['scripted/default', 'scripted/alt']], retry: { retries: 0 } } },
                'agent-loop': { config: { defaultModel: 'scripted/default' } },
              },
            },
          })
          const connection = yield* bootedConnection({
            home,
            project: null,
            capabilities: ['models', 'agent-loop'],
            scripted: [{ text: ['The primary answered.'] }, { fail: 'rate-limited' }, { text: ['The backup answered.'] }],
          })
          yield* Effect.addFinalizer(() => connection.close)
          const term = yield* makeTestTerminal({ columns: width, rows: height })
          const frames = yield* makeFrames
          yield* runTui({ connection, color: '256', onFrame: frames.onFrame }).pipe(Effect.provideService(Terminal.Terminal, term.terminal), Effect.forkScoped)
          yield* frames.until(seen => seen.model.connection === 'ready')

          // The first answer records the model the thread started on: a notice row above it, the model in the status line.
          yield* term.type('say hi')
          yield* term.press('return')
          const answered = yield* frames.until(seen => seen.model.run === null && seen.model.messages.some(message => message.author.kind === 'agent'), {
            timeoutMs: 20_000,
          })
          assert.strictEqual(answered.model.width, width, 'the frame is 80 columns wide')
          assert.strictEqual(answered.model.height, height, 'the frame is 24 rows tall')
          assert.include(
            folded(answered),
            '── Answered on <machine> · scripted/default ──',
            'the first answer’s receipt names the machine (masked) and the model that answered',
          )
          assert.include(folded(answered), 'The primary answered.')
          assert.include(folded(answered), 'default · scripted/default', 'the status line names the model the thread runs on')

          // The next call is rate-limited: the chain answers on the fallback, and both rows follow it.
          yield* term.type('now fail over')
          yield* term.press('return')
          const swapped = yield* frames.until(seen => seen.model.run === null && !seen.text.includes('▍') && folded(seen).includes('The backup answered.'), {
            timeoutMs: 20_000,
          })
          assert.include(folded(swapped), '── Model scripted/default → scripted/alt', 'the notice row says old → new')
          assert.include(folded(swapped), 'The backup answered.', 'the fallback’s answer is in the transcript under it')
          assert.include(folded(swapped), 'default · scripted/alt', 'the status line follows the model that answered')
          assert.notInclude(swapped.model.error, 'fallback', 'the run finished instead of failing for a missing chain')
        }).pipe(Effect.scoped),
      30_000,
    )
  })
})
