import { QuoteMarks } from '@maocode/web-plugin/quote-marks'
import { Effect } from 'effect'

/** How long a reveal waits for the opened row to be drawn: the row opens through the timeline's facts, a frame or two. */
const revealWaitMs = 2_000

/** How long a message reveal waits: a thread opened for it reads its newest page first. */
const messageWaitMs = 6_000

/**
 * A group's line pressed (`page.timeline.tool.reveal`): the call `callId` opens through the thread view, then this
 * scrolls its row in the scroller `root` into view and washes its head with the highlight a quote's reveal uses. Loaded
 * with the first reveal, so a page that never opens a group carries none of it. Answers whether the row was drawn.
 */
/** The first element matching `selector` in the scroller `root`, once drawn, within `waitMs`. */
const drawnRow = (input: { readonly root: string; readonly selector: string; readonly waitMs: number }): Effect.Effect<Element | undefined> =>
  Effect.callback<Element>(resume => {
    const scroller = document.getElementById(input.root)
    if (scroller === null) return
    const found = scroller.querySelector(input.selector)
    if (found !== null) return resume(Effect.succeed(found))
    const observer = new MutationObserver(() => {
      const row = scroller.querySelector(input.selector)
      if (row === null) return
      observer.disconnect()
      resume(Effect.succeed(row))
    })
    observer.observe(scroller, { childList: true, subtree: true })
    return Effect.sync(() => observer.disconnect())
  }).pipe(
    Effect.timeout(input.waitMs),
    Effect.orElseSucceed(() => undefined),
  )

const wash = (input: { readonly row: Element | undefined; readonly part: string }): boolean => {
  if (input.row === undefined) return false
  input.row.scrollIntoView({ block: 'center', behavior: 'smooth' })
  QuoteMarks.flash({ element: input.row.querySelector(input.part) ?? input.row })
  return true
}

const reveal = (input: { readonly root: string; readonly callId: string }): Effect.Effect<boolean> =>
  drawnRow({ root: input.root, selector: `[data-call="${CSS.escape(input.callId)}"]:has([data-part="tool-body"])`, waitMs: revealWaitMs }).pipe(
    Effect.map(row => wash({ row, part: '[data-part="tool-head"]' })),
  )

/**
 * The Media viewer's Jump to message (`page.timeline.message.reveal`): the message row scrolled into view and washed.
 * A thread just opened reads its messages first, so it waits longer than a group's reveal.
 */
const revealMessage = (input: { readonly root: string; readonly messageId: string }): Effect.Effect<boolean> =>
  drawnRow({ root: input.root, selector: `[data-message-id="${CSS.escape(input.messageId)}"]`, waitMs: messageWaitMs }).pipe(
    Effect.map(row => wash({ row, part: '[data-part="message-body"]' })),
  )

/** `page.timeline.turn.reveal`: what plugins draw under the turn `runId`, its live slot while it runs, else its footer. */
const revealTurn = (input: { readonly root: string; readonly runId: string }): Effect.Effect<boolean> =>
  drawnRow({ root: input.root, selector: `[data-turn-run="${CSS.escape(input.runId)}"]`, waitMs: revealWaitMs }).pipe(
    Effect.map(row => wash({ row, part: ':scope > *' })),
  )

export class CallReveal {
  static readonly reveal = reveal
  static readonly revealTurn = revealTurn
  static readonly revealMessage = revealMessage
}
