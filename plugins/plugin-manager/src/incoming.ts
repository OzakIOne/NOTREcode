import { diff3Merge } from 'node-diff3'
import { Effect, FileSystem, Path } from 'effect'
import type { IncomingConflict, IncomingFile, IncomingSize } from './contracts.ts'
import { Store } from './store.ts'

/**
 * The merge behind `plugins.edit.incoming`: the author's version the change started from (B), the tree that runs (E) and
 * the version the author published (N), per file, with the primitive adopted for the text half rather than written here
 * (plans/work/plugin-source.md, "Which representation survives an update?").
 *
 * `node-diff3` (MIT, no dependencies) supplies the three-way text merge. It returns regions, not text: an `ok` region, and
 * a `conflict` region that carries both sides and the base, so nothing here ever builds conflict markers and no marker
 * can reach a file that could run. The diff3 algorithm itself (Hunt–McIlroy LCS, the Khanna–Kunal–Pierce formulation,
 * false-conflict exclusion) is where a hand-rolled merge goes quietly wrong on the one plugin that later runs.
 *
 * Every other disagreement is a structured conflict decided here, before any text is touched: add/add, delete/edit,
 * binary files and a disagreement about whether a file runs as a program. None of them is a choice between lines.
 */

/** One file of a tree the merge reads: its bytes, and whether it runs as a program. */
interface TreeFile {
  readonly bytes: Uint8Array
  readonly executable: boolean
}

/** A plugin's tree by folder-relative POSIX path, `.git` and `node_modules` left out as `Store.contentHash` leaves them. */
type Tree = ReadonlyMap<string, TreeFile>

interface TreeMerge {
  /**
   * What the merge holds: the author's files, the ones kept as edited, the text merges, and the version that runs for
   * every conflict, so the merge never holds a file nobody wrote.
   */
  readonly files: Tree
  readonly rows: ReadonlyArray<IncomingFile>
  readonly conflicts: ReadonlyArray<IncomingConflict>
}

/**
 * A merged file's text, read strictly: bytes that are not UTF-8 throw instead of being replaced, and a leading byte-order
 * mark stays a character, so a clean merge writes the file back byte for byte (Latin-1 prose is a `binary` conflict with
 * its bytes untouched, not a text merge that quietly rewrites them).
 */
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
/** An author's notes are read, never written back: what is not text is replaced rather than refused. */
const reader = new TextDecoder()
const encoder = new TextEncoder()
/** A file with a zero byte this early is not text: it is kept or refused whole, never line by line. */
const binarySample = 8_000
/** How much of a `CHANGELOG.md` the answer carries: its first section, cut at a line. */
const notesLimit = 4_000
const notesFile = 'CHANGELOG.md'

const bytesEqual = (left: Uint8Array, right: Uint8Array) => {
  if (left.length !== right.length) return false
  for (let index = 0; index < left.length; index += 1) if (left[index] !== right[index]) return false

  return true
}

const isBinary = (bytes: Uint8Array) => bytes.subarray(0, binarySample).includes(0)

/** The file as text, or `undefined` when its bytes are not UTF-8 at all. */
const textOf = (bytes: Uint8Array): string | undefined => {
  try {
    return decoder.decode(bytes)
  } catch {
    return undefined
  }
}

/** A tree on disk, read once: what install, sync and a change place is bounded by the source check, so this stays small. */
const readTree = Effect.fn('plugin tree read')(function* (root: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const files = yield* Store.listFiles(root)
  const read = yield* Effect.forEach(
    files,
    file =>
      Effect.map(Effect.all([fs.readFile(path.join(root, file)), fs.stat(path.join(root, file))]), ([bytes, info]) => {
        const entry: TreeFile = { bytes, executable: (Number(info.mode) & 0o111) !== 0 }

        return [file, entry] as const
      }),
    { concurrency: 16 },
  )

  return new Map<string, TreeFile>(read)
})

/** Writes a tree where nothing loads it: the merge a later step binds to, kept under the plugin manager's storage. */
const writeTree = Effect.fn('plugin tree write')(function* (options: { readonly tree: Tree; readonly root: string }) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  for (const [file, entry] of options.tree) {
    const target = path.join(options.root, file)
    yield* fs.makeDirectory(path.dirname(target), { recursive: true })
    yield* fs.writeFile(target, entry.bytes)
    if (entry.executable) yield* fs.chmod(target, 0o755)
  }
})

/** What one side did to a path, against the version the change started from. */
const did = (base: TreeFile | undefined, side: TreeFile | undefined): IncomingConflict['author'] =>
  side === undefined ? 'deleted' : base === undefined ? 'added' : 'changed'

/** The same bytes, whatever the mode: the integrity `plugins.lock.json` records is over paths and content alone. */
const unchanged = (left: TreeFile | undefined, right: TreeFile | undefined) =>
  left === undefined || right === undefined ? left === right : bytesEqual(left.bytes, right.bytes)

/** Lines with their endings kept, so a merge never changes a file's last byte. */
const linesOf = (text: string): ReadonlyArray<string> => text.match(/[^\n]*\n|[^\n]+$/gu) ?? []

type BothChanged = { readonly merged: TreeFile; readonly conflicts?: never } | { readonly merged?: never; readonly conflicts: ReadonlyArray<IncomingConflict> }

/**
 * One file both sides changed: a text merge where the bytes are text, a structured conflict everywhere else. Answers the
 * merged file, or the conflicts and no file (the caller keeps the version that runs).
 */
const mergeBoth = (input: {
  readonly path: string
  readonly base: TreeFile | undefined
  readonly edited: TreeFile
  readonly author: TreeFile
}): BothChanged => {
  const { path, base, edited, author } = input
  const sides = { paths: [path], author: did(base, author), edited: did(base, edited) } as const
  const conflict = (kind: IncomingConflict['kind'], lines?: NonNullable<IncomingConflict['lines']>): BothChanged => ({
    conflicts: [{ kind, ...sides, ...(lines === undefined ? {} : { lines }) }],
  })
  if (base === undefined) return conflict('add-add')
  if (isBinary(edited.bytes) || isBinary(author.bytes) || isBinary(base.bytes)) return conflict('binary')
  if (edited.executable !== author.executable) return conflict('mode')
  const editedText = textOf(edited.bytes)
  const baseText = textOf(base.bytes)
  const authorText = textOf(author.bytes)
  // No zero byte and still not UTF-8: bytes neither side wrote as text, so the merge keeps the version that runs.
  if (editedText === undefined || baseText === undefined || authorText === undefined) return conflict('binary')
  const regions = diff3Merge(linesOf(editedText), linesOf(baseText), linesOf(authorText))
  const written: Array<string> = []
  const found: Array<IncomingConflict> = []
  for (const region of regions) {
    if (region.conflict === undefined) {
      written.push(...(region.ok ?? []))
      continue
    }
    const { a, aIndex, b, bIndex } = region.conflict
    found.push({
      kind: 'text',
      ...sides,
      // The one-based lines each side holds there, `end` under `start` for a side that has none.
      lines: {
        author: { start: bIndex + 1, end: bIndex + b.length },
        edited: { start: aIndex + 1, end: aIndex + a.length },
      },
    })
  }
  if (found.length > 0) return { conflicts: found }

  return { merged: { bytes: encoder.encode(written.join('')), executable: edited.executable } }
}

/**
 * B, E and N per file: the author's where the change touched nothing, yours where the author did, either where both
 * changed it the same way, and a merge or a structured conflict where both changed it differently.
 */
const mergeTrees = (input: { readonly base: Tree; readonly edited: Tree; readonly author: Tree }): TreeMerge => {
  const files = new Map<string, TreeFile>()
  const rows: Array<IncomingFile> = []
  const conflicts: Array<IncomingConflict> = []
  const paths = [...new Set([...input.base.keys(), ...input.edited.keys(), ...input.author.keys()])].sort()
  for (const path of paths) {
    const base = input.base.get(path)
    const edited = input.edited.get(path)
    const author = input.author.get(path)
    const keep = (file: TreeFile | undefined, status: IncomingFile['status']) => {
      if (file !== undefined) files.set(path, file)
      rows.push({ path, status })
    }
    // The change touched nothing here: the author's version, a deletion of theirs included.
    if (unchanged(edited, base)) {
      keep(author, 'from-author')
      continue
    }
    // The author touched nothing here: what runs stays, a deletion of yours included.
    if (unchanged(author, base)) {
      keep(edited, 'kept-as-edited')
      continue
    }
    // Both made the same change: there is nothing to decide.
    if (unchanged(edited, author)) {
      keep(edited, 'merged')
      continue
    }
    if (edited === undefined || author === undefined) {
      conflicts.push({ kind: 'delete-edit', paths: [path], author: did(base, author), edited: did(base, edited) })
      keep(edited, 'conflict')
      continue
    }
    const outcome = mergeBoth({ path, base, edited, author })
    if (outcome.merged !== undefined) {
      files.set(path, outcome.merged)
      rows.push({ path, status: 'merged' })
      continue
    }
    // A conflict decides nothing: the merge holds the version that runs, so nothing unreviewed could ever serve.
    conflicts.push(...(outcome.conflicts ?? []))
    keep(edited, 'conflict')
  }

  return { files, rows, conflicts }
}

/**
 * How much the author's version changes since the one the change started from: counted from the two author trees, never
 * read off a model's words, and never mixed with what the change did to the running tree.
 */
const sizeOf = (input: { readonly base: Tree; readonly author: Tree }): IncomingSize => {
  let added = 0
  let changed = 0
  let bytes = 0
  for (const [path, file] of input.author) {
    const mine = input.base.get(path)
    if (mine !== undefined && bytesEqual(mine.bytes, file.bytes)) continue
    if (mine === undefined) added += 1
    else changed += 1
    bytes += file.bytes.length
  }
  let removed = 0
  for (const path of input.base.keys()) if (!input.author.has(path)) removed += 1

  return { files: input.author.size, added, changed, removed, bytes }
}

const bound = (text: string): string | null => {
  const trimmed = text.trim()
  if (trimmed.length === 0) return null
  if (trimmed.length <= notesLimit) return trimmed
  const cut = trimmed.lastIndexOf('\n', notesLimit)

  return cut <= 0 ? trimmed.slice(0, notesLimit) : trimmed.slice(0, cut)
}

/** The author's notes: the first section of the `CHANGELOG.md` the version ships, or `null` when it ships none. */
const notesOf = (tree: Tree): string | null => {
  const file = tree.get(notesFile)
  if (file === undefined) return null
  const whole = reader.decode(file.bytes)
  const first = whole.indexOf('\n## ')
  if (first < 0) return bound(whole)
  const next = whole.indexOf('\n## ', first + 1)

  return bound(whole.slice(first + 1, next < 0 ? undefined : next))
}

/** Reading, writing and merging the trees the author's update is made of: what `plugins.edit.incoming` answers from. */
export class Incoming {
  static readonly readTree = readTree
  static readonly writeTree = writeTree
  static readonly mergeTrees = mergeTrees
  static readonly sizeOf = sizeOf
  static readonly notesOf = notesOf
}
