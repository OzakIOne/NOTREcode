import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, Queue, Stream } from 'effect'
import * as Terminal from 'effect/Terminal'
import { step } from '../src/app/loop.ts'
import type { Model } from '../src/app/model.ts'
import { MODEL_VERSION } from '../src/app/model-version.ts'
import { type Theme } from '../src/app/theme.ts'
import { type Frame, view } from '../src/app/view.ts'
import type { HotCandidate } from '../src/hot/swap.ts'
import { Canvas } from '../src/render/screen.ts'
import { runTui } from '../src/runtime.ts'
import { bootedConnection, loadedBoot } from './booted-connection.ts'
import { makeFrames, makeTestTerminal, scratchHome } from './harness.ts'

await loadedBoot()

/**
 * A code candidate's screens: the real view with a title stamped on it, which is what a save to a screen module looks
 * like from the loop's side.
 */
const titled =
  (title: string) =>
  (model: Model, theme: Theme): Frame => {
    const frame = view(model, theme)
    Canvas.put(frame.screen, 1, 1, title)
    return frame
  }

/**
 * A TUI on a real local runtime, fed code candidates through a queue a test offers to: the loop's own `hot` stream.
 */
const open = (home: string) =>
  Effect.gen(function* () {
    const connection = yield* bootedConnection({ home, project: null, pluginLoad: 'off', capabilities: [] })
    yield* Effect.addFinalizer(() => connection.close)
    const hot = yield* Queue.unbounded<HotCandidate>()
    const term = yield* makeTestTerminal({ columns: 100, rows: 30 })
    const frames = yield* makeFrames
    yield* runTui({ connection, color: 'none', hot: Stream.fromQueue(hot), onFrame: frames.onFrame }).pipe(
      Effect.provideService(Terminal.Terminal, term.terminal),
      Effect.forkScoped,
    )

    return { connection, hot, term, frames }
  })

/**
 * Code swap: a new module set is imported, validated while the old one still serves, then swapped. The frame follows it
 * immediately, and everything the person owns — the draft, focus, the open thread — survives.
 */
describe('TUI code swap', () => {
  it.layer(NodeServices.layer)(it => {
    it.effect(
      'a saved screen module repaints the frame without losing the draft',
      () =>
        Effect.gen(function* () {
          const home = yield* scratchHome({})
          const tui = yield* open(home)
          yield* tui.frames.until(seen => seen.model.connection === 'ready' && seen.model.pairing !== null)
          yield* tui.term.type('hello wor')
          yield* tui.frames.until(seen => seen.model.composer.text === 'hello wor' && seen.text.includes('hello wor'))

          yield* Queue.offer(tui.hot, { label: 'view.ts', modelVersion: MODEL_VERSION, step, view: titled('TUI v2') })
          const swapped = yield* tui.frames.until(seen => seen.text.includes('TUI v2'))
          assert.strictEqual(swapped.model.composer.text, 'hello wor', 'the composer keeps the draft')
          assert.strictEqual(swapped.model.focus, 'composer', 'focus is where the person left it')
          assert.include(swapped.text, 'hello wor', 'the new frame still draws the draft')
        }),
      30_000,
    )

    it.effect(
      'a candidate whose view throws keeps the running code and says which file to fix',
      () =>
        Effect.gen(function* () {
          const home = yield* scratchHome({})
          const tui = yield* open(home)
          yield* tui.frames.until(seen => seen.model.connection === 'ready' && seen.model.pairing !== null)
          yield* tui.term.type('hello wor')
          yield* tui.frames.until(seen => seen.model.composer.text === 'hello wor' && seen.text.includes('hello wor'))

          yield* Queue.offer(tui.hot, {
            label: 'view.ts',
            modelVersion: MODEL_VERSION,
            step,
            view: () => {
              throw new Error('view exploded')
            },
          })
          const kept = yield* tui.frames.until(seen => seen.text.includes('kept the running TUI code'))
          assert.strictEqual(kept.model.composer.text, 'hello wor', 'the running code still serves the draft')
          assert.notInclude(kept.text, 'TUI v2')
          assert.include(kept.text, 'view exploded')
          assert.include(kept.text, 'view.ts')
          assert.include(kept.text, 'save again')
        }),
      30_000,
    )

    it.effect(
      'a candidate built for another model carries the draft and the open thread, and reconnects',
      () =>
        Effect.gen(function* () {
          const home = yield* scratchHome({})
          const tui = yield* open(home)
          yield* tui.frames.until(seen => seen.model.connection === 'ready' && seen.model.pairing !== null)
          yield* tui.connection.invokeEncoded('threads.create', { title: 'carried' })
          yield* tui.frames.until(seen => seen.text.includes('carried'))
          yield* tui.term.press('shift+tab', 'shift+tab', 'return')
          const opened = yield* tui.frames.until(seen => seen.model.selected !== null)
          yield* tui.term.type('hello wor')
          yield* tui.frames.until(seen => seen.model.composer.text === 'hello wor')
          // An overlay is not part of the durable slice: a rebuilt model has it closed, a kept one still shows it.
          yield* tui.term.press('ctrl+p')
          yield* tui.frames.until(seen => seen.model.overlay._tag === 'Palette')

          yield* Queue.offer(tui.hot, { label: 'view.ts', modelVersion: MODEL_VERSION + 1, step, view: titled('TUI v2') })
          // The new code cannot read the old model, so the loop reconnects before it draws the carried state.
          const carried = yield* tui.frames.until(seen => seen.text.includes('TUI v2') && seen.model.connection === 'ready')
          assert.strictEqual(carried.model.composer.text, 'hello wor', 'the draft is carried into the initial model')
          assert.strictEqual(carried.model.selected, opened.model.selected, 'the open thread is carried')
          assert.strictEqual(carried.model.overlay._tag, 'None', 'the rebuilt model starts from the initial overlay')
        }),
      30_000,
    )

    it.effect(
      'a step that throws inside probation is reverted, and the key it failed on is replayed by the old code',
      () =>
        Effect.gen(function* () {
          const home = yield* scratchHome({})
          const tui = yield* open(home)
          yield* tui.frames.until(seen => seen.model.connection === 'ready' && seen.model.pairing !== null)
          yield* tui.term.type('hello wor')
          yield* tui.frames.until(seen => seen.model.composer.text === 'hello wor')

          yield* Queue.offer(tui.hot, {
            label: 'view.ts',
            modelVersion: MODEL_VERSION,
            // Only the person's key breaks it: a background message (a subscription, a status read) may reach the new step
            // first, and the scheduler decides when (effect 4.1.7 delivers them sooner than 4.1.5 did); those it serves
            // as the old code would, so the revert below is the key's.
            step: (model, msg, hits) => {
              if (msg._tag === 'Input' && msg.event._tag === 'Key' && msg.event.key.text === 'd') throw new Error('step exploded')
              return step(model, msg, hits)
            },
            view: titled('TUI v2'),
          })
          yield* tui.frames.until(seen => seen.text.includes('TUI v2'))

          yield* tui.term.type('d')
          const reverted = yield* tui.frames.until(seen => seen.text.includes('reverted view.ts'))
          assert.notInclude(reverted.text, 'TUI v2', 'the old screens draw again')
          assert.strictEqual(reverted.model.composer.text, 'hello word', 'the key the new step failed on is replayed')
          assert.strictEqual(reverted.model.focus, 'composer')
        }),
      30_000,
    )
  })
})
