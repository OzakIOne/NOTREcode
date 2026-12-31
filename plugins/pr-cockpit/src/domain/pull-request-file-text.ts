import { Schema } from 'effect'
import { ShownDiff } from './shown-diff.ts'

export const FILE_TEXT_BYTE_LIMIT = 1024 * 1024

export const FileTextUnavailableReason = ['too-large', 'not-text', 'missing', 'time', 'failed'] as const
export type FileTextUnavailableReason = (typeof FileTextUnavailableReason)[number]

export const PullRequestFileTextRequest = Schema.Struct({
  shownDiff: ShownDiff,
  path: Schema.String,
})
export type PullRequestFileTextRequest = typeof PullRequestFileTextRequest.Type

export const PullRequestFileText = Schema.TaggedUnion({
  Found: { text: Schema.String },
  Unavailable: { reason: Schema.Literals(FileTextUnavailableReason) },
})
export type PullRequestFileText = typeof PullRequestFileText.Type

export const fileTextRevisionOf = (shownDiff: ShownDiff): string | null => (shownDiff._tag === 'AllChanges' ? shownDiff.headSha : shownDiff.sha)

export const decodeFileText = (bytes: Uint8Array): PullRequestFileText => {
  if (bytes.byteLength > FILE_TEXT_BYTE_LIMIT) {
    return { _tag: 'Unavailable', reason: 'too-large' }
  }
  try {
    return { _tag: 'Found', text: new TextDecoder('utf-8', { fatal: true }).decode(bytes) }
  } catch {
    return { _tag: 'Unavailable', reason: 'not-text' }
  }
}
