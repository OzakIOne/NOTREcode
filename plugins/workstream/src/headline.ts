import type { BoardRow } from './contracts.ts'

/**
 * A work line's words as a person reads them (owner 2026-12-08: the board showed `**NOT STARTED** …` as titles). A ledger
 * line reads `**STATE** what — source; where`: the leading bold word is the author's status, the words before the first
 * ` — ` the title, the rest the author's where; inline code, emphasis and link marks are dropped, their words kept.
 *
 * The status word is read, never shown: it stages the row (an `**IN FLIGHT**` line is in progress even before its first
 * trailer) and is not repeated beside the stage (owner, council round 4: every row said `Not started`). The author's
 * where (`queue C; no workspace`) is not a row field either: it is the sheet's `note`, the line read whole (council
 * round 5: an opened item had no body).
 */
const leadingStatus = /^\*\*([A-Z][A-Z -]{0,22}[A-Z])\*\*\s*/u

const inlineMarks: ReadonlyArray<readonly [RegExp, string]> = [
  [/\*\*(.+?)\*\*/gu, '$1'],
  [/__(.+?)__/gu, '$1'],
  [/`([^`]+)`/gu, '$1'],
  [/\[([^\]]+)\]\([^)]*\)/gu, '$1'],
]

const sentenceCase = (shout: string) => `${shout.slice(0, 1)}${shout.slice(1).toLowerCase()}`

const of = (text: string): Pick<BoardRow, 'title' | 'label' | 'note'> => {
  const lead = leadingStatus.exec(text)
  const rest = lead === null ? text : text.slice(lead[0].length)
  const plain = inlineMarks.reduce((words, [mark, keep]) => words.replace(mark, keep), rest).trim()
  const dash = plain.startsWith('— ') ? -1 : plain.indexOf(' — ')
  const title = (dash === -1 ? plain.replace(/^— /u, '') : plain.slice(0, dash)).trim()
  return { title, label: lead === null ? null : sentenceCase(lead[1] ?? ''), note: plain.replace(/^— /u, '').trim() }
}

export const WorkstreamHeadline = { of }
