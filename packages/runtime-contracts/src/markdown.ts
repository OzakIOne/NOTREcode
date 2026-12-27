/**
 * The block shapes a Markdown answer draws, parsed once for every surface: the terminal renders rows from these blocks
 * (`markdownLines` in apps/tui) and the web renders elements from the same blocks (`markdownNodes` in web-plugin). Tables
 * (`Table`) and an item's own blocks (a table or a code block indented under it) are part of the one parse, so a nested
 * list or a table draws the same hierarchy on both (`plans/17` MD1).
 */

/** How a table column lines its cells up, from the table's own alignment row. */
export type Align = 'left' | 'center' | 'right'

/**
 * One list item: its text, then the lists indented under it, each counting from its own first number. `blocks` is set
 * when the text holds more than inline prose (a table or code indented under the item): the item then draws those
 * blocks instead of its text as one line.
 */
interface ListItem {
  readonly text: string
  readonly nested: ReadonlyArray<List>
  readonly blocks?: ReadonlyArray<Block>
}

/** `start` is the first item's number when an ordered list does not start at 1. */
export interface List {
  readonly _tag: 'List'
  readonly ordered: boolean
  readonly start?: number
  readonly items: ReadonlyArray<ListItem>
}

/** The block shapes both surfaces draw: enough Markdown for model answers, drawn as rows or elements (never `innerHTML`). */
export type Block =
  | { readonly _tag: 'Paragraph'; readonly text: string }
  | { readonly _tag: 'Heading'; readonly level: number; readonly text: string }
  | List
  | { readonly _tag: 'Code'; readonly language: string; readonly text: string; readonly open?: true }
  | { readonly _tag: 'Quote'; readonly text: string }
  /**
   * A block-level HTML comment whose first word names it (`<!--notreui ... -->`): never drawn as text, only by what a
   * plugin puts in `markdown.comment:<name>`. `open` marks one whose closing `-->` has not arrived yet (still streaming).
   */
  | { readonly _tag: 'Comment'; readonly name: string; readonly text: string; readonly open?: true }
  | {
      readonly _tag: 'Table'
      readonly header: ReadonlyArray<string>
      readonly align: ReadonlyArray<Align>
      readonly rows: ReadonlyArray<ReadonlyArray<string>>
    }

const fence = /^\s*(```|~~~)\s*([\w+-]*)\s*$/u
const listMarker = /^([ \t]*)([-*+]|\d{1,9}[.)])[ \t]+(.*)$/u
const heading = /^(#{1,6})\s+(.*)$/u
const quote = /^>\s?(.*)$/u
/** `state: failed`, `Before: …`: a shape a writer breaks on purpose, never a line a margin cut. */
const keyed = /^[A-Za-z][\w .'’-]{0,29}:(\s|$)/u
const delimiterCell = /^:?-+:?$/u
/** `<!--name`, the name right after the opener (`<!-- note -->` names nothing and stays text, as it always did). */
const commentOpener = /^ {0,3}<!--([A-Za-z][\w-]*)(?=\s|-->|$)(.*)$/u

/** One GFM table row: pipes split cells, a backslash keeps a literal pipe, unmatched cells pad to the header. */
const rowCells = (line: string): ReadonlyArray<string> => {
  const cells: Array<string> = []
  let cell = ''
  let escaped = false
  const trimmed = line.trim().replace(/^\|/u, '').replace(/\|$/u, '')
  for (const character of trimmed) {
    if (escaped) {
      cell += character === '|' ? '|' : `\\${character}`
      escaped = false
      continue
    }
    if (character === '\\') {
      escaped = true
      continue
    }
    if (character === '|') {
      cells.push(cell.trim())
      cell = ''
      continue
    }
    cell += character
  }
  cells.push((escaped ? `${cell}\\` : cell).trim())
  return cells
}

const alignOf = (cell: string): Align => {
  const left = cell.startsWith(':')
  const right = cell.endsWith(':')
  return left && right ? 'center' : right ? 'right' : 'left'
}

/** The `| :--- | ---: |` row that turns the line above into a table, with the same column count. */
const isDelimiter = (line: string, columns: number): boolean => {
  if (columns > 1 && !line.includes('|')) return false
  const cells = rowCells(line)
  return cells.length === columns && cells.every(cell => delimiterCell.test(cell))
}

/** Columns a line starts with, a tab counting up to the next four-column stop. */
const indentOf = (line: string): number => {
  let width = 0
  for (const character of line) {
    if (character === ' ') width += 1
    else if (character === '\t') width += 4 - (width % 4)
    else break
  }
  return width
}

/** The narrowest line a fixed-width writer wraps at: under it, a break reads as a shape somebody chose, not a margin. */
const wrappedFloor = 60

/** How many lines in a row prove a margin: one long line is a sentence, four near-equal ones are a column. */
const wrappedEvidence = 4

/** Fewest words a line of prose holds: a CSV row or a JSON object carries almost none. */
const wrappedWords = 5

/** The lines of a wrapped block differ by the words that did not fit its margin: a tenth of it, eight characters at least. */
const slackOf = (width: number) => Math.max(8, Math.round(width * 0.1))

/** A break its writer chose, which no reading may join: two trailing spaces or a backslash ends a Markdown line. */
const keptBreak = /(?: {2,}|\\)$/u

/** What a line of wrapped prose never starts with: a JSON or list body, markup, a log line's time, a date. */
const dataLine = /^\s*(?:[{[<]|\d{1,2}[:.]\d{2}|\d{4}-\d{2}-\d{2})/u

/** The words of a line, split on spaces. */
const wordsOf = (line: string): number => line.split(/\s+/u).filter(word => word !== '').length

/**
 * A line of prose: unindented, with no shape of its own and no data. A list item, a heading, a quote, a table row, a
 * fence, a `key: value` line, a JSON object, a log line and a CSV row keep the breaks their writer gave them.
 */
const proseLine = (line: string): boolean =>
  indentOf(line) === 0 &&
  !fence.test(line) &&
  !listMarker.test(line) &&
  !heading.test(line) &&
  !quote.test(line) &&
  !line.startsWith('|') &&
  !keyed.test(line) &&
  !dataLine.test(line)

/** A line a margin could have filled: prose, wide enough that a margin would have cut it, and worded. */
const marginLine = (line: string): boolean => proseLine(line) && line.length >= wrappedFloor && wordsOf(line) >= wrappedWords

/** A line that carries on the one above it: prose, and not a line break its writer set. */
const carried = (line: string): boolean => line.trim() !== '' && proseLine(line) && !keptBreak.test(line)

/** The first word of a line: what has to fit beside the one above for a break to have come from a margin. */
const firstWord = (line: string): string => line.trim().split(/\s+/u)[0] ?? ''

/**
 * Whether a margin broke the line: the first word of the next one would not have fitted beside it, so the writer had no
 * choice. A break where it would have fitted is one the writer chose, and it stays.
 */
const brokeAtMargin = (line: string, next: string, width: number): boolean => line.length + 1 + firstWord(next).length > width

/**
 * The lines fenced code and a named comment take no part in, marked `null`: a block's lines are what its writer meant to
 * keep, and a NOTREui program needs one component per line. A comment that never closes takes the rest of the text with
 * it, as it does while it streams.
 */
const plainLines = (lines: ReadonlyArray<string>): ReadonlyArray<string | null> => {
  const marked: Array<string | null> = []
  let fenced = false
  let commented = false
  for (const line of lines) {
    if (commented) {
      marked.push(null)
      if (line.includes('-->')) commented = false
      continue
    }
    if (fence.test(line)) {
      marked.push(null)
      fenced = !fenced
      continue
    }
    if (fenced) {
      marked.push(null)
      continue
    }
    if (commentOpener.test(line)) {
      marked.push(null)
      commented = !line.includes('-->')
      continue
    }
    marked.push(line)
  }
  return marked
}

/**
 * The margin a text was wrapped at, or `null`: the width every line of a run of `wrappedEvidence` lines in a row agrees
 * on, within `slackOf`, where every break of the run is one the margin made (`brokeAtMargin`).
 *
 * That last test is what tells a report from data: four JSON lines, four log lines and four CSV rows agree on a width,
 * but each of their breaks leaves room for the word below it, so none of them hands out a margin.
 */
const marginOf = (lines: ReadonlyArray<string | null>): number | null => {
  const votes = new Map<number, number>()
  let run: Array<string> = []
  const vote = () => {
    if (run.length >= wrappedEvidence) {
      const width = Math.max(...run.map(line => line.length))
      const slack = slackOf(width)
      // A wrapped paragraph ends on the words that did not fill its last line, so one line of the run may be short.
      const filled = run.filter(line => line.length >= width - slack).length
      const broken = run.slice(1).every((line, at) => brokeAtMargin(run[at] ?? '', line, width))
      const kept = run.slice(0, -1).every(line => !keptBreak.test(line))
      if (filled >= wrappedEvidence - 1 && broken && kept) votes.set(width, (votes.get(width) ?? 0) + 1)
    }
    run = []
  }
  for (const line of lines) {
    if (line === null || !marginLine(line)) vote()
    else run.push(line)
  }
  vote()
  const best = [...votes.entries()].sort((left, right) => right[1] - left[1] || right[0] - left[0])[0]
  return best === undefined ? null : best[0]
}

/** A first word in capitals, as a hand-written report sets its headings: `ROOT`, `FIX`, `RED-FIRST`. */
const shouted = /^[A-Z][A-Z'’-]{2,}$/u

/**
 * Whether a line stands alone as a heading of a hand-written plain text: at the top of it or after a blank line, short,
 * its first word in capitals (three letters at least), with text under it — right below, or after one blank line.
 */
const shouts = (lines: ReadonlyArray<string | null>, at: number): boolean => {
  const line = (lines[at] ?? null)?.trim() ?? ''
  if (line === '' || line.length >= 59) return false
  if (at > 0 && (lines[at - 1] ?? '')?.trim() !== '') return false
  if (!shouted.test(firstWord(line).replace(/[,:;.!?]+$/u, ''))) return false
  if ((lines[at + 1] ?? '')?.trim() !== '') return true
  return (lines[at + 2] ?? '').trim() !== ''
}

/**
 * The lines a hand-written text is drawn from: its headings marked as headings (`### ROOT CAUSE`, which the one block
 * parser reads), and an indented block that is no list item's text fenced, so it keeps its lines and its indent.
 * Only a text already proven to be wrapped by hand is read this way (`marginOf`); an ordinary message is left alone.
 *
 * An indented line belongs to the item above it, however many lines that item runs to: a marker opens an item, and it
 * stays open over blank and indented lines, closing on the first unindented line that is no marker of its own. A run of
 * indented lines is decided once, so no item's text is cut in two by a fence.
 */
const marked = (lines: ReadonlyArray<string>): ReadonlyArray<string> => {
  const plain = plainLines(lines)
  const drawn: Array<string> = []
  let item = false
  let at = 0
  while (at < lines.length) {
    const line = lines[at] ?? ''
    if ((plain[at] ?? null) === null) {
      drawn.push(line)
      at += 1
      continue
    }
    if (shouts(plain, at)) {
      drawn.push(`### ${line.trim()}`)
      item = false
      at += 1
      continue
    }
    if (listMarker.test(line)) {
      drawn.push(line)
      item = true
      at += 1
      continue
    }
    if (indentOf(line) > 0) {
      const run: Array<string> = []
      let end = at
      while (end < lines.length && (plain[end] ?? null) !== null && (lines[end] ?? '').trim() !== '' && indentOf(lines[end] ?? '') > 0) {
        run.push(lines[end] ?? '')
        end += 1
      }
      if (item || run.length === 1) drawn.push(...run)
      else drawn.push('```', ...run, '```')
      at = end
      continue
    }
    drawn.push(line)
    if (line.trim() !== '') item = false
    at += 1
  }
  return drawn
}

/**
 * A text somebody wrapped at a fixed width, read back as the paragraphs they wrote: the breaks a margin made are spaces
 * again, and every break they chose stays — a short reply, an address, a poem, a `key: value` line, fenced code, a
 * NOTREui card, a list of commands, a JSON body, a log and a CSV row all read as written. Because the text is then known
 * to be hand-written plain text, its headings are drawn as headings and an indented block keeps its lines (`marked`).
 *
 * The margin comes from the text alone (`marginOf`), never from who wrote it: an agent whose report was wrapped at 118
 * columns and a person's three-line reply are told apart by their lines, not by their names. A text with no such run is
 * returned unchanged, so an answer written as Markdown (one line per paragraph) reads exactly as it did.
 */
export const joinHardWrapped = (source: string): string => {
  const normalised = source.replace(/\r\n?/gu, '\n')
  const lines = normalised.split('\n')
  const plain = plainLines(lines)
  const margin = marginOf(plain)
  if (margin === null) return normalised
  /** Whether a line reaches its margin: the writer broke it because the next word did not fit. */
  const filled = (line: string) => line.length >= margin - slackOf(margin)
  const joined: Array<string> = []
  let at = 0
  while (at < lines.length) {
    const line = lines[at] ?? ''
    const reads = plain[at] ?? null
    if (reads === null || !marginLine(reads) || !filled(reads) || keptBreak.test(reads)) {
      joined.push(line)
      at += 1
      continue
    }
    let paragraph = line
    let last = reads
    while (at + 1 < lines.length) {
      const next = plain[at + 1] ?? null
      if (next === null || !carried(next) || !brokeAtMargin(last, next, margin)) break
      paragraph = `${paragraph} ${next.trim()}`
      last = next
      at += 1
      if (!filled(next)) break
    }
    joined.push(paragraph)
    at += 1
  }
  return marked(joined).join('\n')
}

interface Marked {
  readonly indent: number
  readonly ordered: boolean
  readonly number: number
  readonly text: string
}

/** A list line's marker: how far it sits in, whether it counts, and its text after the marker. */
const markedOf = (line: string): Marked | undefined => {
  const match = listMarker.exec(line)
  if (match === null) return undefined
  const marker = match[2] ?? '-'
  const ordered = /\d/u.test(marker)
  return { indent: indentOf(match[1] ?? ''), ordered, number: ordered ? Number.parseInt(marker, 10) : 1, text: match[3] ?? '' }
}

interface ListRun {
  readonly list: List
  readonly next: number
}

/**
 * One list from `lines[index]`, a marked line, to the first line that is not its own: a marker indented deeper opens a
 * list under the current item, a line indented deeper without a marker continues the item's text, and a blank line
 * keeps the list going when the next line is one of its items or indented under them (a loose list).
 */
const listFrom = (lines: ReadonlyArray<string>, index: number): ListRun => {
  const first = markedOf(lines[index] ?? '')
  const base = first?.indent ?? 0
  const ordered = first?.ordered ?? false
  const items: Array<{ text: string; nested: Array<List> }> = []
  let at = index
  while (at < lines.length) {
    const line = lines[at] ?? ''
    if (line.trim() === '') {
      let ahead = at + 1
      while (ahead < lines.length && (lines[ahead] ?? '').trim() === '') ahead += 1
      const after = lines[ahead] ?? ''
      const marked = markedOf(after)
      const continues =
        marked === undefined ? indentOf(after) > base && after.trim() !== '' : marked.indent > base || (marked.indent === base && marked.ordered === ordered)
      if (ahead >= lines.length || !continues) break
      at = ahead
      continue
    }
    const marked = markedOf(line)
    const current = items.at(-1)
    if (marked !== undefined) {
      if (marked.indent < base) break
      if (marked.indent > base && current !== undefined) {
        const child = listFrom(lines, at)
        current.nested.push(child.list)
        at = child.next
        continue
      }
      if (marked.ordered !== ordered) break
      items.push({ text: marked.text, nested: [] })
      at += 1
      continue
    }
    if (current === undefined || indentOf(line) <= base || fence.test(line)) break
    current.text = `${current.text}\n${line.trim()}`
    at += 1
  }
  const start = first?.number ?? 1
  const drawn = items.map(item => {
    if (!item.text.includes('\n')) return item
    const blocks = parseBlocks(item.text)
    return blocks.some(block => block._tag !== 'Paragraph') ? { ...item, blocks } : item
  })
  const list: List = ordered && start !== 1 ? { _tag: 'List', ordered, start, items: drawn } : { _tag: 'List', ordered, items: drawn }
  return { list, next: at }
}

/**
 * Splits Markdown into blocks. A text wrapped at a fixed width is read back as the paragraphs it was written as first
 * (`joinHardWrapped`), so a report nobody drew as Markdown still draws as prose. An unclosed fence (a code block still
 * streaming) runs to the end, so a partial answer draws as code instead of jumping between shapes as it arrives; `open`
 * marks it so a diagram waits for its closing fence. A named HTML comment (`<!--name`) runs to its `-->` the same way,
 * `open` until it arrives.
 */
export const parseBlocks = (source: string): ReadonlyArray<Block> => {
  const lines = joinHardWrapped(source).split('\n')
  const blocks: Array<Block> = []
  let paragraph: Array<string> = []
  const flush = () => {
    if (paragraph.length > 0) blocks.push({ _tag: 'Paragraph', text: paragraph.join('\n') })
    paragraph = []
  }
  let index = 0
  while (index < lines.length) {
    const line = lines[index] ?? ''
    const opened = fence.exec(line)
    if (opened !== null) {
      flush()
      const marker = opened[1] ?? '```'
      const body: Array<string> = []
      let closed = false
      index += 1
      while (index < lines.length) {
        if ((lines[index] ?? '').trim().startsWith(marker)) {
          closed = true
          break
        }
        body.push(lines[index] ?? '')
        index += 1
      }
      const code = { _tag: 'Code' as const, language: opened[2] ?? '', text: body.join('\n') }
      blocks.push(closed ? code : { ...code, open: true })
      index += 1
      continue
    }
    const comment = commentOpener.exec(line)
    if (comment !== null) {
      flush()
      // The body runs to the first `-->`, on this line or a later one; what follows it on its line is read again.
      const body: Array<string> = []
      let rest = (comment[2] ?? '').replace(/^\s+/u, '')
      let closed = false
      while (true) {
        const end = rest.indexOf('-->')
        if (end !== -1) {
          body.push(rest.slice(0, end).replace(/\s+$/u, ''))
          const after = rest.slice(end + 3)
          if (after.trim() === '') index += 1
          else lines[index] = after
          closed = true
          break
        }
        body.push(rest)
        index += 1
        if (index >= lines.length) break
        rest = lines[index] ?? ''
      }
      if (body[0] === '') body.shift()
      if (body.at(-1) === '') body.pop()
      const named = { _tag: 'Comment' as const, name: (comment[1] ?? '').toLowerCase(), text: body.join('\n') }
      blocks.push(closed ? named : { ...named, open: true })
      continue
    }
    if (line.includes('|') && index + 1 < lines.length) {
      const header = rowCells(line)
      const delimiter = lines[index + 1] ?? ''
      if (header.length > 0 && isDelimiter(delimiter, header.length)) {
        flush()
        const align = rowCells(delimiter).map(alignOf)
        const rows: Array<ReadonlyArray<string>> = []
        index += 2
        while (index < lines.length) {
          const row = lines[index] ?? ''
          if (row.trim() === '' || !row.includes('|')) break
          const rowS = rowCells(row)
          rows.push(header.map((_, column) => rowS[column] ?? ''))
          index += 1
        }
        blocks.push({ _tag: 'Table', header, align, rows })
        continue
      }
    }
    const title = heading.exec(line)
    if (title !== null) {
      flush()
      blocks.push({ _tag: 'Heading', level: (title[1] ?? '#').length, text: title[2] ?? '' })
      index += 1
      continue
    }
    if (listMarker.test(line)) {
      flush()
      const { list, next } = listFrom(lines, index)
      blocks.push(list)
      index = next
      continue
    }
    if (quote.test(line)) {
      flush()
      const quoted: Array<string> = []
      while (index < lines.length && quote.test(lines[index] ?? '')) {
        quoted.push(quote.exec(lines[index] ?? '')?.[1] ?? '')
        index += 1
      }
      blocks.push({ _tag: 'Quote', text: quoted.join('\n') })
      continue
    }
    if (line.trim() === '') flush()
    else paragraph.push(line)
    index += 1
  }
  flush()
  return blocks
}
