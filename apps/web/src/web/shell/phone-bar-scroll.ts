import { Effect, type Scope, Stream } from 'effect'

/** How far a finger scrolls the thread up before the bar folds: a nudge does not. */
const foldAfter = 160
/** How far down brings it back: at once to the eye, yet more than a finger's tremble on the way up (Headroom's tolerance). */
const returnAfter = 8
/** How far a finger goes to the right for the bar to return, clearly more across than up or down. */
const swipeAfter = 56

/** A box under the finger that still scrolls back to its start (a code block, a table): a swipe there is its own. */
const scrollsBack = (from: EventTarget | null) => {
  for (let at = from instanceof Element ? from : null; at !== null; at = at.parentElement) if (at.scrollLeft > 0) return true
  return false
}

/**
 * `hides: 'scroll'`: folds the bar to its handle as a finger scrolls the thread up, and brings it back as soon as it
 * scrolls down, on a press of the handle, on a swipe to the right, at the thread's end and on another view. A bar brought
 * back folds again on the next real scroll up. The thread also moves its own offset (a page landing above, a jump to the end),
 * so only a scroll that goes the way of the last touch or wheel counts.
 */
export const PhoneBarScroll = {
  follow: (nav: Element, changes: Stream.Stream<unknown>): Effect.Effect<never, never, Scope.Scope> =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const listening = new AbortController()
        const options = { capture: true, passive: true, signal: listening.signal }
        let last: { readonly target: Element; readonly top: number } | undefined
        let finger: number | undefined
        let way = 0
        // Where the reader's own scrolls led since the bar came back, and the furthest up they went: a finger's tremble
        // loses nothing.
        let travelled = 0
        let highest = 0
        const show = () => {
          travelled = highest = 0
          nav.removeAttribute('data-hidden')
        }
        const heads = (by: number) => {
          if (by !== 0) way = Math.sign(by)
        }
        let swipe: { readonly x: number; readonly y: number } | undefined
        document.addEventListener(
          'touchstart',
          event => {
            const touch = event.touches[0]
            finger = touch?.clientY
            const own = event.touches.length === 1 && nav.hasAttribute('data-hidden') && !scrollsBack(event.target)
            swipe = own && touch !== undefined ? { x: touch.clientX, y: touch.clientY } : undefined
          },
          options,
        )
        document.addEventListener(
          'touchmove',
          event => {
            const touch = event.touches[0]
            const at = touch?.clientY
            if (at !== undefined && finger !== undefined) heads(finger - at)
            finger = at
            if (touch === undefined || swipe === undefined) return
            const across = touch.clientX - swipe.x
            // Dragging a text selection's end is no swipe.
            if (across < swipeAfter || across < 2 * Math.abs(touch.clientY - swipe.y) || document.getSelection()?.isCollapsed === false) return
            swipe = undefined
            show()
          },
          options,
        )
        document.addEventListener('wheel', event => heads(event.deltaY), options)
        document.addEventListener(
          'scroll',
          event => {
            const target = event.target
            if (!(target instanceof Element) || !target.matches('#thread-view [data-part="thread-scroll"]')) return
            const top = target.scrollTop
            const by = last?.target === target ? top - last.top : 0
            last = { target, top }
            // The thread scrolls from its end (column-reverse): the offset is 0 there and negative above it.
            if (top >= -1) return show()
            if (by === 0 || Math.sign(by) !== way) return
            travelled += by
            highest = Math.min(highest, travelled)
            if (travelled - highest >= returnAfter) show()
            else if (travelled <= -foldAfter) nav.setAttribute('data-hidden', '')
          },
          options,
        )
        nav.addEventListener(
          'click',
          event => {
            const handle = event.target instanceof Element ? event.target.closest('[data-phone-bar-show]') : null
            if (handle === null) return
            const byKey = handle.matches(':focus-visible')
            show()
            // The handle leaves with the press: a keyboard goes on from the first place.
            if (byKey) nav.querySelector<HTMLElement>('[data-phone-nav-item]')?.focus()
          },
          { signal: listening.signal },
        )
        return {
          show,
          stop: () => {
            listening.abort()
            show()
          },
        }
      }),
      ({ stop }) => Effect.sync(stop),
    ).pipe(
      Effect.flatMap(({ show }) => Stream.runForEach(changes, () => Effect.sync(show))),
      Effect.andThen(Effect.never),
    ),
}
