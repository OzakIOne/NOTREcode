/**
 * The marks Find in thread paints on a thread's timeline (dshfiles' `revealFindHit`, MIT, `@dshfiles/chat`
 * `find-reveal.ts`): every occurrence of the query in the loaded rows, the current one stronger, as CSS Custom
 * Highlights so a redraw of the timeline cannot lose or duplicate a wrapping element. The look is the design preset's
 * (`::highlight(mao-find)` and `mao-find-current`).
 *
 * It searches the rows as they are drawn, not the message's stored parts: Markdown renders the text a reader sees, and a
 * selection's text differs from its source (line breaks, inline code). A query occurrence inside one message is numbered
 * in reading order, which is what the find bar's `occurrence` names.
 */

const findHighlights = { all: 'mao-find', current: 'mao-find-current' } as const

/** One view painting marks: its own token, so closing one thread's bar never clears another tab's marks. */
export interface MarkOwner {
  readonly mark: symbol
}

const messageSelector = '[data-message-id]'

/** The page's highlight registry; absent where the browser has no CSS Custom Highlights (the marks are then skipped). */
const registry = (): HighlightRegistry | undefined => ('CSS' in globalThis && 'highlights' in globalThis.CSS ? globalThis.CSS.highlights : undefined)

/** One highlight name's ranges, one set per view painting on it, so two thread tabs never clear each other's marks. */
const owned = new Map<string, Map<MarkOwner, ReadonlyArray<Range>>>()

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
 * Paints the query's occurrences under `root`, and the `occurrence`-th one of `messageId` stronger. Answers whether the
 * current one was found, which a caller retries while the row it names is still being drawn.
 */
const paintFind = (input: {
  readonly root: Element
  readonly owner: MarkOwner
  readonly query: string
  readonly messageId: string
  readonly occurrence: number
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
  return current !== undefined
}

/** Drops one view's marks (the bar closed, the tab left the thread). */
const clearFind = (owner: MarkOwner): void => {
  paint({ name: findHighlights.all, owner, ranges: [] })
  paint({ name: findHighlights.current, owner, ranges: [] })
}

/** Painting and reading Find in thread's marks. */
export class FindMarks {
  static readonly paint = paintFind
  static readonly clear = clearFind
}
