import type { SummaryPoint, SummarySection, SummarySections, SummarySectionTitle } from '@notrecode/threads/contracts/compacted-summary'

/**
 * What a summarizer's answer holds, read back into the two things it is (`plans/work/thread-notes-layout.md`): the working
 * summary the agent continues from, word for word as compaction wrote it before the notes existed, and the notes a person
 * reads at the marker. The answer puts the working summary first, the line `--- notes ---`, then the notes; a missing or
 * broken notes part leaves the working summary exactly as it was.
 */

/** The line the answer puts between the working summary and the notes, and the one `partsOf` splits it on. */
export const notesSeparator = '--- notes ---'

/** A separator line, however the model spaced or ruled it: `--- notes ---`, `=== NOTES ===`, `*** notes ***`. */
const separator = /^[ \t]*[-=*_]{2,}[ \t]*notes[ \t]*[-=*_]{2,}[ \t]*$/iu

/** How many points the notes may hold: twelve still leaves a phone screen to the conversation under them. */
export const notesLimit = 12

/** An answer's two parts: the working summary the agent continues from, and the notes a person reads. */
interface SummaryParts {
  readonly summary: string
  readonly notes: string | undefined
}

/**
 * An answer in its two parts. With no separator, or with nothing before it, the whole answer is the working summary and
 * there are no notes: a model that ignored the format gets exactly what it wrote before, never a summary of half a
 * sentence. `notes` is undefined rather than empty when the second part holds nothing.
 */
export const partsOf = (answer: string): SummaryParts => {
  const lines = answer.split('\n')
  const at = lines.findIndex(line => separator.test(line))
  const summary = at === -1 ? '' : lines.slice(0, at).join('\n').trim()
  if (at === -1 || summary === '') return { summary: answer.trim(), notes: undefined }
  const notes = lines
    .slice(at + 1)
    .join('\n')
    .trim()
  return { summary, notes: notes === '' ? undefined : notes }
}

/** A heading that opens a section: `## Topics`, `**Decisions**` and `Decisions:` all count, any case. */
const heading = /^\s*(?:#{1,6}\s*)?(?:\*\*|__)?\s*(topics|decisions|follow[\s-]?ups)\s*(?:\*\*|__)?\s*:?\s*$/iu

/** The message a point came from, at its end: `… and the plan stands. [#42]`. */
const citation = /\s*\[#(\d+)\]\s*$/u

const titled = (word: string): SummarySectionTitle | undefined => {
  const title = word.toLowerCase().replace(/[\s_]+/gu, '-')
  if (title === 'topics') return 'topics'
  if (title === 'decisions') return 'decisions'
  return title.startsWith('follow') ? 'follow-ups' : undefined
}

/** A point line, without the marker it opens with and without the citation it ends with. */
const point = (line: string): string => line.replace(/^\s*(?:[-*•]|\d+[.)])\s+/u, '').trim()

/**
 * The sections the notes hold. The answer asks for three headings — Topics, Decisions, Follow-ups — one point per line,
 * and `[#12]` at the end of a point that one message of the summarized part holds. Anything else is left out, never
 * guessed at: a point whose message nobody named reads without one, a section no point reached is dropped rather than
 * drawn empty, and past `notesLimit` points the rest is cut, so the notes stay the length the brief asks for.
 */
export const summarySectionsOf = (notes: string, throughSeq: number): SummarySections => {
  const sections = new Map<SummarySectionTitle, Array<SummaryPoint>>()
  let current: SummarySectionTitle | undefined
  for (const line of notes.split('\n')) {
    const opened = heading.exec(line)
    const title = opened === null ? undefined : titled(opened[1] ?? '')
    if (title !== undefined) {
      current = title
      if (!sections.has(title)) sections.set(title, [])
      continue
    }
    // Any other heading ends the section: its lines belong to something that is not one of the three.
    if (/^\s*(?:#{1,6}\s+|(?:\*\*|__).*(?:\*\*|__)\s*$)/u.test(line)) {
      current = undefined
      continue
    }
    if (current === undefined) continue
    const text = point(line)
    if (text === '') continue
    const cited = citation.exec(text)
    const seq = cited === null ? null : Number(cited[1])
    // A citation outside the messages this summary stands for names nothing in the thread: the point keeps its words.
    sections
      .get(current)
      ?.push({ text: cited === null ? text : text.slice(0, cited.index).trim(), seq: seq !== null && seq > 0 && seq <= throughSeq ? seq : null })
  }
  return trimmedTo([...sections].flatMap(([title, points]): ReadonlyArray<SummarySection> => (points.length === 0 ? [] : [{ title, points }])))
}

/**
 * The notes cut to `notesLimit` points, one at a time from the end of the longest section: a person catching up needs the
 * follow-ups more than a fourth topic, so nothing is cut away in the order the sections were written. A tie takes the
 * earlier section.
 */
const trimmedTo = (sections: ReadonlyArray<SummarySection>): ReadonlyArray<SummarySection> => {
  const kept = sections.map(section => ({ title: section.title, points: [...section.points] }))
  const total = () => kept.reduce((all, section) => all + section.points.length, 0)
  while (kept.length > 0 && total() > notesLimit) {
    const longest = kept.reduce((best, section) => (section.points.length > best.points.length ? section : best))
    longest.points.pop()
  }
  return kept.filter(section => section.points.length > 0)
}
