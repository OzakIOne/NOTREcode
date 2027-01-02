import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { runsGet } from '@notrecode/runs/contracts'
import { Effect } from 'effect'
import * as Terminal from 'effect/Terminal'
import { runTui } from '../src/runtime.ts'
import { bootedConnection, loadedBoot } from './booted-connection.ts'
import { makeFrames, makeTestTerminal, scratchHome } from './harness.ts'

await loadedBoot()

/**
 * A fresh installation has no model account, and the offline demo is a test model that never loads there: the first
 * message names `notre setup` as the next step instead of answering.
 */
describe('a first message on a fresh install', () => {
  it.layer(NodeServices.layer)(it => {
    it.effect(
      'names notre setup as the next step, never answering on the offline demo',
      () =>
        Effect.gen(function* () {
          const home = yield* scratchHome({})
          const connection = yield* bootedConnection({ home, project: null, capabilities: ['models', 'agent-loop'] })
          yield* Effect.addFinalizer(() => connection.close)
          const term = yield* makeTestTerminal({ columns: 100, rows: 30 })
          const frames = yield* makeFrames
          yield* runTui({ connection, color: '256', onFrame: frames.onFrame }).pipe(Effect.provideService(Terminal.Terminal, term.terminal), Effect.forkScoped)
          yield* frames.until(seen => seen.model.connection === 'ready')
          yield* term.type('hi')
          yield* term.press('return')
          const refused = yield* frames.until(seen => seen.text.includes('notre setup'), { timeoutMs: 20_000 })
          assert.include(refused.text, 'Run `notre setup` to connect a model')
          assert.isFalse(
            refused.model.messages.some(message => message.author.kind === 'agent'),
            'nothing answered',
          )
        }).pipe(Effect.scoped),
      30_000,
    )
  })
})

/**
 * The picker's choice is a choice about the next turns, and the first message starts one. Picking an agent there and then
 * typing created the thread with the configured default: the status bar said `agent second`, the run did not. The choice
 * travels with the `CreateThread` command so the run that message starts carries it, as a later turn on the same thread
 * already did.
 */
describe('the agent picked before the first message', () => {
  it.layer(NodeServices.layer)(it => {
    it.effect(
      'runs the thread-creating message on the picked agent, not on the configured default',
      () =>
        Effect.gen(function* () {
          const home = yield* scratchHome({
            plugins: { builtin: { 'agent-loop': { config: { agents: [{ id: 'default' }, { id: 'second', model: 'offline/default' }] } } } },
          })
          // The offline demo (test-only) answers, so the run has a model to start on.
          const connection = yield* bootedConnection({
            home,
            project: null,
            capabilities: ['models', 'agent-loop'],
            offlineModel: true,
          })
          yield* Effect.addFinalizer(() => connection.close)
          const term = yield* makeTestTerminal({ columns: 100, rows: 30 })
          const frames = yield* makeFrames
          yield* runTui({ connection, color: '256', onFrame: frames.onFrame }).pipe(Effect.provideService(Terminal.Terminal, term.terminal), Effect.forkScoped)
          yield* frames.until(seen => seen.model.connection === 'ready')

          // The keys a person presses: `/agent`, down to the second agent, return. The status bar confirms the choice.
          yield* term.type('/agent')
          yield* term.press('return')
          yield* frames.until(seen => seen.model.overlay._tag === 'Picker' && seen.model.agents.length > 1)
          yield* term.press('down', 'return')
          const picked = yield* frames.until(seen => seen.model.choice.agent === 'second')
          assert.include(picked.text, 'agent second for the next turns')

          yield* term.type('who answers this?')
          yield* term.press('return')
          const started = yield* frames.until(seen => seen.model.selected !== null && seen.model.run !== null)
          const runId = started.model.run?.runId
          if (runId === undefined) return assert.fail('the first message started a run')
          // `agent.run { wait: false }` answers before the forked turn writes its run row: read it once the turn answered.
          yield* frames.until(seen => seen.model.messages.some(message => message.author.kind === 'agent'), { timeoutMs: 20_000 })
          const detail = yield* connection.invoke(runsGet, { runId })
          assert.strictEqual(detail.threadId, started.model.selected)
          assert.strictEqual(detail.kind, 'agent.turn', 'the run is the native loop turn')
          assert.include(JSON.stringify(detail.input), '"agent":"second"', 'the run carries the picked agent')
        }).pipe(Effect.scoped),
      30_000,
    )
  })
})
