import { Effect, FileSystem, Glob, Path, type PlatformError } from 'effect'

/** VCS metadata: never walked and never listed. */
export const vcsDirectories: ReadonlySet<string> = new Set(['.git', '.jj', '.hg', '.svn'])
/** Never walked, ignored or not: VCS metadata and dependency trees dominate a walk and are never what a search wants. */
const skippedDirectories = new Set([...vcsDirectories, 'node_modules'])
/** A dependency tree: listed as ignored even where no .gitignore names it. */
export const isDependencyDirectory = (name: string) => name === 'node_modules'

interface IgnoreRule {
  readonly glob: Glob.Glob
  readonly negate: boolean
  readonly directoryOnly: boolean
}

/**
 * The common subset of .gitignore: comments, `!` negation, a trailing `/` for directories, a leading or inner `/`
 * anchoring to the file's directory, and globs. The last matching rule wins, as in git.
 */
const parseGitignore = (text: string, base: string): ReadonlyArray<IgnoreRule> =>
  text.split(/\r?\n/u).flatMap(raw => {
    const line = raw.trimEnd()
    if (line === '' || line.startsWith('#')) return []
    const negate = line.startsWith('!')
    let pattern = negate ? line.slice(1) : line
    const directoryOnly = pattern.endsWith('/')
    if (directoryOnly) pattern = pattern.slice(0, -1)
    const anchored = pattern.includes('/')
    if (pattern.startsWith('/')) pattern = pattern.slice(1)
    if (pattern === '') return []
    const prefix = base === '' ? '' : `${base}/`
    return [{ glob: Glob.make(anchored ? `${prefix}${pattern}` : `${prefix}**/${pattern}`, { dot: true }), negate, directoryOnly }]
  })

export const isIgnored = (rules: ReadonlyArray<IgnoreRule>, relative: string, directory: boolean): boolean => {
  let ignored = false
  for (const rule of rules) if ((!rule.directoryOnly || directory) && Glob.match(rule.glob, relative)) ignored = !rule.negate
  return ignored
}

export interface WalkOptions {
  /** Absolute workspace root. */
  readonly root: string
  /** `/`-separated directory to walk, relative to the root (`''` for the root). */
  readonly base: string
}

/**
 * The .gitignore rules that apply to the entries of `base`: every ancestor's from the root down, then its own. A
 * missing .gitignore adds nothing.
 */
export const makeIgnoreRules = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  return (options: WalkOptions) => {
    const segments = options.base === '' ? [] : options.base.split('/')
    const directories = [...segments.map((_, index) => segments.slice(0, index).join('/')), options.base]
    return Effect.map(
      Effect.forEach(
        directories,
        relative =>
          fs.readFileString(path.join(options.root, relative, '.gitignore')).pipe(
            Effect.map(text => parseGitignore(text, relative)),
            Effect.catchReason('PlatformError', 'NotFound', () => Effect.succeed([])),
          ),
        { concurrency: 'unbounded' },
      ),
      rules => rules.flat(),
    )
  }
})

/**
 * Lists every non-ignored file under `base` as root-relative `/`-separated paths, sorted. Each .gitignore applies below
 * its directory, including those between the root and `base`. Symbolic links are listed, never followed, so a walk
 * cannot leave the workspace.
 */
export const makeWalker = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  return Effect.fn('workspace walk')(function* (options: WalkOptions) {
    const files: Array<string> = []

    const rulesOf = (directory: string, relative: string) =>
      fs.readFileString(path.join(directory, '.gitignore')).pipe(
        Effect.map(text => parseGitignore(text, relative)),
        Effect.catchReason('PlatformError', 'NotFound', () => Effect.succeed([])),
      )

    const visit = (directory: string, relative: string, inherited: ReadonlyArray<IgnoreRule>): Effect.Effect<void, PlatformError.PlatformError> =>
      Effect.gen(function* () {
        const entries = yield* fs.readDirectoryEntries(directory)
        const gitignore = entries.some(entry => entry.name === '.gitignore') ? yield* rulesOf(directory, relative) : []
        const rules = gitignore.length === 0 ? inherited : [...inherited, ...gitignore]
        const subdirectories: Array<{ readonly absolute: string; readonly relative: string }> = []
        for (const entry of entries) {
          const child = relative === '' ? entry.name : `${relative}/${entry.name}`
          const directoryEntry = entry.type === 'Directory'
          if (directoryEntry && skippedDirectories.has(entry.name)) continue
          if (isIgnored(rules, child, directoryEntry)) continue
          if (directoryEntry) subdirectories.push({ absolute: path.join(directory, entry.name), relative: child })
          else files.push(child)
        }
        yield* Effect.forEach(subdirectories, subdirectory => visit(subdirectory.absolute, subdirectory.relative, rules), {
          concurrency: 16,
          discard: true,
        })
      })

    const segments = options.base === '' ? [] : options.base.split('/')
    const ancestors = segments.map((_, index) => segments.slice(0, index).join('/'))
    const inherited = yield* Effect.forEach(ancestors, relative => rulesOf(path.join(options.root, relative), relative), { concurrency: 'unbounded' })
    yield* visit(path.join(options.root, options.base), options.base, inherited.flat())
    return files.sort()
  })
})
