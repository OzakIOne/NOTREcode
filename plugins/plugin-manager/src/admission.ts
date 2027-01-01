import type { PluginManifest } from '@notrecode/runtime'
import { Effect, FileSystem, Path, Schema } from 'effect'
import type { PluginOperationFailed } from './contracts.ts'
import { Store } from './store.ts'

/**
 * Whether a plugin arrives with the source a person edits (plans/work/plugin-source.md, "One source rule at every
 * boundary"). The tree is read as files: nothing in it is imported, evaluated or run, and every refusal names its path.
 */

/** What a plugin may bring, and how much of it: one release of a real plugin several times over by default. */
const AdmissionLimits = Schema.Struct({
  files: Schema.Number,
  bytes: Schema.Number,
  /** Path segments: `src/ui/panel.ts` is three. */
  depth: Schema.Number,
  fileBytes: Schema.Number,
})
export type AdmissionLimits = typeof AdmissionLimits.Type

const defaultLimits: AdmissionLimits = { files: 20_000, bytes: 100 * 1024 * 1024, depth: 32, fileBytes: 20 * 1024 * 1024 }

/** One path the report names: a refusal says what may not come in, a flag what a person should look at. */
const AdmissionNote = Schema.Struct({ path: Schema.String, reason: Schema.String })
type AdmissionNote = typeof AdmissionNote.Type

export const AdmissionReport = Schema.Struct({
  /** `true`: the tree holds the source a person edits. Reading it never ran it. */
  admitted: Schema.Boolean,
  files: Schema.Number,
  bytes: Schema.Number,
  /** What may not be installed, each with the path it names. */
  refusals: Schema.Array(AdmissionNote),
  /** What a person should look at before installing: a heuristic alone never refuses. */
  flagged: Schema.Array(AdmissionNote),
  /** The inputs the entry needs and the tree does not carry, the first missing import included. */
  unresolved: Schema.Array(Schema.String),
  message: Schema.String,
  hint: Schema.String,
})
export type AdmissionReport = typeof AdmissionReport.Type

/** Never part of a plugin's source: version control metadata and installed dependencies, as `contentHash` skips them. */
const skipped = new Set(['.git', 'node_modules', '.DS_Store'])

/** Folders a build writes into: an entry under one of them is output until the source it came from is in the tree too. */
const buildFolders = new Set(['dist', 'build', 'out', 'lib'])

const outputFile = /\.(?:js|mjs|cjs)$/u
const authoredFile = /\.(?:ts|tsx|mts|cts)$/u
const builtPath = /(?:^|\/)(?:dist|build|out|lib)\//u
const scriptFile = /\.(?:ts|tsx|mts|cts|js|mjs|cjs|jsx)$/u
const plainScript = /\.(?:js|mjs|cjs)$/u

/** What a relative import may name, in the order a reader looks: the file as written, then its extensions, then its index. */
const extensions = ['.ts', '.tsx', '.mts', '.cts', '.js', '.mjs', '.cjs', '.json']

/** Every form a relative import takes: `import … from './x'`, `export … from`, `import './x'`, `import('./x')`, `require('./x')`. */
const relativeImport = /(?:^|[^\w$.'"])(?:from|import|require)\s*(?:\(\s*)?['"](\.[^'"\s]*)['"]/gu

/** Patterns a bundle leaves behind, by bundler: a match flags the file for inspection and refuses nothing. */
const wrappers: ReadonlyArray<{ readonly pattern: RegExp; readonly reason: string }> = [
  { pattern: /__webpack_require__|webpackBootstrap|webpackChunk/u, reason: 'looks like a webpack bundle' },
  { pattern: /__esm\(|__commonJS\(|__toESM\(/u, reason: 'looks like an esbuild bundle' },
  { pattern: /createCommonjsModule|__rollup/u, reason: 'looks like a rollup bundle' },
]

const maxUnresolved = 10
const maxScannedFiles = 200
const longLine = 1_000

const describeBytes = (bytes: number): string => {
  if (bytes < 1024) return `${bytes} bytes`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} kB`
  return `${Math.round(bytes / (1024 * 1024))} MB`
}

/** Where one relative import leads inside the folder, or `null` when it steps out of it. */
const joinedPath = (fromFile: string, specifier: string): string | null => {
  const segments = fromFile.split('/').slice(0, -1)
  for (const part of specifier.split('/')) {
    if (part === '' || part === '.') continue
    if (part !== '..') {
      segments.push(part)
      continue
    }
    if (segments.length === 0) return null
    segments.pop()
  }
  return segments.join('/')
}

/** The first file one import target names: itself, itself with an extension, or its index file. */
const firstExisting = (target: string, files: ReadonlySet<string>): string | undefined => {
  if (files.has(target)) return target
  const stem = target.replace(/\.[a-z0-9]+$/iu, '')
  const candidates = [...extensions.map(extension => `${stem}${extension}`), ...extensions.map(extension => `${target}/index${extension}`)]
  return candidates.find(candidate => files.has(candidate))
}

/** The file a person would edit beside a build folder: `dist/main.js` needs `src/main.ts`. */
const editablePath = (built: string): string => {
  const segments = built.split('/')
  const folder = Math.max(
    segments.findIndex(segment => buildFolders.has(segment)),
    0,
  )
  const base = (segments[segments.length - 1] ?? 'main.js').replace(outputFile, '')
  return [...segments.slice(0, folder), 'src', `${base}.ts`].join('/')
}

/** What one file's text looks like enough of a build to be worth a look, in plain words. */
const flagsOf = (text: string): ReadonlyArray<string> => {
  const reasons: Array<string> = []
  if (text.split('\n').some(line => line.length > longLine)) reasons.push('has a line over 1 000 characters, as a minified file does')
  if (/\/\/# sourceMappingURL=/u.test(text)) reasons.push('ends with a //# sourceMappingURL comment, as built output does')
  for (const wrapper of wrappers) {
    if (!wrapper.pattern.test(text)) continue
    reasons.push(wrapper.reason)
    break
  }
  return reasons
}

/** One path the report refuses, with the recovery path the report's hint reads for the first of them. */
type Problem = { readonly path: string; readonly reason: string; readonly hint: string }

export const admitSource = Effect.fn('plugin source admit')(function* (input: {
  readonly root: string
  readonly manifest: PluginManifest
  readonly limits?: Partial<AdmissionLimits> | undefined
}) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const limits = { ...defaultLimits, ...input.limits }
  const root = path.resolve(input.root)
  if (!(yield* fs.exists(root)))
    return yield* Store.failed(`${input.root} does not exist`, 'Install the folder the plugin is in, or install from its git URL or npm package.')
  const readFailure = Store.orFail(`Check that ${root} is a folder this installation can read, then install it again.`)

  const files: Array<string> = []
  const folders: Array<string> = []
  const problems: Array<Problem> = []
  const flagged: Array<AdmissionNote> = []
  const unresolved: Array<string> = []

  /** A path the tree names, as the folder-relative POSIX path it is, or `null` when it leaves the folder. */
  const inside = (relative: string): string | null => {
    if (path.isAbsolute(relative)) return null
    const resolved = path.relative(root, path.join(root, relative))
    return resolved === '' || resolved.startsWith('..') || path.isAbsolute(resolved) ? null : resolved.split(path.sep).join('/')
  }

  const walk = (relative: string): Effect.Effect<void, PluginOperationFailed, FileSystem.FileSystem> =>
    Effect.gen(function* () {
      // A tree deeper than the limit is refused at the folder that crosses it, and not walked any further.
      if (relative !== '' && relative.split('/').length > limits.depth) {
        problems.push({
          path: relative,
          reason: `sits more than ${limits.depth} folders deep`,
          hint: 'Ship the source in the folders the editor shows, without a generated tree.',
        })
        return
      }
      if (files.length > limits.files) return
      const entries = yield* fs.readDirectoryEntries(path.join(root, relative)).pipe(readFailure)
      for (const entry of [...entries].sort((left, right) => left.name.localeCompare(right.name))) {
        if (skipped.has(entry.name)) continue
        const child = relative === '' ? entry.name : `${relative}/${entry.name}`
        if (inside(child) === null) {
          problems.push({
            path: child,
            reason: 'leaves the plugin folder',
            hint: 'Ship only files inside the plugin folder: an archive that names a path beside it is not installable.',
          })
          continue
        }
        if (entry.type === 'SymbolicLink') {
          problems.push({ path: child, reason: 'is a symbolic link', hint: `Replace ${child} with the file it points at, then install it again.` })
          continue
        }
        if (entry.type === 'Directory') {
          folders.push(child)
          yield* walk(child)
          continue
        }
        if (entry.type !== 'File') {
          problems.push({ path: child, reason: 'is a special file, not a plain file', hint: `Remove ${child}: a plugin ships plain files.` })
          continue
        }
        files.push(child)
        if (files.length > limits.files) break
      }
    })
  yield* walk('')

  const sizes = yield* Effect.forEach(
    files,
    file =>
      fs.stat(path.join(root, file)).pipe(
        readFailure,
        Effect.map(info => ({ path: file, bytes: Number(info.size) })),
      ),
    { concurrency: 16 },
  )
  const bytes = sizes.reduce((total, file) => total + file.bytes, 0)
  const largest = sizes.reduce<{ readonly path: string; readonly bytes: number } | undefined>(
    (biggest, file) => (biggest === undefined || file.bytes > biggest.bytes ? file : biggest),
    undefined,
  )
  const known = new Set(files)

  const crossing = files[limits.files]
  if (crossing !== undefined)
    problems.push({
      path: crossing,
      reason: `is past the ${limits.files}-file limit a plugin may bring`,
      hint: 'Ship the source a person edits without build output, tests or sample data, then install it again.',
    })
  if (bytes > limits.bytes)
    problems.push({
      path: largest?.path ?? '.',
      reason: `takes the plugin over the ${describeBytes(limits.bytes)} it may bring`,
      hint: 'Ship the source a person edits without build output, tests or sample data, then install it again.',
    })
  const deepest = sizes.find(file => file.path.split('/').length > limits.depth)
  if (deepest !== undefined)
    problems.push({
      path: deepest.path,
      reason: `sits more than ${limits.depth} folders deep`,
      hint: 'Ship the source in the folders the editor shows, without a generated tree.',
    })
  if (largest !== undefined && largest.bytes > limits.fileBytes)
    problems.push({
      path: largest.path,
      reason: `is larger than the ${describeBytes(limits.fileBytes)} one file may be`,
      hint: 'Ship the source file a person edits, not a generated or vendored one.',
    })

  const folded = new Map<string, string>()
  for (const relative of [...folders, ...files]) {
    const key = relative.normalize('NFC').toLowerCase()
    const first = folded.get(key)
    if (first === undefined) {
      folded.set(key, relative)
      continue
    }
    problems.push({
      path: relative,
      reason: `has the same name as ${first} once case and Unicode are folded`,
      hint: `Rename one of the two: only one of ${first} and ${relative} can exist on a machine that folds case.`,
    })
  }

  const entry = input.manifest.entry
  const entryPath = entry === undefined ? null : inside(entry)
  if (entry === undefined)
    problems.push({
      path: 'entry',
      reason: 'is missing from the manifest, so there is no source to edit',
      hint: 'Set "entry" to the module a person edits, such as src/main.ts.',
    })
  else if (entryPath === null) problems.push({ path: entry, reason: 'leaves the plugin folder', hint: 'Point "entry" at the module inside the plugin folder.' })
  else if (!known.has(entryPath))
    problems.push({
      path: entryPath,
      reason: 'is the entry its manifest names, and the plugin does not include it',
      hint: `Include ${entryPath}, then install it again.`,
    })

  if (input.manifest.kind === 'stdio') {
    for (const [index, argument] of (input.manifest.command ?? []).entries()) {
      if (index === 0 || path.isAbsolute(argument)) continue
      if (path.extname(argument) === '' && !argument.includes('/')) continue
      const named = inside(argument)
      if (named === null) problems.push({ path: argument, reason: 'leaves the plugin folder', hint: 'Run a program inside the plugin folder.' })
      else if (!known.has(named))
        problems.push({
          path: named,
          reason: 'is the file its manifest runs as the command, and the plugin does not include it',
          hint: `Include ${named}, then install it again.`,
        })
    }
  }

  const authored =
    sizes.some(file => authoredFile.test(file.path) && !builtPath.test(file.path)) || folders.some(folder => folder === 'src' || folder.endsWith('/src'))
  const outputOnly = entryPath !== null && outputFile.test(entryPath) && builtPath.test(entryPath) && !authored ? entryPath : null
  if (outputOnly !== null) {
    const editable = editablePath(outputOnly)
    problems.push({
      path: outputOnly,
      reason: 'is built output, and the source it was built from is not in the plugin',
      hint: `Include the editable entry such as ${editable}, its imports and view sources, then point the manifest at that entry.`,
    })
    unresolved.push(editable)
  }

  if (entryPath !== null && known.has(entryPath) && scriptFile.test(entryPath)) {
    const noteMissing = (importer: string, target: string, outside: boolean) => {
      if (unresolved.includes(target) || unresolved.length >= maxUnresolved) return
      unresolved.push(target)
      problems.push({
        path: target,
        reason: outside ? `is imported by ${importer} and steps outside the plugin folder` : `is imported by ${importer} and missing from the plugin`,
        hint: outside ? `Move what ${importer} imports into the plugin folder, or drop the import.` : `Include ${target}, then install it again.`,
      })
    }
    const queue = [entryPath]
    const read = new Set<string>()
    while (queue.length > 0 && read.size < maxScannedFiles) {
      const file = queue.shift()
      if (file === undefined || read.has(file)) continue
      read.add(file)
      const text = yield* fs.readFileString(path.join(root, file)).pipe(readFailure)
      for (const match of text.matchAll(relativeImport)) {
        const specifier = match[1] ?? ''
        const target = joinedPath(file, specifier)
        if (target === null) {
          noteMissing(file, specifier, true)
          continue
        }
        const found = firstExisting(target, known)
        if (found === undefined) {
          noteMissing(file, target, false)
          continue
        }
        if (scriptFile.test(found)) queue.push(found)
      }
    }
  }

  const opened = yield* Effect.forEach(
    files.filter(file => plainScript.test(file)),
    file =>
      fs.readFileString(path.join(root, file)).pipe(
        readFailure,
        Effect.map(text => ({ path: file, text })),
      ),
    { concurrency: 8 },
  )
  for (const file of opened) {
    const reasons = flagsOf(file.text)
    if (reasons.length > 0) flagged.push({ path: file.path, reason: reasons.join(' and ') })
  }

  const admitted = problems.length === 0
  let message = `Source present: ${files.length} files, ${describeBytes(bytes)}, and ${entryPath ?? entry} is the file to edit.`
  let hint = `Edit ${entryPath ?? entry} to change what ${input.manifest.id} does, or run notre plugins update ${input.manifest.id}.`
  if (flagged.length > 0) {
    message = `Source present, with ${flagged.length} ${flagged.length === 1 ? 'file' : 'files'} to look at: ${files.length} files, ${describeBytes(bytes)}.`
    hint = `Look at ${flagged[0]?.path ?? 'the flagged file'} before you install it: it reads like built output, and the source beside it is what a person edits.`
  }
  if (problems.length > 0) {
    const first = problems[0]
    message = `${input.manifest.id} was not installed: ${first?.path ?? 'its files'} ${first?.reason ?? 'cannot be used'}.`
    hint = first?.hint ?? 'Install a plugin folder that carries the source a person edits.'
  }
  if (outputOnly !== null) {
    message = `Only ${outputOnly} was supplied.`
    hint = `Include the editable entry such as ${editablePath(outputOnly)}, its imports and view sources, then point the manifest at that entry.`
  }

  const report: AdmissionReport = {
    admitted,
    files: files.length,
    bytes,
    refusals: problems.map(problem => ({ path: problem.path, reason: problem.reason })),
    flagged,
    unresolved,
    message,
    hint,
  }
  return report
})
