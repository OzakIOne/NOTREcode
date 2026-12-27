/**
 * A bounded line diff for the files a blob checkpoint changed. The repository's existing line diff helpers live
 * inside plugin-internal or UI modules that are not exported contracts (`plugins/notreui/src/ui/components/content-rich.ts`
 * `diffLines`, `plugins/code-intel/src/workspace-edit.ts` `WorkspaceEdits.lineOps`), and
 * `@notrecode/runtime-contracts/tool-view.ts` only signs a rendered patch's lines; so this second implementation is
 * justified by keeping it inside the checkpoints package where the blob patch is built. Its DP table is capped at
 * `maxDiffCells` and each side at `maxDiffLines`; a file over either bound is left out and reported as truncated.
 */

export interface BlobLineDiffInput {
  readonly path: string
  readonly change: 'added' | 'modified' | 'removed'
  readonly before: Uint8Array | null
  readonly after: Uint8Array | null
  readonly maxLines?: number | undefined
  readonly maxCells?: number | undefined
}

export interface BlobLineDiff {
  readonly section: string
  readonly truncated: boolean
}

const maxDiffLines = 20_000
const maxDiffCells = 1_000_000

const contextLines = 3
const binarySampleLength = 8_000
const noNewline = '\\ No newline at end of file'
const decoder = new TextDecoder()

interface TextLine {
  readonly text: string
  readonly newline: boolean
}

type Marker = ' ' | '-' | '+'

interface Op {
  readonly marker: Marker
  readonly line: TextLine
}

interface Hunk {
  readonly oldStart: number
  readonly oldLines: number
  readonly newStart: number
  readonly newLines: number
  readonly ops: ReadonlyArray<Op>
}

const isBinary = (bytes: Uint8Array | null): boolean => bytes !== null && bytes.subarray(0, binarySampleLength).includes(0)

const splitLines = (text: string): ReadonlyArray<TextLine> => {
  if (text === '') return []
  const parts = text.split('\n')
  const trailing = text.endsWith('\n')
  if (trailing) parts.pop()
  return parts.map((part, index) => ({ text: part, newline: trailing || index < parts.length - 1 }))
}

const sameLine = (left: TextLine, right: TextLine): boolean => left.text === right.text && left.newline === right.newline

const lcsOps = (before: ReadonlyArray<TextLine>, after: ReadonlyArray<TextLine>, maxCells: number): ReadonlyArray<Op> | undefined => {
  const rows = before.length
  const columns = after.length
  if (rows === 0) return after.map(line => ({ marker: '+' as const, line }))
  if (columns === 0) return before.map(line => ({ marker: '-' as const, line }))
  if (rows * columns > maxCells) return undefined
  const width = columns + 1
  const table = new Uint32Array((rows + 1) * width)
  for (let row = rows - 1; row >= 0; row -= 1) {
    for (let column = columns - 1; column >= 0; column -= 1) {
      const left = before[row]
      const right = after[column]
      const same = left !== undefined && right !== undefined && sameLine(left, right)
      const down = table[(row + 1) * width + column] ?? 0
      const across = table[row * width + column + 1] ?? 0
      table[row * width + column] = same ? (table[(row + 1) * width + column + 1] ?? 0) + 1 : Math.max(down, across)
    }
  }
  const ops: Array<Op> = []
  let row = 0
  let column = 0
  while (row < rows && column < columns) {
    const left = before[row]
    const right = after[column]
    if (left === undefined || right === undefined) break
    if (sameLine(left, right)) {
      ops.push({ marker: ' ', line: left })
      row += 1
      column += 1
      continue
    }
    const down = table[(row + 1) * width + column] ?? 0
    const across = table[row * width + column + 1] ?? 0
    if (down >= across) {
      ops.push({ marker: '-', line: left })
      row += 1
      continue
    }
    ops.push({ marker: '+', line: right })
    column += 1
  }
  for (; row < rows; row += 1) {
    const line = before[row]
    if (line !== undefined) ops.push({ marker: '-', line })
  }
  for (; column < columns; column += 1) {
    const line = after[column]
    if (line !== undefined) ops.push({ marker: '+', line })
  }
  return ops
}

const lineOps = (beforeText: string, afterText: string, maxLines: number, maxCells: number): ReadonlyArray<Op> | undefined => {
  const before = splitLines(beforeText)
  const after = splitLines(afterText)
  if (before.length > maxLines || after.length > maxLines) return undefined
  let prefix = 0
  while (prefix < before.length && prefix < after.length) {
    const left = before[prefix]
    const right = after[prefix]
    if (left === undefined || right === undefined || !sameLine(left, right)) break
    prefix += 1
  }
  let suffix = 0
  while (suffix < before.length - prefix && suffix < after.length - prefix) {
    const left = before[before.length - 1 - suffix]
    const right = after[after.length - 1 - suffix]
    if (left === undefined || right === undefined || !sameLine(left, right)) break
    suffix += 1
  }
  const head: Array<Op> = before.slice(0, prefix).map(line => ({ marker: ' ' as const, line }))
  const middle = lcsOps(before.slice(prefix, before.length - suffix), after.slice(prefix, after.length - suffix), maxCells)
  if (middle === undefined) return undefined
  const tail: Array<Op> = before.slice(before.length - suffix).map(line => ({ marker: ' ' as const, line }))
  return [...head, ...middle, ...tail]
}

const hunksOf = (ops: ReadonlyArray<Op>, context = contextLines): ReadonlyArray<Hunk> => {
  const positions: Array<{ readonly old: number; readonly new: number }> = []
  let oldLine = 1
  let newLine = 1
  for (const op of ops) {
    positions.push({ old: oldLine, new: newLine })
    if (op.marker !== '+') oldLine += 1
    if (op.marker !== '-') newLine += 1
  }
  const runs: Array<{ start: number; end: number }> = []
  for (let index = 0; index < ops.length; index += 1) {
    const op = ops[index]
    if (op === undefined || op.marker === ' ') continue
    const last = runs.at(-1)
    if (last !== undefined && index - last.end - 1 <= context * 2) last.end = index
    else runs.push({ start: index, end: index })
  }
  return runs.map(run => {
    const start = Math.max(0, run.start - context)
    const end = Math.min(ops.length - 1, run.end + context)
    const lines = ops.slice(start, end + 1)
    const oldLines = lines.filter(line => line.marker !== '+').length
    const newLines = lines.filter(line => line.marker !== '-').length
    const first = positions[start] ?? { old: 1, new: 1 }
    return {
      oldStart: oldLines === 0 ? first.old - 1 : first.old,
      oldLines,
      newStart: newLines === 0 ? first.new - 1 : first.new,
      newLines,
      ops: lines,
    }
  })
}

const rangeOf = (start: number, count: number): string => (count === 1 ? String(start) : `${String(start)},${String(count)}`)

const renderHunks = (hunks: ReadonlyArray<Hunk>): ReadonlyArray<string> =>
  hunks.flatMap(hunk => [
    `@@ -${rangeOf(hunk.oldStart, hunk.oldLines)} +${rangeOf(hunk.newStart, hunk.newLines)} @@`,
    ...hunk.ops.flatMap(op => {
      const line = `${op.marker}${op.line.text}`
      return op.line.newline ? [line] : [line, noNewline]
    }),
  ])

/** One file's `--git` unified diff section against what the checkpoint recorded; a skipped large file answers `truncated`. */
export const blobLineDiff = (input: BlobLineDiffInput): BlobLineDiff => {
  const header = [`diff --git a/${input.path} b/${input.path}`]
  if (input.change === 'added') header.push('new file mode 100644')
  if (input.change === 'removed') header.push('deleted file mode 100644')
  if (isBinary(input.before) || isBinary(input.after)) {
    const oldName = input.change === 'added' ? '/dev/null' : `a/${input.path}`
    const newName = input.change === 'removed' ? '/dev/null' : `b/${input.path}`
    return { section: `${[...header, `Binary files ${oldName} and ${newName} differ`].join('\n')}\n`, truncated: false }
  }
  const beforeText = input.before === null ? '' : decoder.decode(input.before)
  const afterText = input.after === null ? '' : decoder.decode(input.after)
  const ops = lineOps(beforeText, afterText, input.maxLines ?? maxDiffLines, input.maxCells ?? maxDiffCells)
  if (ops === undefined) return { section: '', truncated: true }
  if (ops.length === 0 && input.change === 'modified') return { section: '', truncated: false }
  const from = input.change === 'added' ? '--- /dev/null' : `--- a/${input.path}`
  const to = input.change === 'removed' ? '+++ /dev/null' : `+++ b/${input.path}`
  const body = renderHunks(hunksOf(ops))
  return { section: `${[...header, from, to, ...body].join('\n')}\n`, truncated: false }
}
