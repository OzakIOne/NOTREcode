import { assert, describe, it } from '@effect/vitest'
import { makePerfectCursor, type Point } from '../src/ui/perfect-cursor.ts'

/**
 * The spline port of perfect-cursors (`perfect-cursor.ts`) on a clock and a frame queue the test owns: a frame runs only
 * when the test advances time, so every drawn point is exact and nothing waits on the wall clock.
 */
const harness = (teleports?: (from: Point, to: Point) => boolean) => {
  let time = 0
  let nextId = 1
  const frames = new Map<number, () => void>()
  const drawn: Array<Point> = []
  const cursor = makePerfectCursor({
    draw: point => drawn.push(point),
    now: () => time,
    frame: step => {
      const id = nextId++
      frames.set(id, step)
      return id
    },
    cancelFrame: id => void frames.delete(id),
    teleports: teleports ?? (() => false),
  })
  /** Moves the clock by `ms` and runs the frames that were waiting, as one display refresh does. */
  const tick = (ms: number) => {
    time += ms
    const due = [...frames.values()]
    frames.clear()
    for (const step of due) step()
  }
  const at = (ms: number) => {
    time = ms
  }
  return { cursor, drawn, tick, at, pendingFrames: () => frames.size }
}

describe('perfect cursor', () => {
  it('draws the first point at once, then glides along the spline to the next one over the gap between updates', () => {
    const { cursor, drawn, tick, at } = harness()
    cursor.addPoint({ x: 0, y: 0 })
    assert.deepStrictEqual(drawn, [{ x: 0, y: 0 }], 'the first point is drawn as it comes')

    at(100)
    cursor.addPoint({ x: 100, y: 0 })
    for (let frame = 0; frame < 6; frame++) tick(16)
    const between = drawn.slice(1)
    for (const point of between) assert.isTrue(point.x >= 0 && point.x < 100, `a frame draws on the way, got ${point.x}`)
    assert.isAtLeast(between.filter(point => point.x > 0).length, 5, 'the move takes several frames strictly between the two points')
    for (let index = 1; index < between.length; index++)
      assert.isTrue((between[index]?.x ?? 0) >= (between[index - 1]?.x ?? 0), 'the caret moves forward, never back')

    tick(16)
    tick(16)
    assert.deepStrictEqual(drawn.at(-1), { x: 100, y: 0 }, 'it lands exactly on the point it was sent')
  })

  it('queues an update heard mid-move and travels through it without a jump', () => {
    const { cursor, drawn, tick, at } = harness()
    cursor.addPoint({ x: 0, y: 0 })
    at(100)
    cursor.addPoint({ x: 100, y: 0 })
    tick(50)
    at(200)
    cursor.addPoint({ x: 200, y: 0 })
    for (let frame = 0; frame < 20; frame++) tick(16)
    const xs = drawn.map(point => point.x)
    const jumps = xs.slice(1).map((x, index) => x - (xs[index] ?? 0))
    assert.isTrue(
      jumps.every(jump => jump >= 0 && jump < 60),
      `every step is small and forward, got ${JSON.stringify(jumps.map(Math.round))}`,
    )
    assert.deepStrictEqual(drawn.at(-1), { x: 200, y: 0 })
  })

  it('draws a nudge from a standstill and updates closer than a frame apart without animating', () => {
    const { cursor, drawn, at, pendingFrames } = harness()
    cursor.addPoint({ x: 10, y: 10 })
    at(1_000)
    cursor.addPoint({ x: 12, y: 11 })
    assert.deepStrictEqual(drawn.at(-1), { x: 12, y: 11 }, 'a move under 4 px from rest is drawn at once')
    assert.strictEqual(pendingFrames(), 0)

    at(1_100)
    cursor.addPoint({ x: 60, y: 10 })
    at(1_105)
    cursor.addPoint({ x: 70, y: 10 })
    assert.deepStrictEqual(drawn.at(-1), { x: 70, y: 10 }, 'two updates 5 ms apart: the second is drawn as it comes')
  })

  it('moves at most for 300 ms after a long silence, and dispose stops the frames', () => {
    const { cursor, drawn, tick, at, pendingFrames } = harness()
    cursor.addPoint({ x: 0, y: 0 })
    at(5_000)
    cursor.addPoint({ x: 300, y: 0 })
    tick(150)
    const midway = drawn.at(-1)?.x ?? 0
    assert.isTrue(midway > 0 && midway < 300, `half of the capped 300 ms is half way, got ${midway}`)
    assert.strictEqual(pendingFrames(), 1)
    cursor.dispose()
    assert.strictEqual(pendingFrames(), 0, 'dispose cancels the next frame')
  })

  // Lead decision 2026-12-06: a glide across lines draws a caret sweeping over the text between them.
  it('teleports to a point its owner calls a jump (another line), mid-glide too, then glides again from there', () => {
    const { cursor, drawn, tick, at, pendingFrames } = harness((from, to) => Math.abs(from.y - to.y) >= 10)
    cursor.addPoint({ x: 0, y: 0 })
    at(100)
    cursor.addPoint({ x: 100, y: 0 })
    tick(30)
    const before = drawn.length
    at(200)
    cursor.addPoint({ x: 20, y: 40 })
    assert.deepStrictEqual(drawn.slice(before), [{ x: 20, y: 40 }], 'the jump is drawn at once, nothing on the way')
    assert.strictEqual(pendingFrames(), 0, 'the glide it interrupted stops')
    at(300)
    cursor.addPoint({ x: 120, y: 40 })
    for (let frame = 0; frame < 10; frame++) tick(16)
    assert.isTrue(
      drawn.slice(before + 1).every(point => Math.abs(point.y - 40) < 1e-9 && point.x >= 20 && point.x <= 120),
      'the next move on the line glides from the landing point',
    )
    assert.deepStrictEqual(drawn.at(-1), { x: 120, y: 40 })
  })
})
