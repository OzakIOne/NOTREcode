import { Option, Schema } from 'effect'

/**
 * The message extension a compaction posts: one part that stands for every message up to `throughSeq`, so a prompt can
 * leave them out. `plugins/agent-loop` writes it and applies it to the prompt; this module is what every channel reads,
 * because the sections a person reads there are the same data the CLI, the TUI and an agent read from the messages.
 */
export const compactedSummaryPartKind = 'agent.compaction'

/** The three sections a summary is laid out in, in the order they are drawn. */
export const SummarySectionTitle = Schema.Literals(['topics', 'decisions', 'follow-ups'])
export type SummarySectionTitle = typeof SummarySectionTitle.Type

/** The heading each section is drawn with: one word per concept, the same on every surface. */
const summarySectionWords = { topics: 'Topics', decisions: 'Decisions', 'follow-ups': 'Follow-ups' } satisfies Record<SummarySectionTitle, string>

/** The word each section counts its points with on the row above the notes: one topic, two topics. */
const summarySectionNames = { topics: 'topic', decisions: 'decision', 'follow-ups': 'follow-up' } satisfies Record<SummarySectionTitle, string>

/**
 * One point of a section, and the message it came from when the summarizer named one: `#12` in the transcript it read is
 * the message of seq 12, which the timeline opens. `null` when no one message holds the point, or it named none.
 */
export const SummaryPoint = Schema.Struct({
  text: Schema.String,
  seq: Schema.NullOr(Schema.Int),
})
export type SummaryPoint = typeof SummaryPoint.Type

/** A section and its points; a section no point reached is left out of the summary, never drawn empty. */
export const SummarySection = Schema.Struct({ title: SummarySectionTitle, points: Schema.Array(SummaryPoint) })
export type SummarySection = typeof SummarySection.Type

/** A summary's sections, in the order they were written. */
export const SummarySections = Schema.Array(SummarySection)
export type SummarySections = typeof SummarySections.Type

/** A compaction marker's data, as far as a reader of its sections cares: the notes, and nothing else. */
const MarkerSections = Schema.Struct({ sections: Schema.optionalKey(SummarySections) })
const decodeMarkerSections = Schema.decodeUnknownOption(MarkerSections)

/** A part's data as the sections it carries; undefined for a marker written before sections, or one that named none. */
const sectionsOf = (data: Schema.Json | undefined): SummarySections | undefined => {
  const marker = Option.getOrUndefined(decodeMarkerSections(data))
  const sections = marker?.sections
  return sections === undefined || sections.length === 0 ? undefined : sections
}

/** How many points the summary holds, by section, in drawing order: the row above the notes says what is inside. */
const counts = (sections: SummarySections): ReadonlyArray<{ readonly title: SummarySectionTitle; readonly points: number }> =>
  sections.flatMap(section => (section.points.length === 0 ? [] : [{ title: section.title, points: section.points.length }]))

export const CompactedSummary = { sectionsOf, counts, words: summarySectionWords, names: summarySectionNames } as const
