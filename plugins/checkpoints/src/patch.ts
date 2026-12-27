import type { DiffFile, FileChange } from './contracts.ts'

/** Bound of a returned patch by default; the jj/git runners keep at most 64 KiB of output. */
export const defaultMaxPatchBytes = 60_000

/** One file's line counts in a unified patch. */
interface PatchStats {
  readonly additions: number
  readonly deletions: number
}

/** A unified patch cut to the byte bound, and whether the cut left files out. */
interface ClippedPatch {
  readonly patch: string
  readonly truncated: boolean
}

/** The line a bounded command output leads with once it printed more than its bound: `… (N bytes dropped)`. */
const elidedHead = '… ('

/** The newline that opens a file's `diff --git` header: everything before it is the previous file, whole. */
const sectionBoundary = '\ndiff --git '

const encoder = new TextEncoder()

/** A preview is cut to a byte bound, so the budget is UTF-8 bytes while a string's `length` counts UTF-16 units. */
const utf8Bytes = (value: string): number => encoder.encode(value).length

/**
 * Cuts a unified patch to `maxBytes` at the last `diff --git` header that fits, so every file kept is whole. The runner
 * keeps the end of an output past its bound behind a `… (` marker: what follows starts mid-file, so the first header
 * after it opens the first whole file, and without one the patch keeps nothing.
 */
export const clipPatch = (output: string, maxBytes: number): ClippedPatch => {
  const elided = output.startsWith(elidedHead)
  const first = elided ? output.indexOf(sectionBoundary) : -1
  if (elided && first === -1) return { patch: '', truncated: true }
  const full = output.slice(elided ? first + 1 : 0)
  if (utf8Bytes(full) <= maxBytes) return { patch: full, truncated: elided }
  // Every boundary ends a whole section: keep the longest run of them whose bytes still fit, and drop the rest.
  let kept = ''
  let bytes = 0
  let from = 0
  for (let at = full.indexOf(sectionBoundary); at !== -1; at = full.indexOf(sectionBoundary, at + 1)) {
    bytes += utf8Bytes(full.slice(from, at + 1))
    if (bytes > maxBytes) break
    kept = full.slice(0, at + 1)
    from = at + 1
  }
  return { patch: kept, truncated: true }
}

/**
 * The path a `diff --git` section concerns, read from its metadata (the lines before the first hunk): the new side, or
 * the old side for a removal.
 */
const sectionPath = (lines: ReadonlyArray<string>): string | undefined => {
  const created = lines.find(line => line.startsWith('+++ '))
  if (created !== undefined && created !== '+++ /dev/null') return created.slice('+++ b/'.length)
  const removed = lines.find(line => line.startsWith('--- '))
  if (removed !== undefined && removed !== '--- /dev/null') return removed.slice('--- a/'.length)
  const header = lines[0] ?? ''
  const fromHeader = /\sb\/(.+)$/u.exec(header)?.[1]
  return fromHeader
}

/** Line counts per file of a `--git` unified patch. Lines before the first section (a runner-clipped head) are skipped. */
const patchStats = (patch: string): ReadonlyMap<string, PatchStats> => {
  const lines = patch.split('\n')
  const first = lines.findIndex(line => line.startsWith('diff --git '))
  const stats = new Map<string, PatchStats>()
  if (first === -1) return stats
  const sections: Array<Array<string>> = []
  for (const line of lines.slice(first)) {
    if (line.startsWith('diff --git ')) sections.push([line])
    else sections.at(-1)?.push(line)
  }
  for (const section of sections) {
    // A binary section carries no hunk: its line counts stay unknown rather than zero.
    if (section.some(line => line.startsWith('Binary files ') || line.startsWith('GIT binary patch'))) continue
    // The file markers live in the metadata before the first hunk; from there on, only `@@` is a header and every
    // `+`/`-` line is payload, even one that reads like `+++ ` or `--- `.
    const hunkAt = section.findIndex(line => line.startsWith('@@'))
    const hunkStart = hunkAt === -1 ? section.length : hunkAt
    const path = sectionPath(section.slice(0, hunkStart))
    if (path === undefined) continue
    let additions = 0
    let deletions = 0
    for (const line of section.slice(hunkStart)) {
      if (line.startsWith('@@')) continue
      if (line.startsWith('+')) additions += 1
      else if (line.startsWith('-')) deletions += 1
    }
    stats.set(path, { additions, deletions })
  }
  return stats
}

/** The changed files with their patch counts; a file the patch has no section for keeps null counts. */
export const diffFiles = (changes: ReadonlyArray<FileChange>, patch: string): ReadonlyArray<DiffFile> => {
  const stats = patchStats(patch)
  return changes.map(change => {
    const found = stats.get(change.path)
    return { ...change, additions: found?.additions ?? null, deletions: found?.deletions ?? null } satisfies DiffFile
  })
}
