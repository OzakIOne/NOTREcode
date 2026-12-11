/**
 * Markdown list continuation in the composer, as dshfiles' composer and Slack do it: Shift+Enter inside a list item opens
 * the next item with the same marker (an ordered one counts up, a task one starts unchecked), and Shift+Enter on an item
 * with nothing after its marker ends the list instead. Plain Enter always sends.
 */

/** A line's list marker: indentation, `-`/`*`/`+` or `1.`/`1)`, the space after it, and a task box. */
const itemPattern = /^(?<indent>[ \t]*)(?:(?<bullet>[-*+])|(?<number>\d{1,9})(?<delimiter>[.)]))(?<gap>[ \t]+)(?<task>\[[ xX]\](?:[ \t]+|$))?/u

/** What Enter does to the draft: replace `[start, end)` with `text`, as typing it would. */
export interface ListEdit {
  readonly start: number
  readonly end: number
  readonly text: string
}

/**
 * The edit Enter makes at a collapsed caret on a list item's line, past its marker; `null` when the caret is anywhere
 * else, so Enter sends as before.
 */
const enter = (input: { readonly value: string; readonly start: number; readonly end: number }): ListEdit | null => {
  if (input.start !== input.end) return null
  const value = input.value
  const caret = input.start
  const lineStart = value.lastIndexOf('\n', caret - 1) + 1
  const newline = value.indexOf('\n', caret)
  const lineEnd = newline === -1 ? value.length : newline
  const line = value.slice(lineStart, lineEnd)
  const match = itemPattern.exec(line)
  const groups = match?.groups
  if (match === null || groups === undefined) return null
  const markerEnd = lineStart + match[0].length
  if (caret < markerEnd) return null
  // An item with nothing after its marker ends the list: the marker goes, the empty line stays (GitHub).
  if (line.slice(match[0].length).trim() === '') return { start: lineStart, end: lineEnd, text: '' }
  const marker = groups.bullet ?? `${Number(groups.number) + 1}${groups.delimiter ?? '.'}`
  const task = groups.task === undefined ? '' : '[ ] '
  return { start: caret, end: caret, text: `\n${groups.indent ?? ''}${marker}${groups.gap ?? ' '}${task}` }
}

export class MarkdownLists {
  static readonly enter = enter
}
