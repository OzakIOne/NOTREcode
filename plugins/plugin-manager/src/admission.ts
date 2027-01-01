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
export type AdmissionNote = typeof AdmissionNote.Type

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

/** Folders a build writes into, read to name the file an entry came from: `dist/main.js` reads as `src/main.ts`. */
const buildFolders = new Set(['dist', 'build', 'out', 'lib'])

/**
 * The folders whose name is itself evidence of a build. `lib` is not one: a hand-written `lib/main.js` is ordinary
 * source. A file's own text saying it is a bundle, a source map comment or a minified line is the other evidence.
 */
const outputFolders = new Set(['dist', 'build', 'out'])

const builtFile = /\.(?:js|mjs|cjs)$/u
/**
 * What a person edits: TypeScript, TSX and JSX. A `.d.ts` is generated from the code beside it and a `vite.config.ts`
 * configures a build, so neither is the source of an entry.
 */
const editableFile = /(?<!\.d)\.(?:ts|tsx|mts|cts|jsx)$/u
const configFile = /(?:^|\/)[^/]*\.config\.[a-z]+$/u
const scriptFile = /\.(?:ts|tsx|mts|cts|jsx|js|mjs|cjs)$/u
const plainScript = /\.(?:js|mjs|cjs)$/u

/** What a relative import may name, in the order a reader looks: the file as written, then its extensions, then its index. */
const extensions = ['.ts', '.tsx', '.mts', '.cts', '.js', '.mjs', '.cjs', '.jsx', '.json', '.d.ts']

/**
 * The TypeScript names a written `.js` import may stand for, and only those: `./panel.css` is missing when `panel.ts`
 * is the only file there, because a stylesheet is not a TypeScript module with another extension. A declaration counts:
 * an `import type` may name one, and it is gone before the plugin runs.
 */
const typescriptNames = new Map<string, ReadonlyArray<string>>([
  ['.js', ['.ts', '.tsx', '.d.ts']],
  ['.mjs', ['.mts', '.d.mts']],
  ['.cjs', ['.cts', '.d.cts']],
])

/** Every form a relative import takes: `from './x'`, `import './x'`, `import('./x')`, `require('./x')`, matched on code with comments and string contents taken out. */
const relativeImport = /(?:^|[^\w$.])(?:from|import|require)\s*\(?\s*['"]/gu

/** Patterns a bundle leaves behind, by bundler: a match flags the file for inspection and refuses nothing. */
const wrappers: ReadonlyArray<{ readonly pattern: RegExp; readonly reason: string }> = [
  { pattern: /__webpack_require__|webpackBootstrap|webpackChunk/u, reason: 'looks like a webpack bundle' },
  { pattern: /__esm\(|__commonJS\(|__toESM\(/u, reason: 'looks like an esbuild bundle' },
  { pattern: /createCommonjsModule|__rollup/u, reason: 'looks like a rollup bundle' },
]

const maxUnresolved = 10
const longLine = 1_000

const describeBytes = (bytes: number): string => {
  if (bytes < 1024) return `${bytes} bytes`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} kB`
  return `${Math.round(bytes / (1024 * 1024))} MB`
}

/** What the manifest is called in this tree, so a hint names the file a person opens. */
const manifestName = (files: ReadonlySet<string>): string =>
  files.has('notrecode.plugin.json') ? 'notrecode.plugin.json' : files.has('package.json') ? 'the "notrecode" block of package.json' : 'its manifest'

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

/** The first file one import target names: the file as written, its TypeScript name, or its index file. */
const firstExisting = (target: string, files: ReadonlySet<string>): string | undefined => {
  if (files.has(target)) return target
  const extension = /\.(?:[a-z0-9]+)$/iu.exec(target)?.[0] ?? ''
  const stem = target.slice(0, target.length - extension.length)
  const named = typescriptNames.get(extension.toLowerCase())
  const candidates = named !== undefined ? named.map(name => `${stem}${name}`) : extension === '' ? extensions.map(name => `${target}${name}`) : []
  return [...candidates, ...extensions.map(name => `${target}/index${name}`)].find(candidate => files.has(candidate))
}

/** The file a person would edit beside a build folder: `dist/main.js` needs `src/main.ts`. */
const editablePath = (built: string): string => {
  const segments = built.split('/')
  const folder = Math.max(
    segments.findIndex(segment => buildFolders.has(segment)),
    0,
  )
  const base = (segments[segments.length - 1] ?? 'main.js').replace(builtFile, '')
  return [...segments.slice(0, folder), 'src', `${base}.ts`].join('/')
}

/** Whether what imports may point at is source a person edits: not a declaration, not a config file. */
const isEditable = (file: string): boolean => editableFile.test(file) && !configFile.test(file)

/** A file in a `src` folder that is not itself inside a build folder: output written under `dist/src/` is not source. */
const inSourceFolder = (file: string): boolean => {
  const segments = file.split('/').slice(0, -1)
  const source = segments.lastIndexOf('src')
  return source !== -1 && !segments.slice(0, source).some(segment => buildFolders.has(segment))
}

/** The names a built entry came from: the same file under the `src` folder beside its build folder. */
const mirroredSource = (built: string): ReadonlyArray<string> => {
  const segments = built.split('/')
  const folder = segments.findIndex(segment => buildFolders.has(segment))
  const prefix = folder <= 0 ? [] : segments.slice(0, folder)
  const base = (segments[segments.length - 1] ?? 'main.js').replace(builtFile, '')
  return ['.ts', '.tsx', '.mts', '.cts', '.jsx'].map(extension => [...prefix, 'src', `${base}${extension}`].join('/'))
}

/** The source a built entry came from: its own name under the `src` folder, or else an editable file in a source folder. */
const sourceOf = (built: string, files: ReadonlySet<string>): string | undefined => {
  const mirrored = mirroredSource(built).find(candidate => files.has(candidate))
  if (mirrored !== undefined) return mirrored
  return [...files].sort((left, right) => left.localeCompare(right)).find(file => isEditable(file) && inSourceFolder(file))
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

/** Words whose bracketed condition a regular expression may follow: `if (x) /re/`. */
const conditionKeywords = new Set(['if', 'while', 'for', 'with'])

/** Words after which a `/` starts a regular expression rather than dividing. */
const regexKeywords = new Set(['return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void', 'throw', 'case', 'do', 'else', 'yield', 'await'])

/**
 * A file's text with its comments removed and its string contents blanked, plus each string's text by the offset of
 * its quote: an import a person commented out, or one written inside a string, is not an import the tree must carry.
 * A template's `${…}` is code, read by the same rules (its comments, strings, regular expressions, nested templates and
 * braces), so an import written there is followed like any other.
 */
const codeOnly = (text: string) => {
  const code = text.split('')
  const strings = new Map<number, string>()
  const blank = (from: number, to: number) => {
    for (let at = from; at < to; at += 1) if (code[at] !== '\n') code[at] = ' '
  }
  const readString = (at: number): number => {
    const quote = text[at]
    let cursor = at + 1
    let value = ''
    while (cursor < text.length) {
      const inner = text[cursor]
      if (inner === '\\') {
        value += text[cursor + 1] ?? ''
        cursor += 2
        continue
      }
      if (inner === quote || inner === '\n') break
      value += inner
      cursor += 1
    }
    strings.set(at, value)
    blank(at + 1, cursor)
    return cursor + 1
  }
  // A `/` starts a regular expression where a value is expected and divides after a value, as the language reads it.
  // The character before the slash is not always enough: `i++ /`, `x! /` and `x.of /` end a value, `if (x) /` does not,
  // and `</b>` and `<F {...p} />` are tags. A slash with no closing slash on its line divides.
  const previous = (at: number): number => {
    let before = at - 1
    while (before >= 0 && /\s/u.test(code[before] ?? '')) before -= 1
    return before
  }
  const wordBefore = (end: number) => {
    let start = end
    while (start > 0 && /[\w$]/u.test(code[start - 1] ?? '')) start -= 1
    return { word: code.slice(start, end + 1).join(''), start }
  }
  const endsValue = (at: number): boolean => {
    const last = code[at]
    if (last === undefined) return false
    if (last === ')' || last === ']') return true
    return /[\w$]/u.test(last) && !regexKeywords.has(wordBefore(at).word)
  }
  const regexCanStart = (at: number): boolean => {
    const before = previous(at)
    const last = code[before]
    if (last === undefined) return true
    if (last === '<') return false
    if (text[at + 1] === '>' && !/[(,=:[!&|?;+\-*%~^]/u.test(last)) return false
    if ((last === '+' || last === '-') && code[before - 1] === last) return false
    if (last === '!') return !endsValue(previous(before))
    if (last === ')') {
      let depth = 0
      let open = before
      for (; open >= 0; open -= 1) {
        if (code[open] === ')') depth += 1
        if (code[open] === '(') depth -= 1
        if (depth === 0) break
      }
      const keyword = previous(open)
      return /[\w$]/u.test(code[keyword] ?? '') && conditionKeywords.has(wordBefore(keyword).word)
    }
    if (/[(,=:[&|?{};+\-*%>~^}]/u.test(last)) return true
    if (!/[\w$]/u.test(last)) return false
    const { word, start } = wordBefore(before)
    if (code[previous(start)] === '.') return false
    return regexKeywords.has(word)
  }
  // The offset after a regular expression's closing slash, or -1 when its line has none: then the slash divides.
  const readRegex = (at: number): number => {
    let cursor = at + 1
    let inClass = false
    while (cursor < text.length) {
      const inner = text[cursor]
      if (inner === '\\') {
        cursor += 2
        continue
      }
      if (inner === '\n') return -1
      if (inner === '[') inClass = true
      else if (inner === ']') inClass = false
      else if (inner === '/' && !inClass) break
      cursor += 1
    }
    if (cursor >= text.length) return -1
    blank(at + 1, cursor)
    return cursor + 1
  }
  // Reads code from `from`; inside a `${…}` it stops at the brace that closes it and answers that brace's offset.
  const readCode = (from: number, inExpression: boolean): number => {
    let at = from
    let depth = 0
    while (at < text.length) {
      const char = text[at]
      const next = text[at + 1]
      if (char === '/' && next === '/') {
        const end = text.indexOf('\n', at)
        const stop = end === -1 ? text.length : end
        blank(at, stop)
        at = stop
        continue
      }
      if (char === '/' && next === '*') {
        const end = text.indexOf('*/', at + 2)
        const stop = end === -1 ? text.length : end + 2
        blank(at, stop)
        at = stop
        continue
      }
      if (char === '/' && regexCanStart(at)) {
        const after = readRegex(at)
        if (after !== -1) {
          at = after
          continue
        }
      }
      if (char === '"' || char === "'") {
        at = readString(at)
        continue
      }
      if (char === '`') {
        at = readTemplate(at)
        continue
      }
      if (char === '{') depth += 1
      if (char === '}') {
        if (inExpression && depth === 0) return at
        depth -= 1
      }
      at += 1
    }
    return text.length
  }
  // A template's text is blanked; only one with no `${…}` keeps its text, since only that one can name a module.
  const readTemplate = (at: number): number => {
    let cursor = at + 1
    let textFrom = cursor
    let value = ''
    let plain = true
    while (cursor < text.length) {
      const inner = text[cursor]
      if (inner === '\\') {
        value += text[cursor + 1] ?? ''
        cursor += 2
        continue
      }
      if (inner === '`') break
      if (inner === '$' && text[cursor + 1] === '{') {
        blank(textFrom, cursor)
        plain = false
        cursor = readCode(cursor + 2, true) + 1
        textFrom = cursor
        continue
      }
      value += inner
      cursor += 1
    }
    blank(textFrom, cursor)
    if (plain) strings.set(at, value)
    return cursor + 1
  }
  readCode(0, false)
  return { code: code.join(''), strings }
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
        const child = relative === '' ? entry.name : `${relative}/${entry.name}`
        if (inside(child) === null) {
          problems.push({
            path: child,
            reason: 'leaves the plugin folder',
            hint: 'Ship only files inside the plugin folder: an archive that names a path beside it is not installable.',
          })
          continue
        }
        // A link is refused whatever it is called: `.git` or `node_modules` may not stand in for the files they point at.
        if (entry.type === 'SymbolicLink') {
          problems.push({ path: child, reason: 'is a symbolic link', hint: `Replace ${child} with the file it points at.` })
          continue
        }
        if (skipped.has(entry.name)) continue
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
      hint: 'Ship the source a person edits without build output, tests or sample data.',
    })
  if (bytes > limits.bytes)
    problems.push({
      path: largest?.path ?? '.',
      reason: `takes the plugin over the ${describeBytes(limits.bytes)} it may bring`,
      hint: 'Ship the source a person edits without build output, tests or sample data.',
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

  const opened = yield* Effect.forEach(
    files.filter(file => plainScript.test(file)),
    file =>
      fs.readFileString(path.join(root, file)).pipe(
        readFailure,
        Effect.map(text => ({ path: file, text })),
      ),
    { concurrency: 8 },
  )
  const reasons = new Map(opened.map(file => [file.path, flagsOf(file.text)] as const))
  for (const file of opened) {
    const found = reasons.get(file.path) ?? []
    if (found.length > 0) flagged.push({ path: file.path, reason: found.join(' and ') })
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
      hint: `Include ${entryPath}.`,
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
          hint: `Include ${named}.`,
        })
    }
  }

  /** The entry when the manifest runs a JavaScript file: it may be source a person edits, or what a build wrote. */
  const outputEntry = entryPath !== null && known.has(entryPath) && plainScript.test(entryPath) ? entryPath : null
  const sourceEntry = outputEntry === null ? undefined : sourceOf(outputEntry, known)
  // Built output is a claim about one file, and only evidence makes it: its own text, or a build folder with no source beside it.
  const built =
    outputEntry !== null &&
    sourceEntry === undefined &&
    ((reasons.get(outputEntry)?.length ?? 0) > 0 || outputEntry.split('/').some(segment => outputFolders.has(segment)))
  if (built && outputEntry !== null) {
    const editable = editablePath(outputEntry)
    problems.push({
      path: outputEntry,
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
        hint: outside ? `Move what ${importer} imports into the plugin folder, or drop the import.` : `Include ${target}.`,
      })
    }
    // Every file the entry imports is read: the limits bound how many a plugin may bring, so nothing is skipped in silence.
    const queue = [entryPath]
    const read = new Set<string>()
    while (queue.length > 0) {
      const file = queue.shift()
      if (file === undefined || read.has(file)) continue
      read.add(file)
      const { code, strings } = codeOnly(yield* fs.readFileString(path.join(root, file)).pipe(readFailure))
      for (const match of code.matchAll(relativeImport)) {
        const quote = (match.index ?? 0) + match[0].length - 1
        const specifier = (strings.get(quote) ?? '').replace(/[?#].*$/u, '')
        if (!specifier.startsWith('.')) continue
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

  const admitted = problems.length === 0
  const named = sourceEntry ?? entryPath ?? entry
  const points = sourceEntry !== undefined && outputEntry !== null
  let message = `Source present: ${files.length} files, ${describeBytes(bytes)}, and ${named} is the file to edit.`
  let hint = points
    ? `Point "entry" at ${sourceEntry} in ${manifestName(known)}, so a change starts from the source and not from ${outputEntry}.`
    : `Edit ${named} to change what ${input.manifest.id} does, or run notre plugins update ${input.manifest.id}.`
  if (flagged.length > 0) {
    message = `Source present, with ${flagged.length} ${flagged.length === 1 ? 'file' : 'files'} to look at: ${files.length} files, ${describeBytes(bytes)}, and ${named} is the file to edit.`
    if (!points)
      hint = `Look at ${flagged[0]?.path ?? 'the flagged file'} before you rely on it: it reads like built output, and the source beside it is what a person edits.`
  }
  if (problems.length > 0) {
    const first = problems[0]
    message = `${input.manifest.id} was refused: ${first?.path ?? 'its files'} ${first?.reason ?? 'cannot be used'}.`
    hint = first?.hint ?? 'Install a plugin folder that carries the source a person edits.'
  }
  if (built && outputEntry !== null) {
    message = `Only ${outputEntry} was supplied.`
    hint = `Include the editable entry such as ${editablePath(outputEntry)}, its imports and view sources, then point the manifest at that entry.`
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
