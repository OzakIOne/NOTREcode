// @vitest-environment happy-dom
import { assert, beforeEach, describe, it } from '@effect/vitest'
import { Effect, Fiber, Stream } from 'effect'
import { StripFold } from '../src/strip-fold.ts'

/** Owner 2026-12-24: "it should just be closed if i closed it and opened if i opened it its rly that simple". */
beforeEach(() => {
  StripFold.forgetPage()
  globalThis.localStorage.clear()
})

const at = (thread: string, panel = 'p1') => ({ panel, thread })
const turn = (thread: string, id: string) => ({ ...at(thread), turn: id })

describe('the fold of a strip above the composer', () => {
  it('starts each strip the same way until someone presses it', () => {
    for (const reload of [false, true]) {
      if (reload) StripFold.forgetPage()
      assert.isFalse(StripFold.mount('subagents', [at('t1'), turn('t1', 'turn-1')]))
      assert.isFalse(StripFold.mount('working', [at('t1')]))
      assert.isFalse(StripFold.mount('goal', [at('t1')]))
      assert.isFalse(StripFold.mount('automations', [at('t1')]))
      assert.isFalse(StripFold.mount('queue', [at('t1')]))
    }
  })

  it('keeps a press over new turns and a reload, for its strip and thread only', () => {
    for (const open of [true, false]) {
      StripFold.press('subagents', [at('t1'), turn('t1', 'turn-1')], open)
      assert.strictEqual(StripFold.mount('subagents', [at('t1'), turn('t1', 'turn-2')]), open)
      StripFold.forgetPage()
      assert.strictEqual(StripFold.mount('subagents', [at('t1'), turn('t1', 'turn-3')]), open)
    }
    StripFold.press('subagents', [at('t1')], true)
    assert.isFalse(StripFold.mount('subagents', [at('t2')]))
    assert.isFalse(StripFold.mount('goal', [at('t1')]))
  })

  it('a turn that took the choice over keeps it after a reload, once a newer turn is the banner', () => {
    StripFold.press('subagents', [at('t1'), turn('t1', 'turn-1')], true)
    StripFold.mount('subagents', [at('t1'), turn('t1', 'turn-2')])
    StripFold.forgetPage()
    assert.isTrue(StripFold.mount('subagents', [turn('t1', 'turn-2')]))
  })

  it('a thread opened again in a new tab takes its last press, before and after a reload', () => {
    StripFold.press('subagents', [at('t1')], true)
    assert.isTrue(StripFold.mount('subagents', [at('t1', 'p2')]))
    StripFold.forgetPage()
    assert.isTrue(StripFold.mount('subagents', [at('t1', 'p3')]))
  })

  it('keeps two tabs on one thread apart once both drew it, after a reload too', () => {
    StripFold.press('subagents', [at('t1')], true)
    StripFold.mount('subagents', [at('t1', 'p2')])
    StripFold.press('subagents', [at('t1')], false)
    assert.isTrue(StripFold.mount('subagents', [at('t1', 'p2')]))
    StripFold.forgetPage()
    assert.isFalse(StripFold.mount('subagents', [at('t1')]))
    assert.isTrue(StripFold.mount('subagents', [at('t1', 'p2')]))
  })

  it("another tab's press never moves a tab nobody pressed, after a reload too", () => {
    StripFold.mount('subagents', [at('t1', 'p2')])
    StripFold.press('subagents', [at('t1')], true)
    assert.isFalse(StripFold.mount('subagents', [at('t1', 'p2')]))
    StripFold.forgetPage()
    assert.isFalse(StripFold.mount('subagents', [at('t1', 'p2')]))
    assert.isTrue(StripFold.mount('subagents', [at('t1')]))
  })

  it.effect('a band press asks its strip open, tells the mounted strip there, and the person’s later fold wins', () =>
    Effect.gen(function* () {
      const asked = yield* Effect.forkChild(StripFold.asked('subagents').pipe(Stream.take(1), Stream.runCollect))
      yield* Effect.yieldNow
      StripFold.ask('subagents', [at('t1')])
      assert.deepStrictEqual([...(yield* Fiber.join(asked))], [at('t1')])
      assert.isTrue(StripFold.mount('subagents', [at('t1')]), 'the press stored the strip open')
      StripFold.press('subagents', [at('t1')], false)
      assert.isFalse(StripFold.mount('subagents', [at('t1')]), 'the person’s later fold wins')
      assert.isFalse(StripFold.mount('subagents', [at('t2')]), 'another thread stays folded')
    }),
  )

  it('keeps the rows left open for the next mount, per tab, until a reload', () => {
    StripFold.keepRows('subagents', [at('t1'), { ...at('t1'), turn: 'turn-1' }], ['child-a'])
    assert.deepStrictEqual(StripFold.openRows('subagents', [at('t1'), { ...at('t1'), turn: 'turn-2' }]), ['child-a'])
    assert.deepStrictEqual(StripFold.openRows('subagents', [{ ...at('t1'), turn: 'turn-1' }]), ['child-a'])
    assert.deepStrictEqual(StripFold.openRows('subagents', [at('t1', 'p2')]), [])
    StripFold.keepRows('subagents', [at('t1')], [])
    assert.deepStrictEqual(StripFold.openRows('subagents', [at('t1')]), [], 'a closed row stays closed')
    StripFold.forgetPage()
    assert.deepStrictEqual(StripFold.openRows('subagents', [{ ...at('t1'), turn: 'turn-1' }]), [])
  })

  it("drops the oldest threads first, and never a thread's choice for another thread's many turns", () => {
    StripFold.press('subagents', [at('t0')], true)
    for (let index = 0; index < 450; index++) StripFold.press('subagents', [at('busy'), turn('busy', `turn-${String(index)}`)], true)
    StripFold.forgetPage()
    assert.isTrue(StripFold.mount('subagents', [at('t0')]))
    for (let index = 1; index <= 400; index++) StripFold.press('subagents', [at(`t${String(index)}`)], true)
    StripFold.forgetPage()
    assert.isFalse(StripFold.mount('subagents', [at('t0')]))
    assert.isTrue(StripFold.mount('subagents', [at('t400')]))
  })
})

describe('the fold of one group inside a list', () => {
  it('starts every group the way its list says, and keeps a press over a reload, for its group and thread only', () => {
    for (const reload of [true, false]) {
      if (reload) StripFold.forgetPage()
      assert.isTrue(StripFold.mountGroup('workstream', [at('t1')], 'in-progress', true))
      assert.isFalse(StripFold.mountGroup('workstream', [at('t1')], 'built', false))
      assert.isFalse(StripFold.mountGroup('workstream', [at('t1')], 'landed', false))
    }
    StripFold.pressGroup('workstream', [at('t1')], 'built', true)
    assert.isTrue(StripFold.mountGroup('workstream', [at('t1')], 'built', false))
    assert.isFalse(StripFold.mountGroup('workstream', [at('t2')], 'built', false))
    assert.isFalse(StripFold.mountGroup('workstream', [at('t1')], 'landed', false))
    // Another list on the same thread keeps its own groups.
    assert.isFalse(StripFold.mountGroup('subagents', [at('t1')], 'built', false))
    assert.isTrue(StripFold.mountGroup('subagents', [at('t1')], 'failed', true))
    StripFold.forgetPage()
    assert.isTrue(StripFold.mountGroup('workstream', [at('t1')], 'built', false))
  })

  it('keeps two tabs on one thread apart once both drew the group, after a reload too', () => {
    StripFold.pressGroup('workstream', [at('t1')], 'built', true)
    StripFold.mountGroup('workstream', [at('t1', 'p2')], 'built', false)
    StripFold.pressGroup('workstream', [at('t1')], 'built', false)
    assert.isTrue(StripFold.mountGroup('workstream', [at('t1', 'p2')], 'built', false))
    StripFold.forgetPage()
    assert.isFalse(StripFold.mountGroup('workstream', [at('t1')], 'built', true))
    assert.isTrue(StripFold.mountGroup('workstream', [at('t1', 'p2')], 'built', false))
  })
})
