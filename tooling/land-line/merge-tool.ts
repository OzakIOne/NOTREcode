import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Effect, FileSystem, Option, Schema, Stdio } from 'effect'

/**
 * The jj merge tool land-line.sh runs on the two conflicts that used to stop a landing for a person (2026-12-07: a plan
 * where two lines added a section at the same spot, and the flat capture stamps file):
 * `node tooling/land-line/merge-tool.ts <base> <main> <line> <output> <path>`, the `$base $left $right $output $path`
 * of `jj resolve --tool`. On a rebase conflict jj's first side is the destination (main) and the second the rebased
 * line. It is self-contained (only `effect`), so a copy outside the repository runs from the repository's `.tmp/`.
 */
class NotResolvable extends Schema.TaggedError<NotResolvable>()('NotResolvable', { message: Schema.String, hint: Schema.String }) {}

interface Sides {
  readonly base: string
  readonly main: string
  readonly line: string
}

/**
 * A line as Markdown reads it: oxfmt re-pads a whole table when one row grows, so a side that added a long row also
 * "changed" every other row's padding. Lines match on their words, and the merged file is formatted again.
 */
const wordsOf = (text: string) => text.trim().replaceAll(/\s+/g, ' ').replaceAll(/-{3,}/g, '---')

/** Base lines `from` to `to` (exclusive) read as `lines` on one side; `from === to` is a pure addition. */
interface Hunk {
  readonly from: number
  readonly to: number
  readonly lines: ReadonlyArray<string>
}

interface Edits {
  readonly hunks: ReadonlyArray<Hunk>
  /** The side's own text of each base line it kept, which may differ from the base in padding only. */
  readonly kept: ReadonlyArray<string | undefined>
}

/** One side's edits to the base, from the longest common subsequence of their lines word for word. */
const editsOf = (input: { readonly base: ReadonlyArray<string>; readonly side: ReadonlyArray<string> }): Edits => {
  const base = input.base.map(wordsOf)
  const side = input.side.map(wordsOf)
  let head = 0
  while (head < base.length && head < side.length && base[head] === side[head]) head++
  let tail = 0
  while (tail < base.length - head && tail < side.length - head && base[base.length - 1 - tail] === side[side.length - 1 - tail]) tail++
  const rows = base.length - head - tail
  const columns = side.length - head - tail
  const width = columns + 1
  const common = new Uint32Array((rows + 1) * width)
  for (let i = rows - 1; i >= 0; i--)
    for (let j = columns - 1; j >= 0; j--)
      common[i * width + j] =
        base[head + i] === side[head + j] ? common[(i + 1) * width + j + 1] + 1 : Math.max(common[(i + 1) * width + j], common[i * width + j + 1])
  const kept: Array<string | undefined> = Array.from({ length: base.length }, () => undefined)
  for (let k = 0; k < head; k++) kept[k] = input.side[k]
  for (let k = 1; k <= tail; k++) kept[base.length - k] = input.side[side.length - k]
  const hunks: Array<Hunk> = []
  let from = head
  let lines: Array<string> = []
  const close = (to: number) => {
    if (to > from || lines.length > 0) hunks.push({ from, to, lines })
    lines = []
  }
  let i = 0
  let j = 0
  while (i < rows || j < columns) {
    if (i < rows && j < columns && base[head + i] === side[head + j] && common[i * width + j] === common[(i + 1) * width + j + 1] + 1) {
      close(head + i)
      kept[head + i] = input.side[head + j]
      i++
      j++
      from = head + i
    } else if (j < columns && (i === rows || common[i * width + j + 1] >= common[(i + 1) * width + j])) {
      lines.push(input.side[head + j])
      j++
    } else i++
  }
  close(head + rows)
  return { hunks, kept }
}

const isAddition = (hunk: Hunk) => hunk.from === hunk.to
const overlap = (a: Hunk, b: Hunk) => a.from === b.from || (a.from < b.to && b.from < a.to)

/**
 * A three-way merge, line by line and word for word: edits that touch different base lines both apply, a base line
 * reads as main has it, and two edits at the same spot merge only when both only add lines (main's first, once when
 * equal). None when the sides overlap in any other way: that conflict is a person's.
 */
const unionAdditions = (sides: Sides): Option.Option<string> => {
  const base = sides.base.split('\n')
  const main = editsOf({ base, side: sides.main.split('\n') })
  const line = editsOf({ base, side: sides.line.split('\n') })
  if (main.hunks.some(ours => line.hunks.some(theirs => overlap(ours, theirs) && !(isAddition(ours) && isAddition(theirs))))) return Option.none()
  const additionAt = (edits: Edits, at: number) => edits.hunks.find(hunk => isAddition(hunk) && hunk.from === at)?.lines ?? []
  const changes = [...main.hunks, ...line.hunks].filter(hunk => !isAddition(hunk))
  const merged: Array<string> = []
  let at = 0
  while (at <= base.length) {
    const ours = additionAt(main, at)
    const theirs = additionAt(line, at)
    merged.push(...(ours.map(wordsOf).join('\n') === theirs.map(wordsOf).join('\n') ? ours : [...ours, ...theirs]))
    if (at === base.length) break
    const change = changes.find(hunk => hunk.from === at)
    if (change !== undefined) {
      merged.push(...change.lines)
      at = change.to
    } else {
      merged.push(main.kept[at] ?? base[at])
      at++
    }
  }
  return Option.some(merged.join('\n'))
}

const Stamps = Schema.fromJsonString(Schema.Record(Schema.String, Schema.String))

/** Key by key: a stamp the line changed (or removed) since the base wins, every other key keeps main's value. */
const mergeStamps = (sides: Sides): Option.Option<string> => {
  const decode = Schema.decodeUnknownOption(Stamps)
  return Option.all([decode(sides.base), decode(sides.main), decode(sides.line)]).pipe(
    Option.map(([base, main, line]) => {
      const keys = [...new Set([...Object.keys(main), ...Object.keys(line)])].toSorted()
      const merged = keys.flatMap(key => {
        const value = base[key] === line[key] ? main[key] : line[key]
        return value === undefined ? [] : [[key, value] as const]
      })
      return `${JSON.stringify(Object.fromEntries(merged), null, 2)}\n`
    }),
  )
}

/** The resolver for a repository path; none for any path a person has to resolve. */
const resolverFor = (path: string): Option.Option<(sides: Sides) => Option.Option<string>> => {
  if (path === 'apps/web/artifacts/capture-stamps.json') return Option.some(mergeStamps)
  if (/^(plans|docs|research)\/.+\.md$/.test(path)) return Option.some(unionAdditions)
  return Option.none()
}

export class MergeTool {
  static readonly unionAdditions = unionAdditions
  static readonly mergeStamps = mergeStamps
  static readonly resolverFor = resolverFor
}

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const [basePath, mainPath, linePath, outputPath, path] = yield* (yield* Stdio.Stdio).args
  if (outputPath === undefined || path === undefined)
    return yield* new NotResolvable({
      message: 'expected <base> <main> <line> <output> <path>',
      hint: 'Run it through land-line.sh, which passes jj resolve --tool its $base $left $right $output $path.',
    })
  const resolver = resolverFor(path)
  if (Option.isNone(resolver))
    return yield* new NotResolvable({ message: `${path}: no automatic resolution`, hint: 'Resolve it by hand on the line, then land again.' })
  const sides = { base: yield* fs.readFileString(basePath), main: yield* fs.readFileString(mainPath), line: yield* fs.readFileString(linePath) }
  const resolved = resolver.value(sides)
  if (Option.isNone(resolved))
    return yield* new NotResolvable({
      message: `${path}: a side removes or changes a line, or a stamps side is not a flat JSON object`,
      hint: 'Resolve it by hand on the line, then land again.',
    })
  yield* fs.writeFileString(outputPath, resolved.value)
})

if (import.meta.main) program.pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain)
