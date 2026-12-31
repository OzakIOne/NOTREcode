import { Schema } from 'effect'
export const transcriptSettings = {
  claudeCompressDays: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThan(0))).annotate({
    description: 'Compress inactive managed Claude transcripts after this many days. Off until set.',
  }),
  claudeDeleteDays: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThan(0))).annotate({
    description: 'Permanently delete archived Claude transcripts after this many days. Requires a later age than compression. Off until set.',
  }),
  claudeTranscriptPins: Schema.optionalKey(Schema.Array(Schema.String)).annotate({
    description: 'Claude session IDs to keep out of both compression and deletion.',
  }),
}
export type TranscriptSettings = Schema.Schema.Type<Schema.Struct<typeof transcriptSettings>>
