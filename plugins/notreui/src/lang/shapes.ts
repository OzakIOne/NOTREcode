import type { FileChange } from '@notrecode/web-plugin/file-change-row'
import { fileLocation } from '@notrecode/web-plugin/path-openers'
import type { TestRunData, TestRunFailure, TestRunFile } from '@notrecode/web-plugin/test-run'
import { Coerce } from './coerce.ts'
import type { Value } from './types.ts'

const { formatNumber, isComponent, isOptions, list, number, text, unbind } = Coerce

/**
 * The shapes a model writes a component's data in, read into one: pairs, series, a level, a table. The card's drawings,
 * `notreui.check` and the terminal's text read their arguments here, so a shape one accepts the others do too. Pure: no
 * drawing code, so a terminal loads it without the web's.
 */

type Fields = { readonly [key: string]: Value }

/** A number with its thousands grouped (`12,480`). */
const grouped = (n: number): string => {
  const [whole = '', fraction] = formatNumber(n).split('.')
  const digits = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  return fraction === undefined ? digits : `${digits}.${fraction}`
}

export type Tone = 'accent' | 'success' | 'warning' | 'danger' | 'info' | 'neutral'

const toneWords = {
  success: 'success',
  done: 'success',
  ok: 'success',
  good: 'success',
  positive: 'success',
  green: 'success',
  complete: 'success',
  completed: 'success',
  paid: 'success',
  active: 'success',
  up: 'success',
  warning: 'warning',
  warn: 'warning',
  pending: 'warning',
  waiting: 'warning',
  review: 'warning',
  amber: 'warning',
  yellow: 'warning',
  orange: 'warning',
  medium: 'warning',
  danger: 'danger',
  error: 'danger',
  failed: 'danger',
  fail: 'danger',
  bad: 'danger',
  negative: 'danger',
  red: 'danger',
  critical: 'danger',
  overdue: 'danger',
  blocked: 'danger',
  down: 'danger',
  high: 'danger',
  info: 'info',
  note: 'info',
  blue: 'info',
  new: 'info',
  neutral: 'neutral',
  muted: 'neutral',
  gray: 'neutral',
  grey: 'neutral',
  draft: 'neutral',
  closed: 'neutral',
  low: 'neutral',
  accent: 'accent',
  primary: 'accent',
  brand: 'accent',
  default: 'accent',
  purple: 'accent',
} satisfies { readonly [name: string]: Tone }
const toneAliases: ReadonlyMap<string, Tone> = new Map(Object.entries(toneWords))

/** A tone the program named (`"done"`, `"error"`), or `null` when the value names none. */
const toneNamed = (value: Value | undefined): Tone | null => toneAliases.get(text(unbind(value)).trim().toLowerCase()) ?? null

export interface Pair {
  readonly label: string
  readonly value: number
  /** The value as written: a string value (`"$1.2k"`) is shown as it is. */
  readonly raw: Value
  /** A third field: a colour, tone or note. */
  readonly extra: Value
  /** The entries an "Other" entry stands for. */
  readonly members?: ReadonlyArray<string>
}

const field = (record: Fields, ...names: ReadonlyArray<string>): Value | undefined => {
  for (const name of names) if (record[name] !== undefined) return record[name]
  return undefined
}

/**
 * `[label, value]` rows from the shapes a model writes: a map, pairs, `{label, value}` maps or plain items. Labels with no
 * value among them are no data: a chart leaves them out rather than draw each at 0.
 */
const pairsOf = (data: Value | undefined): ReadonlyArray<Pair> => {
  const pairs = pairRows(data)
  return pairs.some(pair => pair.raw !== null) ? pairs : []
}

const pairRows = (data: Value | undefined): ReadonlyArray<Pair> => {
  const d = unbind(data)
  if (isOptions(d)) return Object.keys(d).map(key => ({ label: key, value: number(d[key]), raw: unbind(d[key]), extra: null }))
  return list(d).flatMap((item): ReadonlyArray<Pair> => {
    const v = unbind(item)
    if (isList(v)) {
      return [{ label: text(unbind(v[0])), value: number(v[1]), raw: unbind(v[1]), extra: unbind(v[2]) }]
    }
    if (isOptions(v)) {
      const value = field(v, 'value', 'y')
      return [
        { label: text(unbind(field(v, 'label', 'name', 'x'))), value: number(value), raw: unbind(value), extra: unbind(field(v, 'color', 'tone', 'note')) },
      ]
    }
    if (v === null || typeof v === 'object') return []
    return [{ label: text(v), value: 0, raw: null, extra: null }]
  })
}

export interface Series {
  readonly name: string
  readonly values: ReadonlyArray<number>
  /** The values as written: `notreui.check` names the ones that read as no number. */
  readonly raw: ReadonlyArray<Value>
  readonly color: Value
}

const seriesFrom = (name: string, raw: ReadonlyArray<Value>, color: Value): Series => ({ name, values: raw.map(number), raw, color })

export interface SeriesData {
  readonly labels: ReadonlyArray<string>
  readonly series: ReadonlyArray<Series>
  readonly opts: Fields
}

const optionsOf = (value: Value | undefined): Fields => {
  const v = unbind(value)
  return isOptions(v) ? v : {}
}

/** A list value: the guard narrows a `Value` to its items. */
const isList = (value: Value | undefined): value is ReadonlyArray<Value> => Array.isArray(value)

const isScalar = (value: Value): boolean => value === null || typeof value !== 'object'

const normSeries = (labels: ReadonlyArray<string>, items: Value | undefined, opts: Value | undefined): SeriesData => ({
  labels,
  series: list(unbind(items)).map((item): Series => {
    const v = unbind(item)
    if (isList(v)) {
      const values = unbind(v[1])
      return typeof v[0] === 'string' && isList(values) ? seriesFrom(v[0], values, null) : seriesFrom('', v, null)
    }
    if (isComponent(v) && v.name === 'Series') return seriesFrom(text(unbind(v.args[0])), list(unbind(v.args[1])), unbind(v.args[2]))
    if (isOptions(v)) return seriesFrom(text(unbind(field(v, 'name', 'label'))), list(unbind(field(v, 'values', 'data'))), unbind(v['color']))
    return seriesFrom('', [], null)
  }),
  opts: optionsOf(opts),
})

/**
 * Labels and series from what a model writes: `{labels, series}`; labels then a list of `Series` (or `[name, values]`,
 * or `{name, values}`); labels then one list of values; rows `[["Mon", 3, 5]]` with a list of names; or pairs. A
 * trailing map is the options.
 */
const seriesOf = (args: ReadonlyArray<Value>): SeriesData => {
  const d0 = unbind(args[0])
  const d1 = unbind(args[1])
  if (isOptions(d0) && isList(d0['series']))
    return normSeries(
      list(unbind(d0['labels'])).map(x => text(unbind(x))),
      d0['series'],
      d0,
    )
  // A map that names `series` or `labels` meant that shape: written wrong, it is no data, never a pair named "series".
  if (isOptions(d0) && ('series' in d0 || 'labels' in d0)) return { labels: [], series: [], opts: {} }
  if (isList(d0) && isList(d1) && d0.every(x => isScalar(unbind(x)))) {
    const labels = d0.map(x => text(unbind(x)))
    const first = unbind(d1[0])
    if (isList(first) || isOptions(first) || isComponent(first)) return normSeries(labels, d1, args[2])
    return normSeries(labels, [{ name: '', values: d1 }], args[2])
  }
  const rows = list(d0).map(unbind)
  const head = rows[0]
  if (isList(head) && head.length > 2) {
    const names = list(d1).map(x => text(unbind(x)))
    const width = head.length - 1
    const series: Array<Series> = []
    for (let j = 0; j < width; j++) {
      series.push(
        seriesFrom(
          names[j] ?? '',
          rows.map(row => (isList(row) ? (row[j + 1] ?? null) : null)),
          null,
        ),
      )
    }
    return { labels: rows.map(row => text(unbind(isList(row) ? row[0] : row))), series, opts: optionsOf(args[2] ?? args[1]) }
  }
  const pairs = pairsOf(d0)
  return {
    labels: pairs.map(p => p.label),
    series: [
      seriesFrom(
        '',
        pairs.map(p => p.raw),
        null,
      ),
    ],
    opts: optionsOf(d1),
  }
}

/** A leading text argument followed by data is the chart's title. */
const titled = (args: ReadonlyArray<Value>): { readonly title: string | null; readonly rest: ReadonlyArray<Value> } => {
  const first = unbind(args[0])
  return typeof first === 'string' && args.length > 1 ? { title: first, rest: args.slice(1) } : { title: null, rest: args }
}

const seriesName = (series: Series, index: number): string => (series.name === '' ? `Series ${index + 1}` : series.name)

/** A percentage from a value written as `72`, `"72%"` or `0.72` with a `%`-less fraction left as it is. */
const percentOf = (value: Value | undefined): number => Math.max(0, Math.min(100, number(value)))

interface Level {
  readonly label: string | null
  readonly pct: number
  readonly valueText: string
  readonly tone: Value
}

/** `(label, pct, valueText?, tone?)` or numeric first `(pct, valueText?, tone?)`, as Progress, Ring and Gauge read. */
const levelOf = (args: ReadonlyArray<Value>): Level | null => {
  const a = args.map(unbind)
  const first = a[0]
  const label = typeof first === 'string' && a.length > 1 && !/^[\s\d.,%+-]+$/.test(first) ? first : null
  const labelled = label !== null
  const rest = labelled ? a.slice(1) : a
  // Words alone (`Progress("Upload")`) name a level without giving it: nothing to draw, not 0 %.
  if (rest.length === 0 || rest[0] === null || typeof rest[0] === 'object' || (typeof rest[0] === 'string' && !/\d/u.test(rest[0]))) return null
  const pct = percentOf(rest[0])
  const valueText =
    rest[1] === undefined || rest[1] === null || (toneNamed(rest[1]) !== null && rest[2] === undefined) ? `${formatNumber(pct)}%` : text(rest[1])
  const tone = rest[2] ?? (rest[1] !== undefined && toneNamed(rest[1]) !== null ? rest[1] : null) ?? null
  return { label, pct, valueText, tone }
}

/** A cell as text: a component cell (`Badge("€9", …)`) reads as its first argument. */
const cellText = (cell: Value | undefined): string => {
  const v = unbind(cell)
  return isComponent(v) ? text(unbind(v.args[0])) : text(v)
}

const rowOf = (head: ReadonlyArray<string> | null, value: Value): ReadonlyArray<Value> => {
  const v = unbind(value)
  if (isList(v)) return v
  if (isOptions(v)) return head === null ? Object.values(v) : head.map(k => v[k] ?? null)
  return [v]
}

/** `(columns, rows)` with rows as lists or maps by column, or `(rows)` whose first row is the header. */
const tableData = (args: ReadonlyArray<Value>): { readonly head: ReadonlyArray<string>; readonly rows: ReadonlyArray<ReadonlyArray<Value>> } | null => {
  const a = args.map(unbind).filter(x => !isOptions(x))
  const a0 = a[0]
  const a1 = a[1]
  if (isList(a0) && isList(a1) && a0.every(x => !isList(unbind(x)))) {
    const head = a0.map(x => text(unbind(x)))
    return { head, rows: a1.map(r => rowOf(head, r)) }
  }
  // Rows-with-header: the first row must be a row (a list or a map); a bare scalar is no table.
  const firstRaw = unbind(list(a0)[0])
  if (!isList(firstRaw) && !isOptions(firstRaw)) return null
  const all = list(a0).map(r => rowOf(null, r))
  const first = all[0]
  if (first === undefined) return null
  return { head: first.map(x => text(unbind(x))), rows: all.slice(1) }
}

/** The series a scatter chart's arguments carry, each point as written (`[x, y]`, `{x, y}` or a bare x). */
const scatterOf = (args: ReadonlyArray<Value>) => {
  const { title, rest } = titled(args)
  const tail = unbind(rest[1])
  const opts = rest.length > 1 && isOptions(tail) ? tail : {}
  const isPoint = (p: Value): boolean => {
    const v = unbind(p)
    return isList(v) && v.length >= 2 && isScalar(unbind(v[0])) && isScalar(unbind(v[1]))
  }
  const raw = list(unbind(rest[0]))
  type Raw = { readonly name: string; readonly points: ReadonlyArray<Value>; readonly color: Value }
  const rawSeries: ReadonlyArray<Raw> =
    raw.length > 0 && raw.every(isPoint)
      ? [{ name: '', points: raw, color: unbind(opts['color']) }]
      : raw.map((item): Raw => {
          const v = unbind(item)
          if (isComponent(v) && v.name === 'Series') return { name: text(unbind(v.args[0])), points: list(unbind(v.args[1])), color: unbind(v.args[2]) }
          if (isList(v)) {
            const points = unbind(v[1])
            return typeof unbind(v[0]) === 'string' && isList(points)
              ? { name: text(unbind(v[0])), points, color: unbind(v[2]) }
              : { name: '', points: [v], color: null }
          }
          if (isOptions(v))
            return { name: text(unbind(field(v, 'name', 'label'))), points: list(unbind(field(v, 'points', 'data', 'values'))), color: unbind(v['color']) }
          return { name: '', points: [], color: null }
        })
  return { title, opts, rawSeries }
}

const isMatrix = (value: Value | undefined): boolean => {
  const v = unbind(value)
  return isList(v) && v.length > 0 && v.every(row => isList(unbind(row)))
}

/** A heatmap's labels, options and matrix as written: `(rows, columns, matrix)`, `(rows, matrix)` or `(matrix)`. */
const heatOf = (args: ReadonlyArray<Value>) => {
  const { title, rest: all } = titled(args)
  const rest = [...all]
  const tail = unbind(rest[rest.length - 1])
  let opts: Fields = {}
  if (rest.length > 1 && isOptions(tail)) {
    opts = tail
    rest.pop()
  }
  let rowLabels: Array<string> | null = null
  let colLabels: Array<string> = []
  let rawMatrix: Value | undefined
  if (rest.length === 1 && isMatrix(rest[0])) rawMatrix = rest[0]
  else if (rest.length === 2 && isMatrix(rest[1]) && !isMatrix(rest[0])) {
    rowLabels = list(unbind(rest[0])).map(x => text(unbind(x)))
    rawMatrix = rest[1]
  } else {
    rowLabels = list(unbind(rest[0])).map(x => text(unbind(x)))
    colLabels = list(unbind(rest[1])).map(x => text(unbind(x)))
    rawMatrix = rest[2]
  }
  return { title, opts, rowLabels, colLabels, rawMatrix }
}

const isCount = (value: Value): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0

const rowsOf = <T>(value: Value | undefined, readRow: (row: Value) => T | null): ReadonlyArray<T> | null => {
  const raw = unbind(value)
  if (!isList(raw)) return null
  const rows: Array<T> = []
  for (const item of raw) {
    const row = readRow(item)
    if (row === null) return null
    rows.push(row)
  }
  return rows
}

const failureRow = (value: Value): TestRunFailure | null => {
  const row = unbind(value)
  if (!isList(row) || row.length < 2 || row.length > 5) return null
  const locationValue = unbind(row[0])
  const nameValue = unbind(row[1])
  const messageValue = unbind(row[2])
  const expectedValue = unbind(row[3])
  const actualValue = unbind(row[4])
  if (typeof locationValue !== 'string' || locationValue.trim() === '') return null
  if (typeof nameValue !== 'string' || nameValue.trim() === '') return null
  if (messageValue !== null && typeof messageValue !== 'string') return null
  if (expectedValue !== null && typeof expectedValue !== 'string') return null
  if (actualValue !== null && typeof actualValue !== 'string') return null
  const located = fileLocation(locationValue)
  const diff: Array<{ readonly kind: 'expected' | 'actual' | 'context'; readonly text: string }> = []
  if (typeof expectedValue === 'string') for (const line of expectedValue.split('\n')) diff.push({ kind: 'expected', text: line })
  if (typeof actualValue === 'string') for (const line of actualValue.split('\n')) diff.push({ kind: 'actual', text: line })
  return {
    file: located === null ? locationValue : located.path,
    name: nameValue,
    message: typeof messageValue === 'string' ? messageValue : '',
    location: located === null ? null : locationValue,
    diff,
    excerpt: [],
  }
}

const testFileRow = (value: Value): TestRunFile | null => {
  const row = unbind(value)
  if (!isList(row) || row.length < 2 || row.length > 4) return null
  const fileValue = unbind(row[0])
  const testsValue = unbind(row[1])
  const durationValue = unbind(row[2])
  const skippedValue = unbind(row[3])
  if (typeof fileValue !== 'string' || fileValue.trim() === '') return null
  if (!isCount(testsValue)) return null
  if (durationValue !== null && !isCount(durationValue)) return null
  if (skippedValue !== null && !isCount(skippedValue)) return null
  return {
    file: fileValue,
    status: 'passed',
    tests: testsValue,
    failed: 0,
    skipped: isCount(skippedValue) ? skippedValue : 0,
    durationMs: isCount(durationValue) ? durationValue : null,
  }
}

const readTestRows = <T>(value: Value | undefined, readRow: (row: Value) => T | null): ReadonlyArray<T> | null =>
  value === undefined || value === null ? [] : rowsOf(value, readRow)

const testRunOf = (args: ReadonlyArray<Value>): TestRunData | null => {
  if (args.length < 1) return null
  const counts = unbind(args[0])
  if (!isList(counts) || counts.length < 2 || counts.length > 3) return null
  const passed = unbind(counts[0])
  const failed = unbind(counts[1])
  const skipped = counts.length === 3 ? unbind(counts[2]) : 0
  if (!isCount(passed) || !isCount(failed) || !isCount(skipped)) return null
  const second = unbind(args[1])
  let duration: string | null = null
  let rest: ReadonlyArray<Value>
  if (isList(second)) {
    rest = args.slice(1)
  } else if (typeof second === 'string' || second === null) {
    duration = typeof second === 'string' ? second : null
    rest = args.slice(2)
  } else return null
  if (rest.length > 2) return null
  const failures = readTestRows(rest[0], failureRow)
  const files = readTestRows(rest[1], testFileRow)
  if (failures === null || files === null) return null
  const failureCounts = new Map<string, number>()
  for (const failure of failures) failureCounts.set(failure.file, (failureCounts.get(failure.file) ?? 0) + 1)
  const byFile = files.map((file): TestRunFile => {
    const count = failureCounts.get(file.file) ?? 0
    return count === 0 ? file : { ...file, status: 'failed', failed: Math.min(file.tests, count) }
  })
  return {
    files: null,
    tests: { passed, failed, skipped, total: passed + failed + skipped },
    duration,
    failures,
    byFile,
  }
}

const changeStatus = (value: Value): FileChange['status'] | null | undefined => {
  if (value === null) return undefined
  if (value === 'added' || value === 'modified' || value === 'deleted' || value === 'renamed') return value
  return null
}

const changeRow = (value: Value): FileChange | null => {
  const row = unbind(value)
  if (!isList(row) || row.length < 1 || row.length > 4) return null
  const pathValue = unbind(row[0])
  const additionsValue = unbind(row[1])
  const deletionsValue = unbind(row[2])
  const statusValue = changeStatus(unbind(row[3]))
  if (typeof pathValue !== 'string' || pathValue.trim() === '') return null
  if (additionsValue !== null && !isCount(additionsValue)) return null
  if (deletionsValue !== null && !isCount(deletionsValue)) return null
  if (statusValue === null) return null
  return {
    path: pathValue,
    ...(isCount(additionsValue) ? { additions: additionsValue } : {}),
    ...(isCount(deletionsValue) ? { deletions: deletionsValue } : {}),
    ...(statusValue === undefined ? {} : { status: statusValue }),
  }
}

const changesOf = (value: Value | undefined): ReadonlyArray<FileChange> | null => rowsOf(value, changeRow)

/** The readers as one namespace: importers destructure what they read (`const { pairsOf } = Shapes`). */
export class Shapes {
  static readonly reference = (row: Value) => {
    if (!Coerce.isList(row) || row.length < 2 || row.length > 3) return null
    const [label, reference, detail = ''] = row
    if (typeof label !== 'string' || typeof reference !== 'string' || typeof detail !== 'string') return null
    return label.trim() && reference.trim() ? { label, reference, detail } : null
  }

  static readonly testRun = testRunOf
  static readonly changes = changesOf
  static readonly grouped = grouped
  static readonly toneNamed = toneNamed
  static readonly field = field
  static readonly pairsOf = pairsOf
  static readonly seriesFrom = seriesFrom
  static readonly isList = isList
  static readonly isScalar = isScalar
  static readonly seriesOf = seriesOf
  static readonly titled = titled
  static readonly seriesName = seriesName
  static readonly percentOf = percentOf
  static readonly levelOf = levelOf
  static readonly cellText = cellText
  static readonly tableData = tableData
  static readonly scatterOf = scatterOf
  static readonly heatOf = heatOf
}
