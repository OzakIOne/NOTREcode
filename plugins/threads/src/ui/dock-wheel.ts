import { Mount } from '@effect/ui'
import { ScrollPlace } from '@notrecode/web-plugin/scroll-place'
import { Effect, Stream } from 'effect'

/**
 * The wheel over the composer dock scrolls the thread (owner, ask z6m0rs69: "its sometimes hard to scroll if my cursor is
 * on a question content"). The dock sits under the messages, beside their scroller and not inside it, so a wheel over a
 * question card had no scrolling box to reach and did nothing. A box under the pointer that really overflows (a long
 * batch's questions, the own-answer text) keeps its wheel; otherwise the wheel goes to the thread's scroller, as a
 * wheel over the messages would.
 */

/** A box under the pointer that scrolls on its own: it overflows on the wheel's axis and lets its content scroll. */
const scrolls = (element: Element) => {
  if (element.scrollHeight <= element.clientHeight + 1) return false
  const overflow = getComputedStyle(element).overflowY

  return overflow === 'auto' || overflow === 'scroll' || element instanceof HTMLTextAreaElement
}

/** Whether a box from `target` up to the dock, the dock included, scrolls on its own. */
const ownScroll = (target: Element | null, dock: Element) => {
  for (let node = target; node !== null; node = node.parentElement) {
    if (scrolls(node)) return true
    if (node === dock) return false
  }

  return false
}

/** A wheel's vertical distance in pixels, whether it counts pixels, lines or pages. */
const pixels = (event: WheelEvent, page: number) =>
  event.deltaMode === WheelEvent.DOM_DELTA_LINE ? event.deltaY * 16 : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? event.deltaY * page : event.deltaY

/** Passes the dock's wheel on to the thread's scroller (`[data-part="thread-scroll"]` of the same conversation). */
export const DockWheel = Mount.makeStream('DockWheel', { args: {} }, (dock: HTMLElement) =>
  Stream.callback<never>(() =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const onWheel = (event: WheelEvent) => {
          // A pinch or ⌘/Ctrl + wheel zooms, a sideways wheel pans: neither is a scroll of the thread.
          if (event.ctrlKey || event.metaKey || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return
          if (ownScroll(event.target instanceof Element ? event.target : null, dock)) return
          const scroller = dock.closest('[data-part="conversation"]')?.querySelector<HTMLElement>('[data-part="thread-scroll"]')
          if (scroller == null) return
          event.preventDefault()
          ScrollPlace.by(scroller, pixels(event, scroller.clientHeight))
        }
        dock.addEventListener('wheel', onWheel, { passive: false })

        return onWheel
      }),
      onWheel => Effect.sync(() => dock.removeEventListener('wheel', onWheel)),
    ).pipe(Effect.andThen(Effect.never)),
  ),
)
