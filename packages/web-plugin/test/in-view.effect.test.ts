// @vitest-environment happy-dom
import { assert, describe, it } from '@effect/vitest'
import { Effect, Queue, Stream } from 'effect'
import { watchInView } from '../src/in-view.ts'

const frame = Effect.callback<void>(resume => {
  requestAnimationFrame(() => resume(Effect.void))
})

/** A read measures every target of the rail, so the page may ask for one only when something it measures can have moved. */
describe('watchInView', () => {
  it.effect('reads again when the transcript changes, and not when another part of the page does', () =>
    Effect.gen(function* () {
      document.body.innerHTML = '<ul id="threads"></ul><section><div id="scroll"><p id="m1"></p></div><nav id="rail"><i data-mark="m1"></i></nav></section>'
      const at = (id: string) => document.getElementById(id) ?? document.body
      const reads = yield* Queue.unbounded<number>()
      yield* watchInView(at('rail'), {
        scroller: () => at('scroll'),
        marks: '[data-mark]',
        targetOf: mark => document.getElementById(mark.dataset['mark'] ?? ''),
        idOf: mark => mark.dataset['mark'] ?? '',
        line: () => {
          Queue.offerUnsafe(reads, 1)
          return 0
        },
      }).pipe(Stream.runDrain, Effect.forkScoped)
      yield* Queue.take(reads)

      at('threads').append(document.createElement('li'))
      yield* frame
      yield* frame
      assert.strictEqual(yield* Queue.size(reads), 0)

      at('scroll').append(document.createElement('p'))
      yield* Queue.take(reads)
      at('rail').append(document.createElement('i'))
      yield* Queue.take(reads)
    }),
  )

  it.effect('keeps the loaded turn active on an older window instead of forcing the unloaded newest mark at scrollTop 0', () =>
    Effect.gen(function* () {
      document.body.innerHTML =
        '<section><div id="scroll" data-has-later style="flex-direction: column-reverse"><p id="m2"></p></div><nav id="rail"><i data-mark="m1"></i><i data-mark="m2"></i><i data-mark="m3"></i></nav></section>'
      const scroll = document.getElementById('scroll') ?? document.body
      const rail = document.getElementById('rail') ?? document.body
      const m2 = document.getElementById('m2') ?? document.body
      m2.getBoundingClientRect = () => DOMRect.fromRect({ x: 0, y: 200, width: 100, height: 20 })
      const emitted = yield* Queue.unbounded<string>()
      yield* watchInView(rail, {
        scroller: () => scroll,
        marks: '[data-mark]',
        targetOf: mark => document.getElementById(mark.dataset['mark'] ?? ''),
        idOf: mark => mark.dataset['mark'] ?? '',
        line: () => 100,
        atEnd: s => !s.hasAttribute('data-has-later'),
      }).pipe(
        Stream.tap(id => Queue.offer(emitted, id)),
        Stream.runDrain,
        Effect.forkScoped,
      )
      // At scrollTop 0 on an older page whose loaded message sits below the midpoint, the loaded mark stays active (never m3 or m1).
      assert.strictEqual(yield* Queue.take(emitted), 'm2')
    }),
  )

  it.effect('scrolls the active mark inside the rail track alone, without calling scrollIntoView on ancestor scrollers', () =>
    Effect.gen(function* () {
      document.body.innerHTML =
        '<section><div id="scroll"><p id="m1"></p><p id="m2"></p></div><nav id="rail"><div id="track" style="overflow-y: auto"><i data-mark="m1"></i><i data-mark="m2"></i></div></nav></section>'
      const scroll = document.getElementById('scroll') ?? document.body
      const rail = document.getElementById('rail') ?? document.body
      const track = document.getElementById('track') ?? document.body
      const m2Mark = rail.querySelector<HTMLElement>('[data-mark="m2"]') ?? document.body
      Object.defineProperty(rail, 'offsetParent', { configurable: true, value: document.body })
      Object.defineProperty(track, 'scrollHeight', { configurable: true, value: 880 })
      Object.defineProperty(track, 'clientHeight', { configurable: true, value: 200 })
      track.getBoundingClientRect = () => DOMRect.fromRect({ x: 0, y: 0, width: 44, height: 200 })
      m2Mark.getBoundingClientRect = () => DOMRect.fromRect({ x: 0, y: 400, width: 44, height: 44 })
      let calledScrollIntoView = false
      m2Mark.scrollIntoView = () => {
        calledScrollIntoView = true
      }
      const emitted = yield* Queue.unbounded<string>()
      yield* watchInView(rail, {
        scroller: () => scroll,
        marks: '[data-mark]',
        targetOf: mark => document.getElementById(mark.dataset['mark'] ?? ''),
        idOf: mark => mark.dataset['mark'] ?? '',
        line: () => 100,
      }).pipe(
        Stream.tap(id => Queue.offer(emitted, id)),
        Stream.runDrain,
        Effect.forkScoped,
      )
      assert.strictEqual(yield* Queue.take(emitted), 'm2')
      assert.isFalse(calledScrollIntoView)
      assert.strictEqual(track.scrollTop, 244)
    }),
  )
})
