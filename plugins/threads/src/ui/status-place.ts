import { css } from '@notrecode/design/css'
import { Effect, type Scope } from 'effect'

/**
 * Where the open Status box sits: right on the thread's one line, which stays in sight under it (RM-5). The line is not
 * always at the same height: a running turn lists its subagents under it, a message arrives, the reader scrolls. So the
 * box follows the line while it is open, through one CSS variable on the box itself; folded, nothing is watched.
 */

/** How far over the composer's column the box ends; unset, the line is out of sight and the box ends right on the gutter of the button back to the newest message (`thread-edge.ts`), with no gap for a sliver of text to show through. */
const overVariable = '--status-over'

/** How tall the open box may grow before it would cover the thread's header: an approval card on the composer pushes it up. */
const roomVariable = '--status-room'

/** How tall the open box is, on the buttons of the composer's edge (`thread-edge.ts`): they stand on a phone's sheet. */
const sheetVariable = '--status-sheet'

/** The gap between the box and the thread's header over it. Under the box there is none: its foot stands on the line. */
const gap = 4

/** Two rows a finger can press: in a window too short for the box and what is under it, it still shows and scrolls. */
const leastRoom = 88

interface Edges {
  readonly top: number
  readonly bottom: number
}

/**
 * The box's distance over the column, or `null` when the line is out of sight; at most half the conversation, so the rows
 * keep room. Its foot lands on the line's own top edge: the line's card is filled and stands over the messages, so any
 * distance over it would draw a band of a message between the box and the line. A line with nothing to say takes no room
 * at all (`timeline-component.ts`, and its element is not even drawn then): the box rides past the column's edge row and
 * lands on the message box itself, so the strip the row's buttons float over keeps no message of its own either
 * (plans/17 Q67).
 */
const over = (options: { readonly line: Edges | null; readonly composer: Edges; readonly column: Edges; readonly conversation: Edges }): number | null => {
  const { line, composer, column, conversation } = options
  // Nothing to say, or no line at all: no lane stands under the box, so the message box itself is the edge it ends on.
  if (line === null || line.bottom <= line.top) return Math.round(column.top - composer.top)
  // In sight: it starts between the header and the composer's column, whose edge row it stands in at the newest message.
  const seen = line.top >= conversation.top && line.top <= column.top
  return seen ? Math.round(Math.min(column.top - line.top, (conversation.bottom - conversation.top) / 2)) : null
}

/** The room between the header and where the box ends, for a box `over` the column (`null`: the line is out of sight). */
const room = (options: { readonly over: number | null; readonly column: Edges; readonly conversation: Edges }): number =>
  Math.max(leastRoom, Math.floor(options.column.top - (options.over ?? 0) - options.conversation.top - gap))

/** The open box's look, put on it by `follow`: the page's first load carries only the rules that hide it folded. */
const styles = {
  /** The open box; with an approval up it stays in the flow, as the panel draws it. */
  box: css.class({
    // Every row draws a hairline over it; this lifts them all by one, so the first one's falls under the box's edge.
    '&[data-open]:not(:has([data-dock-approval]))::before': {
      content: '""',
      flex: 'none',
      $raw: { marginBottom: '-1px' },
    },
    '&[data-open]:not(:has([data-dock-approval]))': {
      position: 'absolute',
      // The composer's own edges (`columnBase`): the box is the rows' one frame, so its titles start where a bar's do.
      insetInline: '24px',
      // Right on the thread's line, wherever it is (`place` below); a line with nothing to say leaves the box on the
      // message box itself, so no text shows between the two.
      bottom: 'calc(var(--status-over, 0px) + 100%)',
      // The dock's gap to the card is not the box's: the measured distance is the whole of it.
      marginBottom: 0,
      zIndex: 3,
      // Never over the thread's header, however far a card on the composer pushes the box up (`place` measures it).
      maxHeight: 'min(40dvh, var(--status-room, 40dvh))',
      boxSizing: 'border-box',
      rowGap: 0,
      borderWidth: '1px',
      borderStyle: 'solid',
      borderColor: 'border',
      borderRadius: 'lg',
      backgroundColor: 'bg',
      boxShadow: 'raised',
    },
    '@container (inline-size < 768px)': {
      '&[data-open]:not(:has([data-dock-approval]))': { insetInline: '16px' },
    },
    // A phone gets a sheet over the message box: the overlay's few lines above it left no room for a row's actions.
    phoneLayout: {
      '&[data-open]:not(:has([data-dock-approval]))': {
        bottom: 0,
        insetInline: 0,
        // Under the page's dialogs and the palette (40), which open from it and over it.
        zIndex: 39,
        maxHeight: '70dvh',
        padding: 2,
        paddingTop: 0,
        borderInlineWidth: 0,
        borderBottomWidth: 0,
        borderBottomLeftRadius: 0,
        borderBottomRightRadius: 0,
        backgroundColor: 'bg-raised',
      },
    },
  }),
}

/** Keeps an open `status` box in its place until the scope closes. The panel loads this after the page (`FollowLine`). */
const follow = (status: HTMLElement): Effect.Effect<void, never, Scope.Scope> =>
  Effect.acquireRelease(
    Effect.sync(() => {
      status.classList.add(...styles.box.split(' '))
      const column = status.parentElement
      const conversation = status.closest<HTMLElement>('[data-part="conversation"]')
      if (column === null || conversation === null) return () => undefined
      const place = () => {
        // The line's place, not the line: a line with nothing to say is not drawn at all, and its lane takes no room.
        const lane = conversation.querySelector('[data-part="thread-lane"]')?.getBoundingClientRect()
        const edges = { column: column.getBoundingClientRect(), conversation: conversation.getBoundingClientRect() }
        // A message box that is not drawn leaves the box in the flow, where the panel drew it.
        const card = column.querySelector('[data-part="composer-card"]')?.getBoundingClientRect()
        const above = over({
          line: lane ?? null,
          composer: card ?? { top: edges.column.top, bottom: edges.column.bottom },
          ...edges,
        })
        status.style.setProperty(roomVariable, `${String(room({ over: above, ...edges }))}px`)
        if (above === null) status.style.removeProperty(overVariable)
        else status.style.setProperty(overVariable, `${String(above)}px`)
        const edge = column.querySelector<HTMLElement>('[data-part="thread-edge"]')
        if (edge === null) return
        edge.style.setProperty(sheetVariable, `${String(Math.ceil(status.getBoundingClientRect().height))}px`)
        // The row's buttons stand on the box's top edge while it is open (`thread-edge.ts`): the row needs the box's
        // height and the distance its foot rides over the column, or it would sit that far too low.
        edge.style.setProperty(overVariable, `${String(above ?? 0)}px`)
      }
      let frame = 0
      const later = () => {
        if (frame !== 0) return
        frame = requestAnimationFrame(() => {
          frame = 0
          place()
        })
      }
      const resized = new ResizeObserver(later)
      // The line moves between the Working row and its lane at rest, and rows come and go around it.
      const changed = new MutationObserver(later)
      const stop = () => {
        resized.disconnect()
        changed.disconnect()
        conversation.removeEventListener('scroll', later, true)
        cancelAnimationFrame(frame)
        frame = 0
      }
      const watch = () => {
        stop()
        if (!status.hasAttribute('data-open')) return
        resized.observe(column)
        resized.observe(status)
        resized.observe(conversation)
        changed.observe(conversation, { childList: true, subtree: true })
        // A scroll does not bubble: it is heard on its way down to the messages.
        conversation.addEventListener('scroll', later, { capture: true, passive: true })
        // Before the first frame of the open box, so it never opens in one place and jumps to another.
        place()
      }
      const toggled = new MutationObserver(watch)
      toggled.observe(status, { attributes: true, attributeFilter: ['data-open'] })
      watch()
      return () => {
        toggled.disconnect()
        stop()
      }
    }),
    release => Effect.sync(release),
  ).pipe(Effect.asVoid)

/** What had the focus when Status opened, read a frame later: a closing palette has given its own back by then. */
const opener = (statusId: string, fallback: string): Effect.Effect<string> =>
  Effect.callback(resume => {
    const frame = requestAnimationFrame(() => {
      const from = document.activeElement?.id ?? ''
      resume(Effect.succeed(from === '' || from === statusId ? fallback : from))
    })
    return Effect.sync(() => cancelAnimationFrame(frame))
  })

/** Gives the focus back to what opened Status, unless the person has moved it elsewhere (the message field). */
const leave = (statusId: string, openerId: string): void => {
  const at = document.activeElement
  if (at === null || at === document.body || document.getElementById(statusId)?.contains(at) === true) document.getElementById(openerId)?.focus()
}

/** A row of any band but the context strip: what the panel's "Nothing is running" sentence goes by too (`statusEmpty`). */
const rowSelector = '[data-ui-region] > [data-ui-item]:not([data-ui-item="core:context"]) :is(button, a, li, [data-banner-title])'

/** Whether no band in the box has a row. A box that is not on the page is not known to be empty. */
const empty = (statusId: string): boolean => {
  const status = document.getElementById(statusId)
  return status !== null && status.querySelector(rowSelector) === null
}

/** The open Status box: whether it has rows, where it sits, and where the focus comes from and goes back to. */
export const StatusPlace = { over, room, follow, opener, leave, empty } as const
