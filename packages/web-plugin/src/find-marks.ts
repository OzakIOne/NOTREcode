/**
 * The marks Find in thread paints on a thread's timeline (dshfiles' `revealFindHit`, MIT, `@dshfiles/chat`
 * `find-reveal.ts`): every occurrence of the query in the loaded rows, the current one stronger, as CSS Custom
 * Highlights so a redraw of the timeline cannot lose or duplicate a wrapping element. The look is the design preset's
 * (`::highlight(notre-find)` and `notre-find-current`).
 *
 * It searches the rows as they are drawn, not the message's stored parts: Markdown renders the text a reader sees, and a
 * selection's text differs from its source (line breaks, inline code). A query occurrence inside one message is numbered
 * in reading order, which is what the find bar's `occurrence` names.
 */

import { ScrollPlace } from './scroll-place.ts'

const findHighlights = { all: 'notre-find', current: 'notre-find-current' } as const

/** One view painting marks: its own token, so closing one thread's bar never clears another tab's marks. */
export interface MarkOwner {
  readonly mark: symbol
}

const messageSelector = '[data-message-id]'
/** A long message drawn as its first lines only (the timeline's "Show all N lines"). */
const foldedSelector = '[data-part="message-folded"]'

/** The page's highlight registry; absent where the browser has no CSS Custom Highlights (the marks are then skipped). */
const registry = (): HighlightRegistry | undefined => ('CSS' in globalThis && 'highlights' in globalThis.CSS ? globalThis.CSS.highlights : undefined)

/** One highlight name's ranges, one set per view painting on it, so two thread tabs never clear each other's marks. */
const owned = new Map<string, Map<MarkOwner, ReadonlyArray<Range>>>()

/** The jump whose word was brought into view, so a redraw of the same jump never scrolls the reader again. */
const revealed = new WeakMap<MarkOwner, number>()

const paint = (input: { readonly name: string; readonly owner: MarkOwner; readonly ranges: ReadonlyArray<Range> }): void => {
  const highlights = registry()
  if (highlights === undefined) return
  const byOwner = owned.get(input.name) ?? new Map<MarkOwner, ReadonlyArray<Range>>()
  owned.set(input.name, byOwner)
  if (input.ranges.length === 0) byOwner.delete(input.owner)
  else byOwner.set(input.owner, input.ranges)
  const all = [...byOwner.values()].flat()
  if (all.length === 0) highlights.delete(input.name)
  else highlights.set(input.name, new Highlight(...all))
}

/** The text nodes of one row, in reading order, with where each starts in the row's flat text. */
const textNodes = (block: Element): ReadonlyArray<{ readonly node: Text; readonly start: number }> => {
  const walker = block.ownerDocument.createTreeWalker(block, NodeFilter.SHOW_TEXT)
  const nodes: Array<{ node: Text; start: number }> = []
  let start = 0
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    if (!(node instanceof Text)) continue
    nodes.push({ node, start })
    start += node.data.length
  }
  return nodes
}

/** Every occurrence of `query` in `container`'s drawn text, as ranges, in reading order. */
const rangesIn = (container: Element, query: string): ReadonlyArray<Range> => {
  const needle = query.trim().toLowerCase()
  if (needle === '') return []
  const nodes = textNodes(container)
  let flat = ''
  const starts: Array<number> = []
  for (const { node, start } of nodes) {
    flat += node.data
    for (let index = 0; index < node.data.length; index += 1) starts.push(start + index)
  }
  const lower = flat.toLowerCase()
  const found: Array<Range> = []
  let at = lower.indexOf(needle)
  while (at !== -1) {
    const from = starts[at]
    const to = starts[at + needle.length - 1]
    const start = from === undefined ? undefined : nodes.findLast(entry => entry.start <= from)
    const end = to === undefined ? undefined : nodes.findLast(entry => entry.start <= to)
    if (from !== undefined && to !== undefined && start !== undefined && end !== undefined) {
      const range = container.ownerDocument.createRange()
      range.setStart(start.node, from - start.start)
      range.setEnd(end.node, to + 1 - end.start)
      found.push(range)
    }
    at = lower.indexOf(needle, at + needle.length)
  }
  return found
}

/**
 * Brings the current word into view when it is outside the pane, clear of the find bar and the composer: a message can
 * be taller than the page, so the row being placed does not mean the word is seen.
 */
const revealRange = (root: Element, range: Range): void => {
  const text = range.getBoundingClientRect()
  if (text.width === 0 && text.height === 0) return
  const box = root.getBoundingClientRect()
  const panel = root.closest('[data-thread-panel]') ?? root.ownerDocument
  const dock = panel.querySelector('[data-part="thread-find-dock"]')?.getBoundingClientRect()
  const composer = panel.querySelector('[data-part="composer-dock"]')?.getBoundingClientRect()
  const top = Math.max(box.top, dock !== undefined && dock.bottom > box.top && dock.top < box.bottom ? dock.bottom : box.top)
  const bottom = Math.min(box.bottom, composer !== undefined && composer.top < box.bottom && composer.bottom > box.top ? composer.top : box.bottom)
  if (text.top >= top && text.bottom <= bottom) return
  const margin = 12
  const delta = text.height >= bottom - top || text.top < top ? text.top - top - margin : text.bottom - bottom + margin
  ScrollPlace.by(root, delta)
}

/**
 * Paints the query's occurrences under `root`, and the `occurrence`-th one of `messageId` stronger. Answers whether the
 * current one was found, which a caller retries while the row it names is still being drawn. With `reveal`, the current
 * word is brought into view once for that `revealKey` (one jump), never after the reader scrolls away.
 */
const paintFind = (input: {
  readonly root: Element
  readonly owner: MarkOwner
  readonly query: string
  readonly messageId: string
  readonly occurrence: number
  readonly reveal?: boolean
  readonly revealKey?: number
}): boolean => {
  const needle = input.query.trim()
  if (needle === '') {
    paint({ name: findHighlights.all, owner: input.owner, ranges: [] })
    paint({ name: findHighlights.current, owner: input.owner, ranges: [] })
    return false
  }
  const messages = [...input.root.querySelectorAll(messageSelector)]
  const all: Array<Range> = []
  let current: Range | undefined
  for (const message of messages) {
    const found = rangesIn(message, needle)
    all.push(...found)
    if (message.getAttribute('data-message-id') === input.messageId) current = found[input.occurrence]
  }
  paint({ name: findHighlights.all, owner: input.owner, ranges: all })
  paint({ name: findHighlights.current, owner: input.owner, ranges: current === undefined ? [] : [current] })
  if (current !== undefined && input.reveal === true && input.revealKey !== undefined && revealed.get(input.owner) !== input.revealKey) {
    // Still folded: the word has no place of its own yet, so the caller comes back once the message is drawn open.
    if (current.startContainer.parentElement?.closest(foldedSelector) != null) return false
    revealed.set(input.owner, input.revealKey)
    revealRange(input.root, current)
  }
  return current !== undefined
}

/** Drops one view's marks (the bar closed, the tab left the thread). */
const clearFind = (owner: MarkOwner): void => {
  paint({ name: findHighlights.all, owner, ranges: [] })
  paint({ name: findHighlights.current, owner, ranges: [] })
  revealed.delete(owner)
}

/** Painting and reading Find in thread's marks. */
export class FindMarks {
  static readonly paint = paintFind
  static readonly clear = clearFind
}
