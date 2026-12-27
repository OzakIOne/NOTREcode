import { Effect, FileSystem, Path, Runtime, Schema } from 'effect'

/**
 * The feature map of the `verify-notrecode` skill (`.agents/skills/verify-notrecode/references/feature-map.md`): one table
 * row per operation namespace, with every operation id of the registry, the commands that drive it and where its
 * recorded evidence lives. `--check` fails when the map and the registry disagree, so a new operation cannot land
 * without someone deciding where it belongs and how a user reaches it.
 */
interface FeatureRow {
  readonly feature: string
  readonly line: number
  readonly definedIn: ReadonlyArray<string>
  readonly operations: ReadonlyArray<string>
  readonly cli: ReadonlyArray<string>
  readonly evidence: ReadonlyArray<string>
}

/** One disagreement, with the edit that resolves it. */
interface MapFinding {
  readonly kind: 'unmapped' | 'by-hand' | 'stale' | 'duplicate' | 'evidence' | 'format' | 'todo'
  readonly message: string
  readonly fix: string
}

/**
 * What `map --fix` writes where a person decides: how the feature is reached (its commands) and its evidence. The
 * registry cannot answer either, so the fix leaves the cell a stub and `--check` fails on it.
 */
const pending = 'TODO'

/** One fixing run: the text to write back, the rows whose operations cell came from the registry, the rows it staged. */
interface MapFix {
  readonly text: string
  readonly rewritten: ReadonlyArray<string>
  readonly appended: ReadonlyArray<string>
}

export class FeatureMapDrift extends Schema.TaggedError<FeatureMapDrift>()('FeatureMapDrift', {
  message: Schema.String,
  hint: Schema.String,
}) {
  override readonly [Runtime.errorReported] = false
}

const ticked = (cell: string) => [...cell.matchAll(/`([^`]+)`/gu)].map(match => match[1] ?? '').filter(value => value !== '')

const cells = (line: string) =>
  line
    .trim()
    .replace(/^\|/u, '')
    .replace(/\|$/u, '')
    .split('|')
    .map(cell => cell.trim())

interface ParsedMap {
  readonly rows: ReadonlyArray<FeatureRow>
  readonly findings: ReadonlyArray<MapFinding>
}

/** Rows of the table under `## Map`; the header and separator rows are skipped. */
const parse = (text: string): ParsedMap => {
  const lines = text.split('\n')
  const start = lines.findIndex(line => line.trim() === '## Map')
  if (start === -1)
    return {
      rows: [],
      findings: [{ kind: 'format', message: 'the feature map has no `## Map` section', fix: 'Restore the `## Map` heading above the table.' }],
    }
  const rows: Array<FeatureRow> = []
  const findings: Array<MapFinding> = []
  for (let index = start + 1; index < lines.length; index++) {
    const line = lines[index] ?? ''
    if (line.startsWith('## ')) break
    if (!line.startsWith('|') || /^\|\s*-/u.test(line) || /^\|\s*Feature\s*\|/u.test(line)) continue
    const columns = cells(line)
    if (columns.length !== 5) {
      findings.push({
        kind: 'format',
        message: `line ${index + 1} has ${columns.length} columns, not 5`,
        fix: 'Feature | Defined in | Operations | CLI | Evidence.',
      })
      continue
    }
    rows.push({
      feature: columns[0] ?? '',
      line: index + 1,
      definedIn: ticked(columns[1] ?? ''),
      operations: ticked(columns[2] ?? ''),
      cli: ticked(columns[3] ?? ''),
      evidence: ticked(columns[4] ?? ''),
    })
  }
  return { rows, findings }
}

/**
 * The map against the registry: every registered operation sits in exactly one row, and no row names a removed one.
 * `written` holds the operations the map lists after a fixing run: one it lacks is `by-hand`, as no landing repairs it.
 */
const compare = (options: {
  readonly rows: ReadonlyArray<FeatureRow>
  readonly operations: ReadonlyArray<string>
  readonly written?: ReadonlySet<string>
}): ReadonlyArray<MapFinding> => {
  const registered = new Set(options.operations)
  const seen = new Map<string, string>()
  const findings: Array<MapFinding> = []
  for (const row of options.rows)
    for (const id of row.operations) {
      const earlier = seen.get(id)
      if (earlier !== undefined) findings.push({ kind: 'duplicate', message: `\`${id}\` is in both ${earlier} and ${row.feature}`, fix: `Keep it in one row.` })
      seen.set(id, row.feature)
      if (!registered.has(id))
        findings.push({
          kind: 'stale',
          message: `\`${id}\` (row ${row.feature}, line ${row.line}) is not in the operation registry`,
          fix: 'Remove it from the row, or rename it to the id `notre ops` lists now.',
        })
    }
  // One finding per namespace: a new plugin adds a dozen operations, and its row is one decision.
  const unmapped = new Map<string, Array<string>>()
  for (const id of [...registered].sort()) {
    if (seen.has(id)) continue
    const namespace = id.split('.')[0] ?? id
    unmapped.set(namespace, [...(unmapped.get(namespace) ?? []), id])
  }
  for (const [namespace, ids] of unmapped) {
    const home = options.rows.find(row => row.feature === namespace)
    const listed = ids.map(id => `\`${id}\``).join(' ')
    if (options.written !== undefined && ids.some(id => !options.written?.has(id))) {
      const rows = options.rows.filter(row => row.operations.some(id => namespaceOf(id) === namespace)).map(row => row.feature)
      findings.push({
        kind: 'by-hand',
        message: `${listed} ${ids.length === 1 ? 'is' : 'are'} registered but in no row, and \`map --fix\` does not write ${ids.length === 1 ? 'it' : 'them'} (rows with \`${namespace}.*\`: ${rows.join(', ') || 'none'})`,
        fix: `Add ${ids.length === 1 ? 'it' : 'them'} to ${home === undefined ? 'the row it belongs to' : `the \`${namespace}\` row (line ${home.line})`} by hand, then run \`node --run map -- --check\`.`,
      })
      continue
    }
    findings.push({
      kind: 'unmapped',
      message: `${listed} ${ids.length === 1 ? 'is' : 'are'} registered but the feature map does not list ${ids.length === 1 ? 'it' : 'them'}`,
      fix:
        home === undefined
          ? `Add a \`${namespace}\` row: its operations, the command that drives them (\`notre ops describe ${ids[0]}\`) and their evidence (or \`none\`).`
          : `Add ${ids.length === 1 ? 'it' : 'them'} to the \`${namespace}\` row (line ${home.line}) and name evidence of ${ids.length === 1 ? 'its' : 'their'} own if any.`,
    })
  }
  return findings
}

/** Evidence and source paths must resolve: a file, a directory (`dir/`), or `dir/prefix*` matching at least one file. */
const evidence = Effect.fn('feature-map evidence')(function* (options: { readonly rows: ReadonlyArray<FeatureRow>; readonly repoRoot: string }) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const findings: Array<MapFinding> = []
  const resolves = (entry: string) =>
    Effect.gen(function* () {
      if (entry === 'none') return true
      const star = entry.indexOf('*')
      if (star === -1) return yield* fs.exists(path.join(options.repoRoot, entry))
      const directory = path.dirname(entry.slice(0, star) + 'x')
      const prefix = path.basename(entry.slice(0, star) + 'x').slice(0, -1)
      const full = path.join(options.repoRoot, directory)
      if (!(yield* fs.exists(full))) return false

      return (yield* fs.readDirectory(full)).some(file => file.startsWith(prefix))
    }).pipe(Effect.orElseSucceed(() => false))
  for (const row of options.rows)
    for (const entry of [...row.definedIn, ...row.evidence])
      if (entry !== pending && !(yield* resolves(entry)))
        findings.push({
          kind: 'evidence',
          message: `\`${entry}\` (row ${row.feature}, line ${row.line}) does not resolve to a file`,
          fix: 'Point it at the artifact or test that exists now, or write `none` when the feature has no recorded evidence.',
        })

  return findings
})

const render = (findings: ReadonlyArray<MapFinding>) => findings.map(finding => `✗ ${finding.kind}: ${finding.message}\n  → ${finding.fix}`).join('\n')

/**
 * The cells the fix stages for a person: `--fix` writes the registry columns, and a row reads `TODO` in the cells only
 * a person can answer (where it is defined, the command that reaches it, its evidence) until someone writes them.
 */
const todo = (text: string): ReadonlyArray<MapFinding> => {
  const lines = text.split('\n')
  const start = lines.findIndex(line => line.trim() === '## Map')
  const findings: Array<MapFinding> = []
  for (let index = start + 1; start !== -1 && index < lines.length; index++) {
    const line = lines[index] ?? ''
    if (line.startsWith('## ')) break
    if (!line.startsWith('|')) continue
    const columns = cells(line)
    if (!columns.includes(pending)) continue
    findings.push({
      kind: 'todo',
      message: `\`${pending}\` in row ${columns[0] ?? '?'} (line ${index + 1}) is still a stub: the fix writes the registry columns, a person writes the rest`,
      fix: `Name where \`${columns[0] ?? '?'}\` is defined and the command that reaches it, and its recorded evidence (or \`none\`).`,
    })
  }
  return findings
}

/**
 * A line that opens, separates or closes a conflict section. jj 0.46 writes `<<<<<<<`, `%%%%%%%`, `+++++++` and
 * `>>>>>>>` in its `diff` style, `<<<<<<<`/`+++++++`/`-------`/`>>>>>>>` in its `snapshot` style, and escapes the
 * rest of a section header with seven backslashes; git writes `<<<<<<<`, `|||||||`, `=======` and `>>>>>>>`.
 */
const markerLine = /^(?:<{7,}|={7,}|\|{7,}|%{7,}|\+{7,}|-{7,}|>{7,}|\\{7,})/u

/**
 * A conflicted file read as its two sides: marker lines go, a `%%%%%%%` section's `+`/`-`/` ` prefixes go, a base
 * section drops its lines, and every other line is kept. The answer is a line union on purpose — both stacks' rows
 * survive, and the cells that are registry data are then written from the registry instead of being merged.
 */
const unwrap = (text: string): ReadonlyArray<string> => {
  const kept: Array<string> = []
  let section: 'none' | 'diff' | 'side' | 'base' = 'none'
  for (const line of text.split('\n')) {
    if (markerLine.test(line)) {
      // jj continues a section header on a line of its own, escaped with seven backslashes: it names a side, so it
      // leaves the section alone.
      if (line.startsWith('\\')) continue
      if (line.startsWith('%%%%%%%')) section = 'diff'
      else if (line.startsWith('|||||||')) section = 'base'
      else if (line.startsWith('>>>>>>>')) section = 'none'
      else section = 'side'
      continue
    }
    if (section === 'base') continue
    kept.push(section === 'diff' ? line.replace(/^[+ -]/u, '') : line)
  }
  return kept
}

const namespaceOf = (id: string) => id.split('.')[0] ?? id

/** Which of the two lines a table opens with: its header row and the separator under it, or neither. */
const headerKind = (line: string): 'header' | 'rule' | 'none' => (/^\|\s*Feature\s*\|/u.test(line) ? 'header' : /^\|\s*-/u.test(line) ? 'rule' : 'none')

/**
 * One header and one separator under `## Map`. A conflict that split the whole table keeps both sides' copy, and the
 * union hands the second copy back where the section ended.
 */
const oneHeader = (lines: ReadonlyArray<string>): ReadonlyArray<string> => {
  const start = lines.findIndex(line => line.trim() === '## Map')
  if (start === -1) return lines
  const end = lines.findIndex((line, index) => index > start && line.startsWith('## '))
  const stop = end === -1 ? lines.length : end
  const kept = new Set<string>()
  return lines.filter((line, index) => {
    if (index <= start || index >= stop) return true
    const kind = headerKind(line)
    if (kind === 'none' || !kept.has(kind)) {
      if (kind !== 'none') kept.add(kind)
      return true
    }
    return false
  })
}

/** One row's operations cell, holding the padding the file already uses so a rewrite is a one-cell diff. */
const withOperations = (line: string, operations: ReadonlyArray<string>) => {
  const parts = line.split('|')
  const cell = parts[3] ?? ''
  const [, leading = ' ', , trailing = ' '] = /^(\s*)(.*?)(\s*)$/u.exec(cell) ?? []
  parts[3] = `${leading}${operations.map(id => `\`${id}\``).join(' ')}${trailing}`
  return parts.join('|')
}

/** A row the fix stages for a namespace nobody mapped: its operations from the registry, the rest a person decides. */
const stagedRow = (namespace: string, operations: ReadonlyArray<string>) =>
  `| ${namespace} | ${pending} | ${operations.map(id => `\`${id}\``).join(' ')} | ${pending} | ${pending} |`

/**
 * Write the derived columns from the registry: a row's operations cell holds exactly the registered operations of the
 * namespaces it claims, sorted, one row per feature even when a conflict left two, and a staged row for every namespace
 * no row claims. A namespace two rows claim stays as it is — a row may list another namespace's operations on purpose
 * (`sideChat` lists `threads.side.*`) and only a person knows how the two split — and so does a cell whose namespaces
 * left the registry; `--check` reports both.
 */
const fix = (options: { readonly text: string; readonly operations: ReadonlyArray<string> }): MapFix => {
  const lines = [...oneHeader(unwrap(options.text))]
  const parsed = parse(lines.join('\n'))
  if (parsed.findings.length > 0) return { text: lines.join('\n'), rewritten: [], appended: [] }
  const claimed = new Map<string, { readonly lines: ReadonlyArray<number>; readonly namespaces: ReadonlySet<string> }>()
  for (const row of parsed.rows) {
    const earlier = claimed.get(row.feature)
    const namespaces = new Set([...(earlier?.namespaces ?? []), ...row.operations.map(namespaceOf)])
    // A row named for its namespace claims that namespace even while its operations cell is still a stub.
    namespaces.add(row.feature)
    claimed.set(row.feature, { lines: [...(earlier?.lines ?? []), row.line], namespaces })
  }
  const owners = new Map<string, number>()
  for (const row of claimed.values()) for (const namespace of row.namespaces) owners.set(namespace, (owners.get(namespace) ?? 0) + 1)
  const rewritten: Array<string> = []
  const dropped = new Set<number>()
  for (const [feature, row] of claimed) {
    for (const duplicate of row.lines.slice(1)) dropped.add(duplicate)
    if ([...row.namespaces].some(namespace => (owners.get(namespace) ?? 0) > 1)) continue
    const operations = options.operations.filter(id => row.namespaces.has(namespaceOf(id))).sort()
    const line = row.lines[0] ?? 0
    const current = parsed.rows.find(candidate => candidate.line === line)?.operations ?? []
    if (operations.length === 0 || operations.join(' ') === current.join(' ')) continue
    lines[line - 1] = withOperations(lines[line - 1] ?? '', operations)
    rewritten.push(feature)
  }
  const kept = lines.filter((_, index) => !dropped.has(index + 1))
  const covered = new Set([...claimed.values()].flatMap(row => [...row.namespaces]))
  const staged = [...new Set(options.operations.map(namespaceOf))].filter(namespace => !covered.has(namespace)).sort()
  for (const namespace of staged) {
    const operations = options.operations.filter(id => namespaceOf(id) === namespace).sort()
    const rows = parse(kept.join('\n')).rows
    const at = rows.findIndex(row => row.feature.localeCompare(namespace) > 0)
    // Before the first row that sorts after it, or after the last row when it sorts last.
    const anchor = at === -1 ? (rows.at(-1)?.line ?? 0) : (rows[at]?.line ?? 1) - 1
    kept.splice(anchor, 0, stagedRow(namespace, operations))
  }
  return { text: kept.join('\n'), rewritten, appended: staged }
}

/** The operations the map lists once `fix` ran: what a landing repairs by itself, asked of the repair and not guessed. */
const written = (options: { readonly text: string; readonly operations: ReadonlyArray<string> }): ReadonlySet<string> =>
  new Set(parse(fix(options).text).rows.flatMap(row => row.operations))

/** Parse, compare with the registry, resolve evidence, render: the whole `map --check`. */
export class FeatureMap {
  static readonly parse = parse
  static readonly compare = compare
  static readonly evidence = evidence
  static readonly todo = todo
  static readonly fix = fix
  static readonly written = written
  static readonly render = render
}
