import { Effect, Option, Path, Schema } from 'effect'

/** A plugin file whose own graph could not be read: it is gone or a directory it sits in is not readable. */
class ClosureUnreadable extends Schema.TaggedError<ClosureUnreadable>()('ClosureUnreadable', {
  reason: Schema.String,
  hint: Schema.String,
}) {
  override get message() {
    return `the import graph of ${this.reason} could not be read; ${this.hint}`
  }
}

/** What one plugin file imports, transitively: the code a plugin version is made of. */
export interface ImportClosure {
  /** Content hash of every file in the graph, so an edit anywhere in it is a new plugin version. */
  readonly hash: string
  /** The files read, relative to the plugin file's directory, sorted: the plugin file itself and its whole graph. */
  readonly files: ReadonlyArray<string>
  /**
   * Where a relative import (or one by the package's own name) that no file answers was looked for, relative like
   * `files`, sorted: a file that was deleted, or one that is still to be written. One of them appearing changes the graph.
   */
  readonly missing: ReadonlyArray<string>
  /** What `hash` is the hash of: one `<path>:<content hash>` line per file, the plugin file itself as `.`. */
  readonly tree: string
  /** The text of every file but the plugin file, by content hash. */
  readonly texts: ReadonlyMap<string, string>
}

/** A plugin's import graph is source a person wrote, not a data tree: past this many files it is not followed. */
const maxFiles = 200
/** Depth of relative imports followed from the plugin file. */
const maxDepth = 16

const specifier = /(?:\bfrom|\bimport)\s*\(?\s*['"]([^'"\n]+)['"]/gu

/** Every specifier one module's source imports, each once: static, re-exported and `import('…')` ones. */
export const importSpecifiers = (source: string): ReadonlyArray<string> => [
  ...new Set([...source.matchAll(specifier)].flatMap(match => (match[1] === undefined ? [] : [match[1]]))),
]

const isRelative = (name: string) => name.startsWith('./') || name.startsWith('../')

/**
 * The relative specifiers one module's source imports: `import x from './a.ts'`, `import './b.ts'`,
 * `export * from './c.ts'` and `import('./d.ts')`. A bare name (`effect`, `@notrecode/kernel`) is left to Node.
 */
export const relativeSpecifiers = (source: string): ReadonlyArray<string> => importSpecifiers(source).filter(isRelative)

/** What a relative specifier may name on disk: the file itself, then the extension a TypeScript import may leave out. */
const importCandidates = (name: string): ReadonlyArray<string> => [
  name,
  name.endsWith('.js') ? `${name.slice(0, -'.js'.length)}.ts` : name,
  `${name}.ts`,
  `${name}.tsx`,
  `${name}/index.ts`,
]

export interface ImportClosureOptions {
  /** The plugin file; its graph is followed from its own directory. */
  readonly entry: string
  /** Reads one file's text. A file that cannot be read is not part of the graph. */
  readonly read: (file: string) => Effect.Effect<string, unknown>
  /** Content hash of one file's text. */
  readonly hash: (text: string) => Effect.Effect<string, unknown>
  /**
   * Lists a directory's files recursively, relative to it. Given, the built UI beside the plugin file (`ui/**` files
   * `ui.module` serves: `.js`, `.mjs`, `.css`, `.html`) is part of the version, so a rebuilt island reloads its panel.
   */
  readonly list?: (directory: string) => Effect.Effect<ReadonlyArray<string>, unknown>
  /**
   * The absolute file a package's import of itself by name reaches (`@notrecode/fleet/builtin-plugin` inside fleet), or
   * nothing for any other bare name. Given, that file and its graph are followed like a relative import.
   */
  readonly own?: (specifier: string) => string | undefined
}

/** The plugin file's own line in a tree; the whole tree of a plugin that imports no file of its own. */
const ownLine = (contentHash: string) => `.:${contentHash}`

/** The files a tree names beside the plugin file: path relative to the plugin file's directory → content hash. */
const helpersIn = (tree: string): ReadonlyMap<string, string> =>
  new Map(
    tree.split('\n').flatMap(line => {
      const at = line.lastIndexOf(':')
      const name = line.slice(0, at)
      return at < 0 || name === '.' ? [] : [[name, line.slice(at + 1)] as const]
    }),
  )

/** The files under `ui/` that `ui.module` serves (`@notrecode/runtime-contracts/ui-host`). */
const servedUi = /\.(?:js|mjs|css|html)$/u

interface Reached {
  readonly file: string
  readonly source: string
  readonly depth: number
}

/**
 * Hashes a plugin file and every file it imports through relative paths, so editing a helper file a plugin imports is a
 * new version of that plugin. Deterministic: the same graph on disk hashes the same. The entry file is read strictly (a
 * plugin file that vanished is an error); everything else is read leniently, since a missing file is not in the graph.
 */
export const importClosure = Effect.fn('import closure')(function* (options: ImportClosureOptions) {
  const path = yield* Path.Path
  const first = yield* options.read(options.entry).pipe(
    Effect.catch(error =>
      Effect.fail(
        new ClosureUnreadable({
          reason: `${options.entry}: ${error instanceof Error ? error.message : String(error)}`,
          hint: 'fix the file or its permissions, and it is read again on the next file event',
        }),
      ),
    ),
  )
  const root = path.dirname(options.entry)
  const seen = new Set<string>([options.entry])
  const missing = new Set<string>()
  const lines: Array<string> = [ownLine(yield* options.hash(first))]
  const texts = new Map<string, string>()
  /** Breadth-first, so a wide graph is bounded before a deep one. */
  let level: ReadonlyArray<Reached> = [{ file: options.entry, source: first, depth: 0 }]
  while (level.length > 0 && seen.size < maxFiles) {
    const next: Array<Reached> = []
    // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop -- a graph walk is ordered, and its hash covers the order
    for (const current of level) {
      if (current.depth >= maxDepth) continue
      // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop -- the same ordered walk
      for (const name of importSpecifiers(current.source)) {
        if (seen.size >= maxFiles) break
        const target = isRelative(name) ? name : options.own?.(name)
        if (target === undefined) continue
        const directory = path.dirname(current.file)
        let found: { readonly file: string; readonly source: string } | undefined
        for (const candidate of importCandidates(target)) {
          // The first candidate that exists is the file: the order is the resolution order.
          const text = yield* Effect.option(options.read(path.resolve(directory, candidate)))
          if (Option.isSome(text)) {
            found = { file: path.resolve(directory, candidate), source: text.value }
            break
          }
        }
        if (found === undefined) {
          for (const candidate of importCandidates(target)) missing.add(path.relative(root, path.resolve(directory, candidate)))
          continue
        }
        if (seen.has(found.file)) continue
        seen.add(found.file)
        const contentHash = yield* options.hash(found.source)
        texts.set(contentHash, found.source)
        lines.push(`${path.relative(root, found.file)}:${contentHash}`)
        next.push({ ...found, depth: current.depth + 1 })
      }
    }
    level = next
  }
  if (options.list !== undefined) {
    const ui = path.join(root, 'ui')
    const listed = yield* options.list(ui).pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))
    // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop -- sorted first, so the hash is ordered
    for (const name of [...listed].filter(name => servedUi.test(name)).sort()) {
      const file = path.join(ui, name)
      const text = yield* Effect.option(options.read(file))
      if (Option.isNone(text) || seen.has(file)) continue
      seen.add(file)
      const contentHash = yield* options.hash(text.value)
      texts.set(contentHash, text.value)
      lines.push(`${path.relative(root, file)}:${contentHash}`)
    }
  }

  const files = [...seen].map(file => path.relative(root, file)).sort()
  const tree = lines.sort().join('\n')
  return { hash: yield* options.hash(tree), files, missing: [...missing].sort(), tree, texts } satisfies ImportClosure
})

/** How a version's import graph is written down: the lines its hash covers, and what a relative import may name. */
export class ImportTree {
  static readonly candidates = importCandidates
  static readonly ownLine = ownLine
  static readonly helpersIn = helpersIn
}
