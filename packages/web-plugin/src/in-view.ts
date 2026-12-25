import { Effect, Queue, Stream } from 'effect'

/**
 * Scrolls `mark` into view inside `anchor`'s own scrolling track (`block: 'nearest'`), without calling `scrollIntoView`
 * which on iOS Safari can also scroll ancestor scrollers (the transcript or the viewport).
 */
const revealInTrack = (anchor: HTMLElement, mark: HTMLElement): void => {
  let track: HTMLElement | null = mark.parentElement
  while (track !== null && track !== anchor.parentElement) {
    const overflow = getComputedStyle(track).overflowY
    if ((overflow === 'auto' || overflow === 'scroll') && track.scrollHeight > track.clientHeight) {
      const trackBox = track.getBoundingClientRect()
      const markBox = mark.getBoundingClientRect()
      if (markBox.top < trackBox.top) track.scrollTop += markBox.top - trackBox.top
      else if (markBox.bottom > trackBox.bottom) track.scrollTop += markBox.bottom - trackBox.bottom
      return
    }
    if (track === anchor) break
    track = track.parentElement
  }
}

/**
 * The mark in view of an anchored rail: the last mark whose target's top has passed the line, read on scroll once per
 * frame from the scroll box the rail sits beside. A column-reverse scroller (a transcript) counts its end from
 * scrollTop 0; any other scroller counts it from its scroll height. At the end the last mark is in view even when its
 * target sits below the line, provided `atEnd` confirms the end of the whole thread is loaded; above the first loaded
 * mark that mark (else the first mark) is in view. The ids are the rail's own marks; when the id changes, or when the
 * rail resizes after layout settles, the rail scrolls that mark into its own track only.
 * Shared by the thread turn rail and the changelog's day rail (rule 15: one reader for both).
 */
export const watchInView = (
  anchor: HTMLElement,
  options: {
    readonly scroller: () => HTMLElement | null
    readonly marks: string
    readonly targetOf: (mark: HTMLElement) => HTMLElement | null
    readonly idOf: (mark: HTMLElement) => string
    readonly line: (scroller: HTMLElement) => number
    /** Whether the scroller's bottom holds the newest end of the list (default: true). False on an older jumped page. */
    readonly atEnd?: (scroller: HTMLElement) => boolean
  },
): Stream.Stream<string> =>
  Stream.callback<string>(queue =>
    Effect.gen(function* () {
      // The scroll box is found on each read: the rail can mount before it sits in its panel.
      const scrollerOf = options.scroller
      let frame = 0
      let last = ''
      let lastMark: HTMLElement | null = null
      const read = () => {
        frame = 0
        const scroller = scrollerOf()
        if (scroller === null) return
        const marks = anchor.querySelectorAll<HTMLElement>(options.marks)
        const line = options.line(scroller)
        let current = ''
        let currentMark: HTMLElement | null = null
        let firstLoaded = ''
        let firstLoadedMark: HTMLElement | null = null
        for (const mark of marks) {
          const target = options.targetOf(mark)
          if (target === null) continue
          if (firstLoaded === '') {
            firstLoaded = options.idOf(mark)
            firstLoadedMark = mark
          }
          if (target.getBoundingClientRect().top <= line) {
            current = options.idOf(mark)
            currentMark = mark
          }
        }
        // Scrolled to the end: the last mark is in view even when its target sits below the line, unless newer rows exist beyond the loaded window.
        const fromEnd =
          getComputedStyle(scroller).flexDirection === 'column-reverse'
            ? Math.abs(scroller.scrollTop)
            : scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop
        if (fromEnd <= 2 && (options.atEnd === undefined || options.atEnd(scroller))) {
          const end = marks[marks.length - 1]
          if (end !== undefined) {
            current = options.idOf(end)
            currentMark = end
          }
        }
        // Scrolled above the first loaded mark: that mark is in view, else the rail's first mark.
        if (current === '') {
          const fallback = firstLoadedMark ?? marks[0]
          if (fallback !== undefined) {
            current = firstLoaded === '' ? options.idOf(fallback) : firstLoaded
            currentMark = fallback
          }
        }
        if (current !== last) {
          last = current
          lastMark = currentMark
          Queue.offerUnsafe(queue, current)
          // Keep the active mark inside the rail's own track; a hidden rail keeps its scroll untouched.
          if (anchor.offsetParent !== null && currentMark !== null) revealInTrack(anchor, currentMark)
        } else {
          lastMark = currentMark
        }
      }
      const schedule = () => {
        if (frame === 0) frame = requestAnimationFrame(read)
      }
      // A scroll does not bubble: the capture phase hears the scroller's, whichever box it is by then.
      const onScroll = (event: Event) => {
        if (event.target === scrollerOf()) schedule()
      }
      // A new mark or a target drawn moves the line too, without a scroll: one read per frame at most. The rest of the
      // page (a thread list whose rows change while agents write) moves nothing here, and a read measures every target.
      const changed = new MutationObserver(records => {
        const scroller = scrollerOf()
        const ours = (target: Node) => anchor.contains(target) || target.contains(anchor) || scroller?.contains(target) === true
        if (records.some(record => ours(record.target))) schedule()
      })
      // On a phone, CSS anchor positioning can shrink the rail after its first read: re-align the active mark when it resizes.
      const resized =
        typeof ResizeObserver === 'undefined'
          ? null
          : new ResizeObserver(() => {
              if (anchor.offsetParent !== null && lastMark !== null && lastMark.isConnected) revealInTrack(anchor, lastMark)
            })
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          document.addEventListener('scroll', onScroll, { capture: true, passive: true })
          changed.observe(document.body, { childList: true, subtree: true })
          resized?.observe(anchor)
          schedule()
        }),
        () =>
          Effect.sync(() => {
            document.removeEventListener('scroll', onScroll, { capture: true })
            changed.disconnect()
            resized?.disconnect()
            if (frame !== 0) cancelAnimationFrame(frame)
          }),
      )
      return yield* Effect.never
    }),
  )
