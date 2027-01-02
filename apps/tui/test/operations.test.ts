import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Deferred, Effect } from 'effect'
import * as Terminal from 'effect/Terminal'
import { runTui } from '../src/runtime.ts'
import { bootedConnection, loadedBoot } from './booted-connection.ts'
import { demoPlugin, makeFrames, makeTestTerminal, scratchHome } from './harness.ts'

await loadedBoot()

describe('palette operations', () => {
  it.layer(NodeServices.layer)(it => {
    it.effect(
      'an exposed operation opens with its required fields prefilled and its result shows with the exposure render spec',
      () =>
        Effect.gen(function* () {
          const home = yield* scratchHome({})
          const connection = yield* bootedConnection({
            home,
            project: null,
            capabilities: ['models', 'agent-loop'],
            plugins: [demoPlugin(yield* Deferred.make<void>())],
          })
          yield* Effect.addFinalizer(() => connection.close)
          const term = yield* makeTestTerminal({ columns: 120, rows: 30 })
          const frames = yield* makeFrames
          yield* runTui({ connection, color: 'truecolor', onFrame: frames.onFrame }).pipe(
            Effect.provideService(Terminal.Terminal, term.terminal),
            Effect.forkScoped,
          )
          yield* frames.until(seen => seen.model.connection === 'ready')

          // threads.create needs a title: the JSON input starts as {"title":""} with the caret inside the quotes.
          yield* term.press('ctrl+p')
          yield* frames.until(seen => seen.model.overlay._tag === 'Palette' && seen.model.tools !== null)
          yield* term.type('threads.create')
          yield* term.press('return')
          const form = yield* frames.until(seen => seen.model.overlay._tag === 'OpForm')
          assert.strictEqual(form.model.overlay._tag === 'OpForm' ? form.model.overlay.input.text : '', '{"title":""}')
          assert.strictEqual(form.model.overlay._tag === 'OpForm' ? form.model.overlay.input.caret : -1, 10)
          yield* term.press('escape')
          yield* frames.until(seen => seen.model.overlay._tag === 'None')

          // runs.kinds has a Table render: the result reads like `notre runs kinds`, not JSON.
          yield* term.press('ctrl+p')
          yield* frames.until(seen => seen.model.overlay._tag === 'Palette')
          yield* term.type('runs.kinds')
          yield* term.press('return')
          yield* frames.until(seen => seen.model.overlay._tag === 'OpForm')
          yield* term.press('return')
          const result = yield* frames.until(seen => seen.model.overlay._tag === 'OpResult')
          const text = result.model.overlay._tag === 'OpResult' ? result.model.overlay.text : ''
          assert.match(text, /^KIND +DESCRIPTION$/mu)
          assert.match(text, /^agent\.turn +One native agent turn/mu)
          assert.notInclude(text, '"kind"')
        }).pipe(Effect.scoped),
      // Boots a local runtime with the agent loop and the scripted model.
      10_000,
    )
  })
})
