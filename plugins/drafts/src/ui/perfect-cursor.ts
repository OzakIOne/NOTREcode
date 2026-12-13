/**
 * Smooth motion for a remote cursor that is only heard every hundred milliseconds or so: each new point joins a
 * Catmull-Rom spline through the last ones, and the cursor travels along it over the time that separated the two
 * updates, so a caret glides where it would jump.
 *
 * Ported from perfect-cursors by Steve Ruiz (https://github.com/steveruizok/perfect-cursors, `perfect-cursor.ts` and
 * `spline.ts` at 9758ded), MIT License, Copyright (c) 2022 Stephen Ruiz Ltd. What changed in the port: plain functions
 * instead of classes; the clock and the frame scheduler are passed in, so a test drives them; the stop after an idle
 * `maxInterval` is read from the clock instead of a `setTimeout`; an animation that ends with nothing queued draws its
 * exact target (the original could stop a frame short of it); `dispose` also cancels the pending frame; the spline keeps
 * only its points (its segment lengths were never read); a move its owner calls a jump (`teleports`) is drawn at once.
 */

export interface Point {
  readonly x: number
  readonly y: number
}

/** A gap longer than this between two updates is not travelled in real time: the move takes this long at most. */
const maxInterval = 300

/** Updates closer than one frame apart are drawn as they come: there is nothing to interpolate between them. */
const frameInterval = 16

/** From a standstill, a move shorter than this is drawn at once rather than animated. */
const nudge = 4

const distance = (a: Point, b: Point): number => Math.hypot(a.x - b.x, a.y - b.y)

/**
 * The point at `rt` along the spline: the integer part picks the segment, the fraction is the position inside it. Each
 * segment runs between its second and third control points, so the curve passes through every point it was given.
 */
const splinePoint = (points: ReadonlyArray<Point>, rt: number): Point => {
  const last = points.length - 1
  const segment = Math.trunc(rt)
  const p1 = Math.min(segment + 1, last)
  const p2 = Math.min(p1 + 1, last)
  const p3 = Math.min(p2 + 1, last)
  const p0 = p1 - 1
  const t = rt - segment
  const tt = t * t
  const ttt = tt * t
  const q1 = -ttt + 2 * tt - t
  const q2 = 3 * ttt - 5 * tt + 2
  const q3 = -3 * ttt + 4 * tt + t
  const q4 = ttt - tt
  const at = (index: number): Point => points[index] ?? points[last] ?? { x: 0, y: 0 }
  return {
    x: (at(p0).x * q1 + at(p1).x * q2 + at(p2).x * q3 + at(p3).x * q4) / 2,
    y: (at(p0).y * q1 + at(p1).y * q2 + at(p2).y * q3 + at(p3).y * q4) / 2,
  }
}

interface Animation {
  /** The spline segment this move travels. */
  readonly start: number
  readonly to: Point
  readonly duration: number
}

export interface PerfectCursorOptions {
  /** Where the cursor is now: called with every interpolated point, and with each point drawn at once. */
  readonly draw: (point: Point) => void
  readonly now: () => number
  readonly frame: (step: () => void) => number
  readonly cancelFrame: (id: number) => void
  /** A move that is a jump rather than travel (a caret onto another line): drawn at once, ending any glide under way. */
  readonly teleports?: (from: Point, to: Point) => boolean
}

export interface PerfectCursor {
  readonly addPoint: (point: Point) => void
  readonly dispose: () => void
}

export const makePerfectCursor = (options: PerfectCursorOptions): PerfectCursor => {
  let state: 'stopped' | 'idle' | 'animating' = 'stopped'
  let points: Array<Point> = []
  let previous: Point | undefined
  let heardAt = options.now()
  let idleSince = heardAt
  let pending: number | undefined
  const queue: Array<Animation> = []

  const animate = (animation: Animation): void => {
    const started = options.now()
    const step = (): void => {
      pending = undefined
      const t = (options.now() - started) / animation.duration
      if (t <= 1) {
        options.draw(splinePoint(points, animation.start + t))
        pending = options.frame(step)
        return
      }
      const next = queue.shift()
      if (next !== undefined) return animate(next)
      options.draw(animation.to)
      state = 'idle'
      idleSince = options.now()
    }
    step()
  }

  const teleport = (point: Point, now: number): void => {
    if (pending !== undefined) options.cancelFrame(pending)
    pending = undefined
    queue.length = 0
    points = []
    state = 'stopped'
    previous = point
    heardAt = now
    options.draw(point)
  }

  const addPoint = (point: Point): void => {
    const now = options.now()
    if (previous !== undefined && options.teleports?.(previous, point) === true) return teleport(point, now)
    const duration = Math.min(now - heardAt, maxInterval)
    if (state === 'idle' && now - idleSince >= maxInterval) state = 'stopped'
    if (previous === undefined) {
      previous = point
      heardAt = now
      options.draw(point)
      return
    }
    if (state === 'stopped') {
      if (distance(previous, point) < nudge) {
        options.draw(point)
        return
      }
      points = [previous, previous, previous, point]
      state = 'idle'
    } else points.push(point)
    previous = point
    heardAt = now
    if (duration < frameInterval) {
      options.draw(point)
      return
    }
    const animation = { start: points.length - 3, to: point, duration }
    if (state === 'animating') {
      queue.push(animation)
      return
    }
    state = 'animating'
    animate(animation)
  }

  return {
    addPoint,
    dispose: () => {
      if (pending !== undefined) options.cancelFrame(pending)
      pending = undefined
      queue.length = 0
    },
  }
}
