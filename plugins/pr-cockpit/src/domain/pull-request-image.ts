import { Schema } from 'effect'
import { isRepositoryFilePath, PullRequestFileStatus } from './pull-request-files.ts'
import { ShownDiff } from './shown-diff.ts'

export const PullRequestImageMediaType = Schema.Literals(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif', 'image/svg+xml'])
export type PullRequestImageMediaType = typeof PullRequestImageMediaType.Type

export const IMAGE_BYTE_LIMIT = 10 * 1024 * 1024

const IMAGE_PATH_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.avif', '.svg'] as const

// oxlint-disable-next-line antislop/no-export-bag -- the image rules seam: contracts, forge readers, the image components and the image tests share media types, limits, path checks and the changed image plan
export const isImagePath = (path: string): boolean => {
  const lower = path.toLowerCase()
  return IMAGE_PATH_EXTENSIONS.some(extension => lower.endsWith(extension))
}

export const PullRequestImageText = Schema.TaggedUnion({
  Description: {},
  Remark: { id: Schema.NonEmptyString.check(Schema.isMaxLength(200)) },
  Unsent: {},
})
export type PullRequestImageText = typeof PullRequestImageText.Type

export const PullRequestImageRef = Schema.Struct({
  text: PullRequestImageText,
  address: Schema.NonEmptyString.check(Schema.isMaxLength(8000)),
})
export type PullRequestImageRef = typeof PullRequestImageRef.Type

export const PullRequestImageRefusal = Schema.Literals(['address', 'redirects', 'status', 'size', 'type', 'time', 'network'])
export type PullRequestImageRefusal = typeof PullRequestImageRefusal.Type

export const PullRequestImageUnavailableReason = Schema.Literals(['missing', ...PullRequestImageRefusal.literals])
export type PullRequestImageUnavailableReason = typeof PullRequestImageUnavailableReason.Type

export const PullRequestImage = Schema.Struct({
  mediaType: PullRequestImageMediaType,
  bytes: Schema.Uint8Array,
})
export type PullRequestImage = typeof PullRequestImage.Type

export const PullRequestImageResult = Schema.TaggedUnion({
  Found: { image: PullRequestImage },
  Unavailable: { reason: PullRequestImageUnavailableReason },
})
export type PullRequestImageResult = typeof PullRequestImageResult.Type

export const ChangedImageUnavailableReason = Schema.Literals([
  'missing',
  'status',
  'size',
  'type',
  'time',
  'network',
  'redirects',
  'lfs',
  'merge-base',
  'revision',
])
export type ChangedImageUnavailableReason = typeof ChangedImageUnavailableReason.Type

export const ChangedImageSide = Schema.TaggedUnion({
  Image: { mediaType: PullRequestImageMediaType, bytes: Schema.Uint8Array, byteSize: Schema.Int },
  Absent: {},
  Unavailable: { reason: ChangedImageUnavailableReason },
})
export type ChangedImageSide = typeof ChangedImageSide.Type

export const PullRequestChangedImage = Schema.Struct({
  before: ChangedImageSide,
  after: ChangedImageSide,
})
export type PullRequestChangedImage = typeof PullRequestChangedImage.Type

export const PullRequestChangedImageRequest = Schema.Struct({
  shownDiff: ShownDiff,
  path: Schema.String,
  previousPath: Schema.NullOr(Schema.String),
  status: PullRequestFileStatus,
})
export type PullRequestChangedImageRequest = typeof PullRequestChangedImageRequest.Type

export const imageSideOf = (mediaType: PullRequestImageMediaType, bytes: Uint8Array): Extract<ChangedImageSide, { readonly _tag: 'Image' }> => ({
  _tag: 'Image',
  mediaType,
  bytes,
  byteSize: bytes.byteLength,
})

const MAX_LFS_POINTER_BYTES = 1024
const LFS_VERSION_LINE = 'version https://git-lfs.github.com/spec/v1'
const LFS_OID_LINE = /^oid sha256:[0-9a-f]{64}$/u
const LFS_SIZE_LINE = /^size (?:0|[1-9]\d*)$/u

export const isGitLfsPointer = (bytes: Uint8Array): boolean => {
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_LFS_POINTER_BYTES) {
    return false
  }
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return false
  }
  const lines = text.split(/\r?\n/u)
  if (lines.at(-1) === '') {
    lines.pop()
  }
  return lines.length === 3 && lines[0] === LFS_VERSION_LINE && LFS_OID_LINE.test(lines[1] ?? '') && LFS_SIZE_LINE.test(lines[2] ?? '')
}

export type ChangedImageSidePlan =
  | { readonly _tag: 'Absent' }
  | { readonly _tag: 'Commit'; readonly sha: string }
  | { readonly _tag: 'MergeBase'; readonly headSha: string }
  | { readonly _tag: 'NoRevision' }

export interface ChangedImagePlan {
  readonly _tag: 'Planned'
  readonly beforePath: string
  readonly afterPath: string
  readonly before: ChangedImageSidePlan
  readonly after: ChangedImageSidePlan
}

export interface MalformedPathOrRevision {
  readonly _tag: 'MalformedPathOrRevision'
}

const FULL_COMMIT_SHA = /^[0-9a-f]{40,64}$/u

export const isFullCommitSha = (sha: string): boolean => FULL_COMMIT_SHA.test(sha)

export const changedImagePlanOf = (request: {
  readonly shownDiff: ShownDiff
  readonly path: string
  readonly previousPath: string | null
  readonly status: PullRequestFileStatus
}): ChangedImagePlan | MalformedPathOrRevision => {
  const { shownDiff, path, previousPath, status } = request
  if (!isRepositoryFilePath(path) || (previousPath !== null && !isRepositoryFilePath(previousPath))) {
    return { _tag: 'MalformedPathOrRevision' }
  }
  const afterReads = status !== 'removed'
  const beforeReads = status !== 'added'
  const beforePath = previousPath ?? path
  if (shownDiff._tag === 'AllChanges') {
    const { headSha } = shownDiff
    if (headSha !== null && !isFullCommitSha(headSha)) {
      return { _tag: 'MalformedPathOrRevision' }
    }
    const after: ChangedImageSidePlan = !afterReads ? { _tag: 'Absent' } : headSha === null ? { _tag: 'NoRevision' } : { _tag: 'Commit', sha: headSha }
    const before: ChangedImageSidePlan = !beforeReads ? { _tag: 'Absent' } : headSha === null ? { _tag: 'NoRevision' } : { _tag: 'MergeBase', headSha }
    return { _tag: 'Planned', beforePath, afterPath: path, before, after }
  }
  const { sha, parentSha } = shownDiff
  if (!isFullCommitSha(sha) || (parentSha !== null && !isFullCommitSha(parentSha))) {
    return { _tag: 'MalformedPathOrRevision' }
  }
  const after: ChangedImageSidePlan = afterReads ? { _tag: 'Commit', sha } : { _tag: 'Absent' }
  const before: ChangedImageSidePlan = !beforeReads || parentSha === null ? { _tag: 'Absent' } : { _tag: 'Commit', sha: parentSha }
  return { _tag: 'Planned', beforePath, afterPath: path, before, after }
}
