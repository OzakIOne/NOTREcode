import { Option, Schema } from 'effect'
import { reloadReadingTtlMs } from './reload-scroll.ts'

/**
 * The widths the thread panel's late seats had when this device last drew the thread. The header's launcher strip is the
 * one it keeps today: it holds a single icon until the plugins' kinds register, a render after the first frame, and the
 * frame reserves the width the strip takes once they have. `ReloadIsland` keeps the timeline island's height the same
 * way, and this reading is kept alike: per thread, per window width, and only for `reloadReadingTtlMs`.
 *
 * What is measured is the box a seat's own children draw, from the first to the last, so the floor this reading puts
 * under a seat is never measured back into it: a seat whose content shrank stops reserving the old width.
 */
const key = 'notrecode.thread-kept-segments'

/** Each seat, by the name the panel and the reading give it. */
const seats = { launchers: '[data-part="thread-launchers"]' } as const

const Entry = Schema.Struct({
  threadId: Schema.String,
  width: Schema.Number,
  segments: Schema.Record(Schema.String, Schema.Number),
  savedAt: Schema.Number,
})
type Entry = typeof Entry.Type
const decode = Schema.decodeUnknownOption(Schema.fromJsonString(Entry))

/** A seat's width in px, by the name the panel and this reading give it. */
type Widths = Readonly<Record<string, number>>

const drawn = (segments: Readonly<Record<string, number>>) => {
  const kept: Record<string, number> = {}
  for (const [seat, width] of Object.entries(segments)) if (Number.isFinite(width) && width > 0) kept[seat] = Math.round(width * 10) / 10
  return kept
}

/** What of a reading still holds for this thread, in this window, now; null when nothing does. */
const retained = (entry: Entry, threadId: string, width: number, now: number): Widths | null => {
  const age = now - entry.savedAt
  if (threadId === '' || entry.threadId !== threadId || entry.width !== width || age < 0 || age >= reloadReadingTtlMs) return null
  const kept = drawn(entry.segments)
  return Object.keys(kept).length === 0 ? null : kept
}

const read = (threadId: string, now: number): Widths => {
  try {
    const entry = Option.getOrNull(decode(globalThis.sessionStorage?.getItem(key)))
    return entry === null ? {} : (retained(entry, threadId, globalThis.innerWidth, now) ?? {})
  } catch {
    return {}
  }
}

/**
 * From a seat's first drawn child to its last: the seat's own padding, and a floor under it, take no part. A seat whose
 * host passes the box on (`display: contents`) has no box of its own, so its children are measured where they are drawn;
 * a menu or a tip that hangs off the row takes no part either (it has no offset parent).
 */
const extent = (seat: Element): number => {
  let left = Number.POSITIVE_INFINITY
  let right = Number.NEGATIVE_INFINITY
  for (const child of seat.querySelectorAll('*')) {
    const box = child.getBoundingClientRect()
    if (!(child instanceof HTMLElement) || child.offsetParent === null) continue
    if (box.width <= 0 || box.height <= 0) continue
    left = Math.min(left, box.left)
    right = Math.max(right, box.right)
  }
  return right > left ? right - left : 0
}

const of = (panel: Element, selector: string): number => {
  const seat = panel.querySelector(selector)
  return seat === null ? 0 : extent(seat)
}

/** What one panel's seats are drawn at now: the widths the next page's first frame reserves. */
const ofPanel = (panel: Element) => {
  const measured: Record<string, number> = {}
  for (const [seat, selector] of Object.entries(seats)) measured[seat] = of(panel, selector)
  return drawn(measured)
}

const save = (panels: Iterable<Element>, now: number) => {
  try {
    for (const panel of panels) {
      const threadId = panel.getAttribute('data-thread-panel') ?? ''
      const segments = ofPanel(panel)
      if (threadId === '' || Object.keys(segments).length === 0) continue
      globalThis.sessionStorage?.setItem(key, JSON.stringify({ threadId, width: globalThis.innerWidth, segments, savedAt: now }))
      return
    }
    globalThis.sessionStorage?.removeItem(key)
  } catch {
    // Storage can be disabled: the next page then draws the seats as it finds them.
  }
}

export const KeptSegments = { read, retained, save }
