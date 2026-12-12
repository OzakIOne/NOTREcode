import { css } from '@maocode/design/css'

/**
 * The Markdown the timeline draws, as data and classes: the block parser, the link rule and the styles
 * `views/markdown-view.ts` draws. No framework here.
 */

type Align = 'left' | 'center' | 'right'

/**
 * A list item: its text, then the lists indented under it, each its own list that counts from its own first number.
 * `blocks` is set when the text holds more than inline prose (a table or code indented under the item): the item then
 * draws those blocks instead of its text as one line.
 */
interface ListItem {
  readonly text: string
  readonly nested: ReadonlyArray<List>
  readonly blocks?: ReadonlyArray<Block>
}

/** `start` is the first item's number when an ordered list does not start at 1. */
interface List {
  readonly _tag: 'List'
  readonly ordered: boolean
  readonly start?: number
  readonly items: ReadonlyArray<ListItem>
}

/** The block shapes the timeline draws: enough Markdown for model answers, drawn as elements (never `innerHTML`). */
export type Block =
  | { readonly _tag: 'Paragraph'; readonly text: string }
  | { readonly _tag: 'Heading'; readonly level: number; readonly text: string }
  | List
  | { readonly _tag: 'Code'; readonly language: string; readonly text: string; readonly open?: true }
  | { readonly _tag: 'Quote'; readonly text: string }
  | {
      readonly _tag: 'Table'
      readonly header: ReadonlyArray<string>
      readonly align: ReadonlyArray<Align>
      readonly rows: ReadonlyArray<ReadonlyArray<string>>
    }

const fence = /^\s*(```|~~~)\s*([\w+-]*)\s*$/
const listMarker = /^([ \t]*)([-*+]|\d{1,9}[.)])[ \t]+(.*)$/
const heading = /^(#{1,6})\s+(.*)$/
const quote = /^>\s?(.*)$/
const delimiterCell = /^:?-+:?$/
const httpUrl = /^https?:\/\//i
const scheme = /^[a-z][a-z0-9+.-]*:/i

/** One GFM table row: pipes split cells, a backslash keeps a literal pipe, unmatched cells pad to the header. */
const rowCells = (line: string): ReadonlyArray<string> => {
  const cells: Array<string> = []
  let cell = ''
  let escaped = false
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '')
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

const indentOf = (line: string): number => {
  let width = 0
  for (const character of line) {
    if (character === ' ') width += 1
    else if (character === '\t') width += 4 - (width % 4)
    else break
  }
  return width
}

interface Marked {
  readonly indent: number
  readonly ordered: boolean
  readonly number: number
  readonly text: string
}

const markedOf = (line: string): Marked | undefined => {
  const match = listMarker.exec(line)
  if (match === null) return undefined
  const marker = match[2] ?? '-'
  const ordered = /\d/.test(marker)
  return { indent: indentOf(match[1] ?? ''), ordered, number: ordered ? Number.parseInt(marker, 10) : 1, text: match[3] ?? '' }
}

/**
 * One list from `lines[index]`, a marked line, to the first line that is not its own: a marker indented deeper opens a
 * list under the current item, a line indented deeper without a marker continues the item's text, and a blank line
 * keeps the list going when the next line is one of its items or indented under them (CommonMark's loose list).
 */
interface ListRun {
  readonly list: List
  readonly next: number
}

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
 * Splits Markdown into blocks. An unclosed fence (a code block still streaming) runs to the end, so a partial answer
 * draws as code instead of jumping between shapes as it arrives; `open` marks it so a diagram waits for its closing
 * fence.
 */
export const parseBlocks = (source: string): ReadonlyArray<Block> => {
  const lines = source.replace(/\r\n?/g, '\n').split('\n')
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
          const cells = rowCells(row)
          rows.push(header.map((_, column) => cells[column] ?? ''))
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

/**
 * Inline code as DSH draws it (dshfiles `ui-styles/src/transcript.css`): a 0.9 em chip with a 4 px radius and no border
 * that flows with the sentence, and a chip a line break splits keeps its fill and edges on both lines.
 */
export const codeSpan = css.class({
  borderRadius: 'sm',
  backgroundColor: 'bg-muted',
  fontFamily: 'mono',
  fontSize: 'code',
  paddingInline: 0.5,
  boxDecorationBreak: 'clone',
  $raw: { WebkitBoxDecorationBreak: 'clone' },
})

export const headingStyle = css.class({ fontWeight: 'semibold' })
export const topHeadingStyle = css.class({ fontWeight: 'semibold', fontSize: 'heading' })

/** A fenced block, hairline and all: the bar above the code shares the frame's border, so the two read as one block. */
export const codeFrame = css.class({
  borderWidth: '1px',
  borderStyle: 'solid',
  borderColor: 'border',
  borderRadius: 'lg',
  backgroundColor: 'bg-code',
  overflow: 'hidden',
})

/** The bar's end: the plugins' buttons (`CodeBlockAction`), then Copy. */
export const codeActions = css.class({ display: 'flex', alignItems: 'center', gap: 1 })

/** The bar over a code block: its language on the left, its buttons and Copy on the right. */
export const codeBar = css.class({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 1,
  paddingBlock: 0.5,
  paddingInline: 1,
  borderBottomWidth: '1px',
  borderBottomStyle: 'solid',
  borderBottomColor: 'border',
  color: 'fg-muted',
  fontFamily: 'mono',
  fontSize: '2xs',
})

export const codeBlock = css.class({
  paddingBlock: 1.5,
  paddingInline: 1.75,
  overflowX: 'auto',
  fontFamily: 'mono',
  fontSize: 'sm',
  lineHeight: 'code',
  '& code': { font: 'inherit' },
})

/** DSH's links: the accent at medium weight, a dotted underline only under the pointer or the focus. */
export const linkStyle = css.class({
  color: 'accent-ink',
  fontWeight: 'medium',
  textDecoration: 'none',
  textUnderlineOffset: '3px',
  _hover: { textDecorationLine: 'underline', textDecorationStyle: 'dotted' },
  _focusVisible: { textDecorationLine: 'underline', textDecorationStyle: 'dotted' },
  '& code': { color: 'inherit' },
})

/**
 * A table's frame: the scroller below it stays inside the prose column, and a table wider than the column fades at this
 * frame's right edge, so a phone reads "there is more" instead of "the table stops here".
 */
export const tableFrame = css.class({
  position: 'relative',
  maxWidth: '100%',
  '&::after': {
    content: '""',
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    width: '20px',
    pointerEvents: 'none',
    $raw: { backgroundImage: 'linear-gradient(to right, transparent, var(--mao-color-bg))' },
  },
})

export const tableScroll = css.class({
  maxWidth: '100%',
  overflowX: 'auto',
  phone: { fontSize: 'sm' },
})

export const tableStyle = css.class({
  borderCollapse: 'collapse',
  width: 'max-content',
  minWidth: '100%',
  fontSize: 'sm',
  lineHeight: 'code',
})

const cellBase = {
  paddingBlock: 0.75,
  paddingInline: 1.25,
  borderBottomWidth: '1px',
  borderBottomStyle: 'solid',
  borderBottomColor: 'border',
  verticalAlign: 'top',
} as const

export const cell = {
  left: css.class(cellBase, { textAlign: 'left' }),
  center: css.class(cellBase, { textAlign: 'center' }),
  right: css.class(cellBase, { textAlign: 'right' }),
}

const headerBase = { ...cellBase, color: 'fg-muted', fontWeight: 'medium', borderBottomColor: 'border-strong' } as const

export const headerCell = {
  left: css.class(headerBase, { textAlign: 'left' }),
  center: css.class(headerBase, { textAlign: 'center' }),
  right: css.class(headerBase, { textAlign: 'right' }),
}

/**
 * The container `markdownView` draws into: block spacing, lists, quotes and tables, on DSH's reading rhythm (dshfiles
 * `AssistantMarkdown.module.css`): 12 px between blocks, a heading 24 px under the block above and 8 px over its own,
 * bold at 600, list items 4 px apart behind muted markers.
 */
export const prose = css.class({
  overflowWrap: 'anywhere',
  '& > *': { margin: 0, marginBottom: 1.5 },
  '& > [data-markdown-heading]': { marginTop: 3, marginBottom: 1 },
  '& > [data-markdown-heading]:first-child': { marginTop: 0 },
  '& > :last-child': { marginBottom: 0 },
  '& strong': { fontWeight: 'semibold' },
  '& strong code': { fontWeight: 'normal' },
  '& ul, & ol': { $raw: { paddingLeft: '1.25em' } },
  '& li + li': { marginTop: 0.5 },
  // DSH: a nested list opens 12 px under its item's text and closes on the 4 px item gap; a nested bullet is a circle.
  '& li > ul, & li > ol': { marginTop: 1.5, marginBottom: 0 },
  '& li ul': { listStyleType: 'circle' },
  '& li::marker': { color: 'fg-muted' },
  '& blockquote': { paddingLeft: 1.5, borderLeftWidth: '3px', borderLeftStyle: 'solid', borderLeftColor: 'border-strong', color: 'fg-muted' },
})

type LinkTarget =
  | { readonly _tag: 'External'; readonly href: string }
  | { readonly _tag: 'Path'; readonly path: string; readonly line: number | undefined }
  | { readonly _tag: 'Blocked' }

/** A line a path names after it, as editors and GitHub write one: `src/a.ts:42`, `src/a.ts#L42`. */
const pathLine = /^(.+?)(?::(\d+)|#L(\d+))$/u

/**
 * Only `http(s)` becomes a link. A relative path is a workspace file, with the line it names (`:42`, `#L42`): the page
 * draws it through a plugin's opener, or as code when none claims it. Any other scheme (`javascript:`, `data:`,
 * `file:`) is refused rather than drawn as a dead or active link.
 */
export const linkTarget = (raw: string): LinkTarget => {
  const url = raw.trim()
  if (httpUrl.test(url)) {
    try {
      new URL(url)
      return { _tag: 'External', href: url }
    } catch {
      return { _tag: 'Blocked' }
    }
  }
  if (url === '' || url.startsWith('#') || url.startsWith('//') || scheme.test(url)) return { _tag: 'Blocked' }
  const located = pathLine.exec(url)
  const line = Number(located?.[2] ?? located?.[3] ?? 0)
  return located === null || line === 0 ? { _tag: 'Path', path: url, line: undefined } : { _tag: 'Path', path: located[1] ?? url, line }
}
