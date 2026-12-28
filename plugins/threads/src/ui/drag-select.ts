import { ScrollPlace } from '@notrecode/web-plugin/scroll-place'
import { Effect, Queue, Stream } from 'effect'

/**
 * The band a mouse draws across the thread list's rows, and the fold an archive leaves behind. A press that travels past
 * `slop` over the rows becomes a band (Finder's rubber band): the rows it passes join the list's own selection, in the
 * order the list draws them, and Escape puts back what the press found (macOS Finder, Linear's issue list).
 *
 * Mouse and pen only: a finger keeps the list's scroll, its long press and its swipe (`apps/web/src/web/shell/row-press.ts`),
 * and nothing here listens while the phone's landing draws (`compact`). A press that starts on a control, a field or the
 * row's own drag handle keeps its present meaning, and outside selection mode a plain drag on a row is still the layout
 * drag it was (`pressedRow`), which is why the band only exists inside selection mode.
 */

/** What a drag reports: the row it began on, the rows it covers (and whether Shift or Cmd adds), and how it ended. */
export type BandStep =
  | { readonly _tag: 'Began'; readonly row: string }
  /** `rows`: the drawn rows between the press and the pointer now, in the drawn order, the two ends included. */
  | { readonly _tag: 'Passed'; readonly rows: ReadonlyArray<string>; readonly add: boolean }
  | { readonly _tag: 'Ended' }
  | { readonly _tag: 'Cancelled' }

/** The rules the band keeps, and the stream of pointer events it reads them from. */
export class DragBand {
  /** How far a press travels before it becomes a band: a click, or a nudge under a hand, stays a click. */
  static readonly slop = 6

  /** How close to its top or bottom edge the pointer scrolls the list, and how far each frame. */
  static readonly edgeReach = 28
  static readonly edgeStep = 12

  /**
   * What a press may not start a band on: a control, a field, a checkbox's label or a drag handle keeps the meaning it
   * has today. The exception is the row's own whole-row control (`data-row-select`), the one a press already drags the
   * thread into the layout with: outside selection mode it still does that, and inside it this class's band is what it
   * draws.
   */
  static readonly keepsItsMeaning =
    'button:not([data-row-select]), a, input, textarea, select, label, summary, [role="button"], [role="checkbox"], [data-drag-handle], [contenteditable="true"], [contenteditable=""]'

  /** Whether a press on `target` may begin a band: not on a control, and only on a row. */
  static readonly startsOn = (target: EventTarget | null): boolean => {
    if (!(target instanceof Element) || target.closest(DragBand.keepsItsMeaning) !== null) return false
    return target.closest('[data-thread]') !== null
  }

  /** The thread the row around `target` stands for: a row kind's id attribute is the list's own `data-thread`. */
  static readonly rowOf = (target: EventTarget | null): string | undefined =>
    target instanceof Element ? (target.closest('[data-thread]')?.getAttribute('data-thread') ?? undefined) : undefined

  /**
   * The rows a person can pick right now, in the order the list draws them: every drawn row carries the pick label the
   * selection mode gives it, and a row hidden in a folded section, a subagent's row or a row of another grouping simply is
   * not there. This is the one source of the band's order — the drawn list itself — because the view's own walk (`order`)
   * is built from closures only the view has, and a second copy of that arithmetic is what let a drag take rows the
   * person never saw.
   */
  static readonly drawn = (): ReadonlyArray<string> =>
    [...document.querySelectorAll('#threads li[data-thread]:not([data-child-of])')]
      .filter(row => row.querySelector('[data-pick]') !== null)
      .map(row => row.getAttribute('data-thread') ?? '')
      .filter(id => id !== '')

  /** The rows between the one a band began on and the one it reached, inclusive, in the order the list drew them. */
  static readonly between = (order: ReadonlyArray<string>, from: string, to: string): ReadonlyArray<string> => {
    const start = order.indexOf(from)
    const end = order.indexOf(to)
    if (start === -1 || end === -1) return []
    return order.slice(Math.min(start, end), Math.max(start, end) + 1)
  }

  /**
   * The selection a band leaves: its own rows, or those added to what the press found while Shift or Cmd is held, never
   * more than `cap` rows (the batch's own limit).
   */
  static readonly selection = (input: {
    readonly base: ReadonlyArray<string>
    readonly band: ReadonlyArray<string>
    readonly add: boolean
    readonly cap: number
  }): ReadonlyArray<string> => [...new Set(input.add ? [...input.base, ...input.band] : input.band)].slice(0, input.cap)

  /** Whether the person asked for less motion: the fold is then left out, the notice is not. */
  static readonly reducedMotion = (): boolean => globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true

  /** How long the archived rows take to fold into one stack: 200 ms, or nothing at all under a Reduce Motion request. */
  static readonly foldMillis = (reduced: boolean = DragBand.reducedMotion()): number => (reduced ? 0 : 200)

  /** The one notice a batch leaves: the count once, in the words a person reads, and the row that could not go. */
  static readonly notice = (input: { readonly count: number; readonly refusal: { readonly title: string; readonly reason: string } | null }): string => {
    const counted = `${input.count} thread${input.count === 1 ? '' : 's'} archived`
    if (input.refusal === null) return counted
    if (input.count === 0) return `Could not archive “${input.refusal.title}”: ${input.refusal.reason}`
    return `${counted}, but “${input.refusal.title}” could not be: ${input.refusal.reason}`
  }

  /**
   * The release that ended a band is not also a click on the row it began on: that click is dropped, as a long press's
   * release is (`row-press.ts`), so selecting three rows never opens one of them. It is armed at the release and taken away
   * in the task after it, so a drag never eats the next real press (Archive selected), and an Escape with the button still
   * held still swallows the click its own release sends.
   */
  static readonly swallowClick = (): void => {
    // oxlint-disable-next-line antislop/no-passthrough-variable -- a snapshot: the timer below can end after its page closed.
    const page = document
    const swallow = (event: Event) => {
      if (!event.isTrusted) return
      event.preventDefault()
      event.stopPropagation()
      page.removeEventListener('click', swallow, { capture: true })
    }
    page.addEventListener('click', swallow, { capture: true })
    globalThis.setTimeout(() => page.removeEventListener('click', swallow, { capture: true }), 0)
  }

  /**
   * The pointer events one band reads, from the press to the release, on one queue in arrival order. Listening starts
   * with the stream, which exists only while the list offers its selection mode.
   */
  static readonly steps: Stream.Stream<BandStep> = Stream.callback<BandStep>(queue =>
    Effect.acquireRelease(
      Effect.sync(() => {
        let anchor: { readonly row: string; readonly x: number; readonly y: number } | null = null
        /** A band is drawn now, and the modifier it reads was last seen on a move or a key. */
        let banding = false
        /** A band ran during this press: its release is not also a click on the row it began on. */
        let ranBand = false
        /** Escape ended the band: the press goes nowhere until the person lets go. */
        let dropped = false
        let reported: string | undefined
        let scroller: HTMLElement | null = null
        let frame = 0
        let atX = 0
        let atY = 0
        let addHeld = false
        const island = () => document.getElementById('thread-list-island')
        const tell = (step: BandStep) => Queue.offerUnsafe(queue, step)
        /** The rows of the band from the press to `row`, from the drawn list itself: a hidden row is in no screen. */
        const report = (row: string, add: boolean) => tell({ _tag: 'Passed', rows: DragBand.between(DragBand.drawn(), anchor?.row ?? row, row), add })
        /** The row under the pointer now, reported once: the pointer passes rows faster than it moves events. */
        const passedAt = (x: number, y: number, add: boolean) => {
          const row = DragBand.rowOf(document.elementFromPoint(x, y))
          if (row === undefined || row === reported) return
          reported = row
          report(row, add)
        }
        /** Near an edge the list scrolls itself, a frame at a time, and the band grows with what comes into view. */
        const scroll = () => {
          frame = 0
          if (!banding || scroller === null) return
          const box = scroller.getBoundingClientRect()
          const down = atY > box.bottom - DragBand.edgeReach
          const up = atY < box.top + DragBand.edgeReach
          if (!down && !up) return
          ScrollPlace.by(scroller, down ? DragBand.edgeStep : -DragBand.edgeStep)
          passedAt(atX, atY, addHeld)
          frame = globalThis.requestAnimationFrame(scroll)
        }
        const start = (event: PointerEvent) => {
          if (event.button !== 0 || (event.pointerType !== 'mouse' && event.pointerType !== 'pen')) return
          if (!DragBand.startsOn(event.target)) return
          const row = DragBand.rowOf(event.target)
          if (row === undefined) return
          anchor = { row, x: event.clientX, y: event.clientY }
          scroller = event.target instanceof Element ? ScrollPlace.boxOf(event.target) : null
          banding = false
          ranBand = false
          dropped = false
          reported = undefined
          atX = event.clientX
          atY = event.clientY
        }
        const move = (event: PointerEvent) => {
          if (anchor === null || dropped) return
          atX = event.clientX
          atY = event.clientY
          addHeld = event.shiftKey || event.metaKey || event.ctrlKey
          if (!banding) {
            if (Math.hypot(event.clientX - anchor.x, event.clientY - anchor.y) <= DragBand.slop) return
            banding = true
            ranBand = true
            // A drag across text would select it instead, and the row's own label is what the person is dragging over.
            event.preventDefault()
            document.getSelection()?.removeAllRanges()
            island()?.setAttribute('data-banding', '')
            tell({ _tag: 'Began', row: anchor.row })
            reported = anchor.row
            report(anchor.row, addHeld)
          }
          passedAt(atX, atY, addHeld)
          if (frame === 0) frame = globalThis.requestAnimationFrame(scroll)
        }
        /** The press is over: the band is told, and the click its release sends is dropped when a band ran. */
        const release = (step: 'Ended' | 'Cancelled') => {
          if (anchor === null) return
          if (banding) tell({ _tag: step })
          if (ranBand) DragBand.swallowClick()
          anchor = null
          banding = false
          ranBand = false
          dropped = false
          reported = undefined
          island()?.removeAttribute('data-banding')
          if (frame !== 0) globalThis.cancelAnimationFrame(frame)
          frame = 0
        }
        const up = (event: PointerEvent) => {
          if (event.type === 'pointercancel') return release('Cancelled')
          if (event.button !== 0) return
          release('Ended')
        }
        /**
         * Escape during the band: the selection goes back to what the press found, and the row it began on never opens —
         * the press stays held (so its release is the one that clicks) but nothing more is drawn or told.
         */
        const key = (event: KeyboardEvent) => {
          if (event.key === 'Escape') {
            if (!banding) return
            event.preventDefault()
            tell({ _tag: 'Cancelled' })
            banding = false
            dropped = true
            island()?.removeAttribute('data-banding')
            if (frame !== 0) globalThis.cancelAnimationFrame(frame)
            frame = 0
            return
          }
          // Shift or Cmd pressed or let go while the pointer rests on a row: the band follows it at once.
          if (!banding || (event.key !== 'Shift' && event.key !== 'Meta' && event.key !== 'Control')) return
          addHeld = event.shiftKey || event.metaKey || event.ctrlKey
          const row = DragBand.rowOf(document.elementFromPoint(atX, atY)) ?? reported
          if (row !== undefined) report(row, addHeld)
        }
        document.addEventListener('pointerdown', start, { passive: true })
        document.addEventListener('pointermove', move)
        document.addEventListener('pointerup', up, { passive: true })
        document.addEventListener('pointercancel', up, { passive: true })
        document.addEventListener('keydown', key, { capture: true })
        document.addEventListener('keyup', key, { capture: true })
        return () => {
          document.removeEventListener('pointerdown', start)
          document.removeEventListener('pointermove', move)
          document.removeEventListener('pointerup', up)
          document.removeEventListener('pointercancel', up)
          document.removeEventListener('keydown', key, { capture: true })
          document.removeEventListener('keyup', key, { capture: true })
          if (frame !== 0) globalThis.cancelAnimationFrame(frame)
        }
      }),
      stop => Effect.sync(stop),
    ).pipe(Effect.andThen(Effect.never)),
  )
}
