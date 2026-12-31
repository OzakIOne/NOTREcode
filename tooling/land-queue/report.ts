import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Console, Effect, FileSystem, Option, Path, Runtime, Schema, Stdio } from 'effect'
import { Gates, type GateRecord } from './gates.ts'

/**
 * `node tooling/land-queue/report.ts --state <dir>`: one honest refusal report over a queue state directory, read-only.
 *
 * The numbers every other refusal slice is judged by used to come from an unversioned `classify.mjs` over the same
 * files, with two holes: a row the queue writes as `refused` may hold no verdict at all (a timeout, a host that answered
 * nothing, a commit the push never received), and a line enqueued again after a refusal writes a second `refused` row for
 * the same original submission. This report reconciles both before counting anything: every gate entry gets one terminal
 * verdict, a requeue is an attempt of one submission, a hold is a hold, and an abandoned line is an abandoned submission
 * counted apart. Nothing can hide a refusal and nothing counts a retry twice.
 *
 * It reads what the queue writes, and a missing input is an error naming it:
 *
 * - `ledger.tsv` (required): `<seq> <time> <branch> <state> <detail>`, one event per line (`state`: `queued`, `running`,
 *   `pushed`, `refused`, `host-failed`, `cancelled`; `held` is read too, for a queue that parks a line).
 * - `gates.jsonl` (required unless `--gates`): one `GateRecord` per gate, through the Schema `gates-main.ts` writes
 *   (`gates.ts`), which names the batch a refusal belonged to.
 * - `queue-ops.log` (required unless `--ops`): `<iso> QUEUED|REPLACED <id12> <branch>`, the commit each enqueue carried,
 *   so a changed-files table (`--files <tsv>`, `<id12>\t<paths>`) can attribute what a line touched.
 * - `known-reds.txt` and its `known-reds*.bak*` snapshots (optional): `main <sha> <time>` then `red <test file> > …`, the
 *   only record of which reds main carried on which sha. `flakes.txt` (optional) names a test that passed on the retry.
 *
 * The four metrics (tooling/land-queue/README.md): refusal rate (refusals / (refusals + pushes)) with the class table;
 * first-attempt pass rate, overall and per cause; refusals per landed line; interventions per landed line (refusals +
 * intake rebases + reverts, each counted once and attributed to the line it landed on, with the median repair time)
 * beside the original submissions that needed one. Every metric this state cannot answer is named in `unverified`.
 *
 * A main red is one incident, never N refusals: a red snapshot opens one per red and the next snapshot closes it, its
 * origin is classified (`selection-miss`, `direct-push`, `flake`, `environment`, `unknown`) from named evidence, and a
 * gate-green line whose changed files touched a red's inputs is a selection miss with the input it would need.
 */

/** The wall clock the queue host writes: ledger, gate and red-snapshot times are local, `queue-ops.log` is UTC. */
const DEFAULT_OFFSET = '+01:00'

const HOUR = 3_600_000

/** `+HH:MM` (or `-HH:MM`) as milliseconds; `null` when it is not an offset. */
const parseOffset = (text: string): number | null => {
  const match = /^([+-])(\d\d):(\d\d)$/u.exec(text.trim())
  if (match === null) return null
  const sign = match[1] === '-' ? -1 : 1
  return sign * (Number(match[2]) * HOUR + Number(match[3]) * 60_000)
}

/** A local wall-clock time as one comparable number: the parts read as UTC, so no timezone is guessed. */
const parseWallClock = (text: string): number | null => {
  const match = /^(\d{4})-(\d\d)-(\d\d)[ T](\d\d):(\d\d):(\d\d)/u.exec(text.trim())
  if (match === null) return null
  const value = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), Number(match[4]), Number(match[5]), Number(match[6]))
  return Number.isNaN(value) ? null : value
}

/** A UTC instant from `queue-ops.log`, moved onto the queue host's wall clock by `offset`. */
const parseUtcInstant = (text: string, offset: number): number | null => {
  const value = Date.parse(text.trim())
  return Number.isNaN(value) ? null : value + offset
}

/** `--since`/`--until`: a date alone means the whole day, a date and time means that second. */
const parseBound = (text: string, edge: 'start' | 'end'): number | null => {
  const trimmed = text.trim()
  const time = /^\d{4}-\d\d-\d\d$/u.test(trimmed) ? `${trimmed} ${edge === 'start' ? '00:00:00' : '23:59:59'}` : trimmed
  return parseWallClock(time)
}

/** A wall-clock millisecond as the ledger prints it (`YYYY-MM-DD HH:MM:SS`). */
const wallClockText = (value: number | null) => {
  if (value === null) return '—'
  const date = new Date(value)
  const two = (part: number) => String(part).padStart(2, '0')
  return `${String(date.getUTCFullYear())}-${two(date.getUTCMonth() + 1)}-${two(date.getUTCDate())} ${two(date.getUTCHours())}:${two(date.getUTCMinutes())}:${two(date.getUTCSeconds())}`
}

const percent = (value: number) => `${(value * 100).toFixed(1)} %`

/** `3m07s`, `2h11m`, `12s`: a duration a person reads, never a raw millisecond count. */
const clock = (milliseconds: number | null) => {
  if (milliseconds === null) return '—'
  const seconds = Math.round(milliseconds / 1000)
  if (seconds < 60) return `${String(seconds)}s`
  if (seconds < 3600) return `${String(Math.floor(seconds / 60))}m${String(seconds % 60).padStart(2, '0')}s`
  return `${String(Math.floor(seconds / 3600))}h${String(Math.floor((seconds % 3600) / 60))}m`
}

const ratio = (part: number, whole: number) => (whole === 0 ? 0 : part / whole)

/** The class table's class: the old classifier's own labels, so both tables and any `--rows` diff read the same. */
const RefusalClass = Schema.Literals([
  'conflict with a line that landed first',
  'red already on main',
  'infra/timeout',
  'static, catchable before qadd',
  "line's own red",
  'caused by a sibling line',
  'flaky',
  'stale generated/captures',
  'other',
])
type RefusalClass = typeof RefusalClass.Type

const AttemptKind = Schema.Literals(['pushed', 'refused', 'no-verdict', 'held', 'cancelled', 'unknown'])
type AttemptKind = typeof AttemptKind.Type

const IncidentOrigin = Schema.Literals(['selection-miss', 'direct-push', 'flake', 'environment', 'unknown'])

const RawClassRow = Schema.Struct({ cls: RefusalClass, count: Schema.Number, share: Schema.Number })
type RawClassRow = typeof RawClassRow.Type

const ClassRow = Schema.Struct({
  cls: RefusalClass,
  /** Refused attempts with this class, and their share of the window's refusals. */
  count: Schema.Number,
  share: Schema.Number,
  /** Of the submissions whose first attempt was refused with this class: how many landed, went green next, or were abandoned. */
  firstAttempts: Schema.Number,
  landed: Schema.Number,
  nextGreen: Schema.Number,
  abandoned: Schema.Number,
})
type ClassRow = typeof ClassRow.Type

const RefusalRowReport = Schema.Struct({
  /** The row's position in the ledger: a refusal's evidence pointer, unique where `seq` names an entry. */
  index: Schema.Number,
  seq: Schema.Number,
  at: Schema.String,
  branch: Schema.String,
  gate: Schema.NullOr(Schema.String),
  cls: RefusalClass,
  why: Schema.String,
  /** The first failing diagnostic, cut to 110 characters as the old classifier printed it. */
  fingerprint: Schema.String,
})
type RefusalRowReport = typeof RefusalRowReport.Type

const IncidentReport = Schema.Struct({
  /** The red's identity: a test file, or `static: <gate> <fingerprint>` when no test file names it. */
  red: Schema.String,
  /** `known-reds` a snapshot carries it; `two-lines` two lines were refused on it and no snapshot covers the time. */
  confirmation: Schema.Literals(['known-reds', 'two-lines']),
  firstRedSha: Schema.NullOr(Schema.String),
  lastRedSha: Schema.NullOr(Schema.String),
  from: Schema.NullOr(Schema.String),
  to: Schema.NullOr(Schema.String),
  origin: IncidentOrigin,
  culprit: Schema.NullOr(Schema.String),
  /** The ledger row (0-based, oldest first) of every refusal this incident caused, inside the window. */
  refusals: Schema.Array(Schema.Number),
  /** This queue's ledger has no `held` state: `null` says nobody recorded a hold rather than that none happened. */
  hold: Schema.NullOr(Schema.String),
  fix: Schema.NullOr(Schema.String),
  evidence: Schema.Array(Schema.String),
})
type IncidentReport = typeof IncidentReport.Type

const RecallReport = Schema.Struct({
  incident: Schema.String,
  branch: Schema.String,
  sha: Schema.String,
  /** The red inputs the gate-green line touched, and the edge or check its selection would need. */
  touched: Schema.Array(Schema.String),
  suggestion: Schema.String,
})
type RecallReport = typeof RecallReport.Type

const QueueReport = Schema.Struct({
  v: Schema.Literal(1),
  state: Schema.String,
  inputs: Schema.Struct({
    ops: Schema.String,
    files: Schema.NullOr(Schema.String),
    /** Where `known-reds*` and `flakes.txt` were read from: the queue mirror keeps them one directory below the ledger. */
    reds: Schema.String,
    ledgerRows: Schema.Number,
    gateRecords: Schema.Number,
    enqueues: Schema.Number,
    filesIds: Schema.Number,
    redSnapshots: Schema.Number,
    malformedRows: Schema.Number,
  }),
  window: Schema.Struct({ since: Schema.NullOr(Schema.String), until: Schema.NullOr(Schema.String), offset: Schema.String }),
  /** The old classifier's denominator: every `refused` ledger row, requalification off, so the golden split reads. */
  raw: Schema.Struct({ refusals: Schema.Number, pushes: Schema.Number, rate: Schema.Number, classes: Schema.Array(RawClassRow) }),
  /** One terminal verdict per attempt. */
  reconciled: Schema.Struct({
    attempts: Schema.Number,
    pushed: Schema.Number,
    refused: Schema.Number,
    noVerdict: Schema.Number,
    held: Schema.Number,
    cancelled: Schema.Number,
    unknown: Schema.Number,
    rate: Schema.Number,
    submissions: Schema.Number,
    firstAttemptPassRate: Schema.Number,
    refusalsPerLandedLine: Schema.Number,
    interventionsPerLandedLine: Schema.Number,
    /** Median of (a landed submission's push − its first refused attempt), over the submissions that were refused once. */
    medianRepairMilliseconds: Schema.NullOr(Schema.Number),
    submissionsNeedingIntervention: Schema.Number,
    classes: Schema.Array(ClassRow),
  }),
  interventions: Schema.Struct({
    /** The refusals of submissions that landed: an abandoned line's refusals are listed apart, not charged here. */
    refusalsOnLandedLines: Schema.Number,
    intakeRebases: Schema.Number,
    reverts: Schema.Number,
    total: Schema.Number,
  }),
  requeues: Schema.Struct({
    total: Schema.Number,
    afterNoVerdict: Schema.Number,
    afterRefusal: Schema.Number,
    branches: Schema.Array(Schema.Struct({ branch: Schema.String, attempts: Schema.Number })),
  }),
  abandoned: Schema.Array(Schema.Struct({ branch: Schema.String, attempts: Schema.Number, last: AttemptKind })),
  incidents: Schema.Array(IncidentReport),
  /** Snapshot reds the window made no line pay for: open on main, but no refusal to attribute. */
  quietIncidents: Schema.Number,
  selectionRecall: Schema.Struct({ misses: Schema.Array(RecallReport), escaped: Schema.Array(Schema.String) }),
  rows: Schema.Array(RefusalRowReport),
  /** Every metric this state cannot answer, named with why. */
  unverified: Schema.Array(Schema.String),
  /** Every way this report and the old classifier disagree, named. */
  discrepancies: Schema.Array(Schema.String),
})
type QueueReport = typeof QueueReport.Type

const LedgerFields = Schema.Struct({
  seq: Schema.String,
  at: Schema.String,
  branch: Schema.String,
  state: Schema.String,
  detail: Schema.String,
})

const decodeLedgerFields = Schema.decodeUnknownOption(LedgerFields)

interface LedgerRow {
  /** The row's own position in the file: `seq` names an entry, and a requeue writes a second row for the same entry. */
  readonly index: number
  readonly seq: number
  readonly at: string
  readonly atMs: number | null
  readonly branch: string
  readonly state: string
  readonly detail: string
}

interface ParsedLedger {
  readonly rows: ReadonlyArray<LedgerRow>
  /** The 1-based line numbers of the rows that do not decode, named in the report rather than dropped silently. */
  readonly malformed: ReadonlyArray<number>
}

const parseLedger = (text: string): ParsedLedger => {
  const rows: Array<LedgerRow> = []
  const malformed: Array<number> = []
  for (const [index, line] of text.split('\n').entries()) {
    if (line.trim() === '') continue
    const [seq = '', at = '', branch = '', state = '', ...detail] = line.split('\t')
    const decoded = decodeLedgerFields({ seq, at, branch, state, detail: detail.join('\t') })
    if (Option.isNone(decoded)) {
      malformed.push(index + 1)
      continue
    }
    const parsed = Number(decoded.value.seq)
    if (!Number.isInteger(parsed)) {
      malformed.push(index + 1)
      continue
    }
    rows.push({
      index: rows.length,
      seq: parsed,
      at: decoded.value.at,
      atMs: parseWallClock(decoded.value.at),
      branch: decoded.value.branch,
      state: decoded.value.state,
      detail: decoded.value.detail,
    })
  }
  return { rows, malformed }
}

const OpsOperation = Schema.Literals(['QUEUED', 'REPLACED', 'REBASED', 'REVERT'])
type OpsOperation = typeof OpsOperation.Type

interface OpsEvent {
  readonly at: string
  readonly atMs: number | null
  readonly operation: OpsOperation
  readonly id: string
  readonly branch: string
}

const OPS_OPERATIONS: ReadonlyArray<OpsOperation> = ['QUEUED', 'REPLACED', 'REBASED', 'REVERT']

/** `queue-ops.log`: the operations it names; its lead notes and reorders carry no commit id and are not read. */
const parseOps = (text: string, offset: number): ReadonlyArray<OpsEvent> => {
  const events: Array<OpsEvent> = []
  for (const line of text.split('\n')) {
    const match = /^(\S+) (\S+) ([0-9a-f]{7,40}) (\S+)(?:\s+.*)?$/u.exec(line.trim())
    if (match === null) continue
    const operation = OPS_OPERATIONS.find(candidate => candidate === match[2])
    if (operation === undefined) continue
    events.push({ at: match[1] ?? '', atMs: parseUtcInstant(match[1] ?? '', offset), operation, id: match[3] ?? '', branch: match[4] ?? '' })
  }
  return events
}

/** `--files`: `<id12>\t<space-separated paths>`, the changed files of one enqueued commit (the hand-built table, exit 1). */
const parseFiles = (text: string) => {
  const byId = new Map<string, ReadonlyArray<string>>()
  for (const line of text.split('\n')) {
    const [id = '', files = ''] = line.split('\t')
    if (id.trim() === '') continue
    byId.set(
      id.trim(),
      files.split(/\s+/u).filter(file => file !== ''),
    )
  }
  return { byId }
}

interface RedSnapshot {
  readonly file: string
  readonly at: string
  readonly atMs: number | null
  readonly sha: string
  readonly reds: ReadonlyArray<string>
}

const parseRedSnapshot = (input: { readonly file: string; readonly text: string }): RedSnapshot | null => {
  const [header = '', ...rest] = input.text.split('\n')
  const match = /^main ([0-9a-f]{7,40}) (\d{4}-\d\d-\d\d \d\d:\d\d:\d\d)/u.exec(header.trim())
  if (match === null) return null
  const reds: Array<string> = []
  for (const line of rest) {
    const red = /^red (.+?)(?: > |$)/u.exec(line.trim())
    if (red === null || red[1] === undefined) continue
    reds.push(red[1])
  }
  return { file: input.file, sha: match[1] ?? '', at: match[2] ?? '', atMs: parseWallClock(match[2] ?? ''), reds: [...new Set(reds)] }
}

/** `flakes.txt`: `2026-12-06 18:26:09 line=l-r42-port <test file> > <case>`; a test that passed on the retry. */
const parseFlakes = (text: string): ReadonlyArray<{ readonly atMs: number | null; readonly file: string }> => {
  const flakes: Array<{ atMs: number | null; file: string }> = []
  for (const line of text.split('\n')) {
    const match = /^(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d) line=\S+ (\S+\.test\.[cm]?[jt]sx?)/u.exec(line.trim())
    if (match === null) continue
    flakes.push({ atMs: parseWallClock(match[1] ?? ''), file: match[2] ?? '' })
  }
  return flakes
}

const GENERATED = /(\.webp|\.png|\.snap|generated|\.gen\.|captures\/|evidence\/|features\.json|index\.json|test-map|cli-output|\.jsonl?$|pnpm-lock)/u
const STATIC_GATES = ['typecheck', 'lint', 'fmt', 'features']
const STALE_GATES = ['regen', 'map']

/** A refusal without the notes the queue writes behind `…; ` (landing-row-notes.ts): they name a commit and a command, not the red. */
const withoutNotes = (detail: string) => detail.split('…; ')[0] ?? ''

const fingerprintOf = (row: string) => {
  const detail = withoutNotes(row)
  const first = /first new: ([^;]{0,160})/u.exec(detail)?.[1] ?? /first=(.{0,200})/u.exec(detail)?.[1] ?? ''
  return first
    .replace(/"key":"[0-9a-f]+",|"millis":\d+,/gu, '')
    .replace(/gate \d+m\d+s.*/u, '')
    .trim()
}

const testFileOf = (detail: string): string | undefined => /first new: ([^ ]+\.test\.tsx?)/u.exec(detail)?.[1]

const namedFiles = (detail: string) => [...new Set(withoutNotes(detail).match(/[\w@./-]+\.(?:tsx?|md|json|mjs)/gu) ?? [])]

/** `near`: the old classifier's proximity window, in hours, over two refusals' wall clock. */
const near = (left: LedgerRow, right: LedgerRow, hours: number) => left.atMs !== null && right.atMs !== null && Math.abs(left.atMs - right.atMs) < hours * HOUR

/** What the old classifier read once and reused for every row: every refusal's fingerprint and test file. */
interface RefusalIndex {
  readonly rows: ReadonlyArray<LedgerRow>
  readonly fingerprint: ReadonlyMap<number, string>
  readonly testFile: ReadonlyMap<number, string | undefined>
}

const indexRefusals = (rows: ReadonlyArray<LedgerRow>): RefusalIndex => ({
  rows,
  fingerprint: new Map(rows.map(row => [row.index, fingerprintOf(row.detail)])),
  testFile: new Map(rows.map(row => [row.index, testFileOf(row.detail)])),
})

interface ClassificationContext {
  readonly index: RefusalIndex
  readonly all: ReadonlyArray<LedgerRow>
  readonly pushes: ReadonlyArray<LedgerRow>
  readonly gates: ReadonlyArray<GateRecord>
  readonly filesOf: (branch: string, atMs: number | null) => ReadonlyArray<string> | null
  readonly enqueueIdOf: (branch: string, atMs: number | null) => string | null
}

const touches = (files: ReadonlyArray<string> | null, file: string | undefined) => files !== null && file !== undefined && files.includes(file)

/**
 * One refused ledger row as one of the old classifier's classes, its rules in the same order and with the same windows
 * (briefs/metrics-reconcile.md: port the classifier in, keep the per-row output). The classes are a heuristic and the
 * report says so: `red already on main` is proximity, never attribution.
 */
const classifyRefusal = (input: { readonly row: LedgerRow; readonly context: ClassificationContext }): RefusalRowReport => {
  const row = input.row
  const detail = row.detail
  const gate = /gate=(\w+)/u.exec(detail)?.[1] ?? null
  const fingerprint = input.context.index.fingerprint.get(row.index) ?? ''
  const tag = (cls: RefusalClass, why: string): RefusalRowReport => ({
    index: row.index,
    seq: row.seq,
    at: row.at,
    branch: row.branch,
    gate: gate ?? detail.split(' ')[0] ?? null,
    cls,
    why,
    fingerprint: fingerprint.slice(0, 110),
  })
  if (/^(no verdict|READY from the lander|host failed|verified commit not pushed)/u.test(detail)) return tag('infra/timeout', detail.slice(0, 60))
  if (detail.startsWith('CONFLICTS')) {
    const files = detail
      .replace(/^CONFLICTS /u, '')
      .split(/\s+/u)
      .filter(file => /[./]/u.test(file) && !/^[0-9a-f]{40}$/u.test(file))
    if (files.length > 0 && files.every(file => GENERATED.test(file)))
      return tag('stale generated/captures', `conflict on generated ${files.slice(0, 2).join(' ')}`)
    return tag('conflict with a line that landed first', files.slice(0, 2).join(' '))
  }
  const files = input.context.filesOf(row.branch, row.atMs)
  const others = input.context.index.rows.filter(
    other =>
      other.index !== row.index &&
      other.branch !== row.branch &&
      near(other, row, 3) &&
      fingerprint !== '' &&
      input.context.index.fingerprint.get(other.index) === fingerprint,
  )
  if (gate !== null && STALE_GATES.includes(gate)) return tag(others.length > 0 ? 'red already on main' : 'stale generated/captures', gate)
  if (gate !== null && STATIC_GATES.includes(gate)) {
    const named = namedFiles(detail).filter(file => !file.includes('_lander') && !file.startsWith('/'))
    if (others.length > 0 && !named.some(file => touches(files, file)))
      return tag('red already on main', `${gate} same red on ${String(others.length)} other line(s)`)
    return tag('static, catchable before qadd', gate)
  }
  if (gate !== 'tests' && gate !== 'system') return tag('other', detail.slice(0, 60))
  const testFile = input.context.index.testFile.get(row.index)
  if (testFile === undefined) return tag('other', 'no test id')
  const sameTest = input.context.index.rows.filter(
    other => other.index !== row.index && other.branch !== row.branch && near(other, row, 4) && input.context.index.testFile.get(other.index) === testFile,
  )
  const ownsTest = touches(files, testFile)
  const directory = testFile.split('/test/')[0] ?? ''
  const ownsPackage = files !== null && files.some(file => file.startsWith(`${directory}/`))
  if (sameTest.length > 0 && !ownsTest) return tag('red already on main', `${testFile} red on ${String(sameTest.length)} other line(s) ±4h`)
  const sibling = input.context.pushes.find(
    push =>
      push.branch !== row.branch &&
      push.atMs !== null &&
      row.atMs !== null &&
      push.atMs <= row.atMs &&
      row.atMs - push.atMs < 90 * 60e3 &&
      touches(input.context.filesOf(push.branch, push.atMs), testFile),
  )
  const batch = input.context.gates.find(
    record =>
      record.lines.includes(row.branch) && record.lines.length > 1 && Math.abs((parseWallClock(record.at) ?? Number.NaN) - (row.atMs ?? Number.NaN)) < 600e3,
  )
  const batchSibling = batch?.lines.find(other => other !== row.branch && touches(input.context.filesOf(other, row.atMs), testFile))
  if (!ownsTest && (sibling !== undefined || batchSibling !== undefined))
    return tag('caused by a sibling line', `${testFile} touched by ${batchSibling ?? sibling?.branch ?? ''}`)
  const next = input.context.all.find(
    other =>
      other.branch === row.branch &&
      other.atMs !== null &&
      row.atMs !== null &&
      other.atMs > row.atMs &&
      (other.state === 'pushed' || other.state === 'refused'),
  )
  if (next?.state === 'pushed' && !ownsTest && input.context.enqueueIdOf(row.branch, row.atMs) === input.context.enqueueIdOf(row.branch, next.atMs))
    return tag('flaky', `${testFile} passed on the same commit next try`)
  if (files === null) return tag(ownsPackage ? "line's own red" : 'other', 'no diff (pre-12-12)')
  if (ownsTest) return tag("line's own red", 'touches the test')
  if (ownsPackage) return tag("line's own red", 'touches the package')
  return tag("line's own red", 'touches neither test nor package (tree guard?)')
}

interface Attempt {
  readonly seq: number
  readonly at: string
  readonly atMs: number | null
  readonly kind: AttemptKind
  readonly cls: RefusalClass | null
  readonly detail: string
  readonly sha: string | null
}

interface Submission {
  readonly branch: string
  readonly attempts: ReadonlyArray<Attempt>
  readonly landed: Attempt | null
}

const TERMINAL_STATES = ['pushed', 'refused', 'host-failed', 'cancelled', 'held']

/** The commit a pushed row names: `(git batch of 1) 1fc0f793b9…`. */
const pushedSha = (detail: string) => /\(git batch of \d+\) ([0-9a-f]{7,40})/u.exec(detail)?.[1] ?? null

const isNoVerdict = (row: LedgerRow) =>
  row.state === 'host-failed' || /^(no verdict|READY from the lander|host failed|verified commit not pushed)/u.test(row.detail)

/** The one terminal verdict of a ledger row: a refusal only when the gate refused the line's own work. */
const attemptOf = (input: { readonly row: LedgerRow; readonly cls: RefusalClass | null }): Attempt => {
  const kind: AttemptKind =
    input.row.state === 'pushed'
      ? 'pushed'
      : input.row.state === 'cancelled'
        ? 'cancelled'
        : input.row.state === 'held'
          ? 'held'
          : input.row.state === 'refused'
            ? isNoVerdict(input.row)
              ? 'no-verdict'
              : 'refused'
            : input.row.state === 'host-failed'
              ? 'no-verdict'
              : 'unknown'
  return {
    seq: input.row.seq,
    at: input.row.at,
    atMs: input.row.atMs,
    kind,
    cls: input.cls,
    detail: input.row.detail,
    sha: input.row.state === 'pushed' ? pushedSha(input.row.detail) : null,
  }
}

const attemptsOf = (rows: ReadonlyArray<LedgerRow>, classes: ReadonlyMap<number, RefusalClass>) =>
  rows.filter(row => TERMINAL_STATES.includes(row.state)).map(row => attemptOf({ row, cls: classes.get(row.index) ?? null }))

/** One submission per run of attempts that ends in a push or a cancel: a requeue adds an attempt, never a submission. */
const submissionsOf = (rows: ReadonlyArray<LedgerRow>, classes: ReadonlyMap<number, RefusalClass>): ReadonlyArray<Submission> => {
  const byBranch = new Map<string, Array<LedgerRow>>()
  for (const row of rows) {
    const list = byBranch.get(row.branch) ?? []
    list.push(row)
    byBranch.set(row.branch, list)
  }
  const submissions: Array<Submission> = []
  for (const [branch, branchRows] of byBranch) {
    let current: Array<Attempt> = []
    for (const attempt of attemptsOf(branchRows, classes)) {
      current.push(attempt)
      if (attempt.kind !== 'pushed' && attempt.kind !== 'cancelled') continue
      submissions.push({ branch, attempts: current, landed: attempt.kind === 'pushed' ? attempt : null })
      current = []
    }
    if (current.length > 0) submissions.push({ branch, attempts: current, landed: null })
  }
  return submissions.sort((left, right) => (left.attempts[0]?.atMs ?? 0) - (right.attempts[0]?.atMs ?? 0))
}

const median = (values: ReadonlyArray<number>): number | null => Gates.percentile(values, 50) ?? null

/** Largest first, ties by label, so two runs of the same state print the same table. */
const sortedClasses = <Row extends { readonly cls: RefusalClass; readonly count: number }>(rows: ReadonlyArray<Row>) =>
  [...rows].sort((left, right) => right.count - left.count || left.cls.localeCompare(right.cls))

/** The class table of the reconciled refusals, with the first-attempt columns a submission can fill. */
const classTable = (input: { readonly attempts: ReadonlyArray<Attempt>; readonly submissions: ReadonlyArray<Submission> }): ReadonlyArray<ClassRow> => {
  const rows = new Map<RefusalClass, ClassRow>()
  const row = (cls: RefusalClass) => rows.get(cls) ?? { cls, count: 0, share: 0, firstAttempts: 0, landed: 0, nextGreen: 0, abandoned: 0 }
  for (const attempt of input.attempts) {
    if (attempt.kind !== 'refused' || attempt.cls === null) continue
    const current = row(attempt.cls)
    rows.set(attempt.cls, { ...current, count: current.count + 1 })
  }
  for (const submission of input.submissions) {
    const first = submission.attempts[0]
    if (first === undefined || first.kind !== 'refused' || first.cls === null) continue
    const current = row(first.cls)
    rows.set(first.cls, {
      ...current,
      firstAttempts: current.firstAttempts + 1,
      landed: current.landed + (submission.landed === null ? 0 : 1),
      nextGreen: current.nextGreen + (submission.attempts[1]?.kind === 'pushed' ? 1 : 0),
      abandoned: current.abandoned + (submission.landed === null ? 1 : 0),
    })
  }
  const refused = input.attempts.filter(attempt => attempt.kind === 'refused').length
  return sortedClasses([...rows.values()].map(entry => ({ ...entry, share: ratio(entry.count, refused) })))
}

/** An incident key: a refusal's test file, or `static: <gate> <fingerprint>` when nothing names a test. */
const incidentKeyOf = (row: RefusalRowReport) => {
  const testFile = testFileOf(`first new: ${row.fingerprint}`)
  if (testFile !== undefined) return testFile
  const diagnostic = /"detail":"([^"\\]{0,90})/u.exec(row.fingerprint)?.[1] ?? row.fingerprint
  const named = diagnostic.split('\\n')[0]?.trim() ?? ''
  if (row.gate !== null && named !== '') return `static: ${row.gate} ${named.slice(0, 60)}`
  return `static: ${row.gate ?? 'unknown'} ${row.cls}`
}

interface IncidentWindow {
  readonly red: string
  readonly confirmation: 'known-reds' | 'two-lines'
  readonly firstRedSha: string | null
  readonly lastRedSha: string | null
  readonly from: string | null
  readonly fromMs: number | null
  readonly to: string | null
  readonly toMs: number | null
  readonly evidence: ReadonlyArray<string>
}

/** Snapshot-confirmed incidents: a red present in a snapshot and absent from the next one is one incident. */
const snapshotIncidents = (snapshots: ReadonlyArray<RedSnapshot>, window: { readonly since: number | null; readonly until: number | null }) => {
  const ordered = [...snapshots].sort((left, right) => (left.atMs ?? 0) - (right.atMs ?? 0))
  const incidents: Array<IncidentWindow> = []
  const keys = [...new Set(ordered.flatMap(snapshot => snapshot.reds))]
  for (const key of keys) {
    const firstIndex = ordered.findIndex(snapshot => snapshot.reds.includes(key))
    const first = ordered[firstIndex]
    if (first === undefined) continue
    const closeIndex = ordered.findIndex((snapshot, index) => index > firstIndex && !snapshot.reds.includes(key))
    const closes = closeIndex === -1 ? undefined : ordered[closeIndex]
    const lastRed = closeIndex === -1 ? ordered.at(-1) : ordered[closeIndex - 1]
    const fromMs = first.atMs
    const toMs = closes?.atMs ?? null
    if (window.since !== null && toMs !== null && toMs < window.since) continue
    if (window.until !== null && fromMs !== null && fromMs > window.until) continue
    incidents.push({
      red: key,
      confirmation: 'known-reds',
      firstRedSha: first.sha,
      lastRedSha: lastRed?.sha ?? first.sha,
      from: first.at,
      fromMs,
      to: closes?.at ?? null,
      toMs,
      evidence: [
        `known-reds snapshot ${first.file} names it on main ${first.sha.slice(0, 12)}`,
        ...(closes === undefined ? ['the newest snapshot still names it: open'] : [`the next snapshot ${closes.file} no longer names it`]),
      ],
    })
  }
  return incidents
}

/** Incidents no snapshot covers: the same red refused on two lines is the old classifier's own confirmation. */
const repeatedIncidents = (input: {
  readonly rows: ReadonlyArray<RefusalRowReport>
  readonly covered: ReadonlyArray<IncidentWindow>
  readonly window: { readonly since: number | null; readonly until: number | null }
}): ReadonlyArray<IncidentWindow> => {
  const groups = new Map<string, Array<RefusalRowReport>>()
  for (const row of input.rows) {
    if (row.cls !== 'red already on main') continue
    const key = incidentKeyOf(row)
    const group = groups.get(key) ?? []
    group.push(row)
    groups.set(key, group)
  }
  const incidents: Array<IncidentWindow> = []
  for (const [red, rows] of groups) {
    if (rows.length < 2 || new Set(rows.map(row => row.branch)).size < 2) continue
    const times = rows.flatMap(row => {
      const at = parseWallClock(row.at)
      return at === null ? [] : [at]
    })
    const fromMs = times.length === 0 ? null : Math.min(...times)
    const toMs = times.length === 0 ? null : Math.max(...times)
    if (input.window.since !== null && toMs !== null && toMs < input.window.since) continue
    if (input.window.until !== null && fromMs !== null && fromMs > input.window.until) continue
    const covered = input.covered.some(
      incident => incident.red === red && (incident.fromMs === null || fromMs === null || Math.abs(incident.fromMs - fromMs) < 12 * HOUR),
    )
    if (covered) continue
    incidents.push({
      red,
      confirmation: 'two-lines',
      firstRedSha: null,
      lastRedSha: null,
      from: fromMs === null ? null : wallClockText(fromMs),
      fromMs,
      to: toMs === null ? null : wallClockText(toMs),
      toMs,
      evidence: [`${String(new Set(rows.map(row => row.branch)).size)} different lines were refused on it and no red snapshot covers the time`],
    })
  }
  return incidents
}

const INTERSECTS_TEST = (files: ReadonlyArray<string>, testFile: string) => {
  const directory = testFile.split('/test/')[0] ?? ''
  return files.filter(file => file === testFile || file.startsWith(`${directory}/`))
}

interface ReportInput {
  readonly state: string
  readonly ops: string
  readonly files: string | null
  readonly reds: string
  readonly since: string | null
  readonly until: string | null
  readonly offset: string
  readonly ledger: string
  readonly gates: string
  readonly opsText: string
  readonly filesText: string
  readonly redTexts: ReadonlyArray<{ readonly file: string; readonly text: string }>
  readonly flakesText: string
  /** The base-status records the hold decision reads: where they are and how many there are. */
  readonly baseStatus: { readonly directory: string; readonly records: number }
}

const buildReport = (input: ReportInput): QueueReport => {
  const offset = parseOffset(input.offset) ?? 0
  const since = input.since === null ? null : parseBound(input.since, 'start')
  const until = input.until === null ? null : parseBound(input.until, 'end')
  const window = { since, until }
  const ledger = parseLedger(input.ledger)
  const gateRecords = Gates.readRecords(input.gates)
  const events = parseOps(input.opsText, offset)
  /** The enqueue a changed-files table answers for: the old classifier read `QUEUED` rows and their commit ids. */
  const enqueues = events.filter(event => event.operation === 'QUEUED')
  const replaced = events.filter(event => event.operation === 'REPLACED').length
  const files = parseFiles(input.filesText)
  const snapshots = input.redTexts.flatMap(text => {
    const snapshot = parseRedSnapshot(text)
    return snapshot === null ? [] : [snapshot]
  })
  const flakes = parseFlakes(input.flakesText)
  const refusedRows = ledger.rows.filter(row => row.state === 'refused')
  const pushes = ledger.rows.filter(row => row.state === 'pushed')
  const inWindow = (atMs: number | null) => atMs !== null && (since === null || atMs >= since) && (until === null || atMs <= until)

  /** The enqueue that carried a push: the last one of that branch at or before it. */
  const enqueueOf = (branch: string, atMs: number | null) => {
    if (atMs === null) return null
    return (
      enqueues
        .filter(candidate => candidate.branch === branch && candidate.atMs !== null && candidate.atMs <= atMs)
        .sort((left, right) => (right.atMs ?? 0) - (left.atMs ?? 0))[0] ?? null
    )
  }
  const filesOf = (branch: string, atMs: number | null) => {
    const enqueue = enqueueOf(branch, atMs)
    return enqueue === null ? null : (files.byId.get(enqueue.id) ?? null)
  }
  const context: ClassificationContext = {
    index: indexRefusals(refusedRows),
    all: ledger.rows,
    pushes,
    gates: gateRecords,
    filesOf,
    enqueueIdOf: (branch, atMs) => enqueueOf(branch, atMs)?.id ?? null,
  }
  const classified = new Map<number, RefusalRowReport>()
  for (const row of refusedRows) classified.set(row.index, classifyRefusal({ row, context }))
  const classes = new Map([...classified].map(([index, row]) => [index, row.cls]))
  const windowRows = ledger.rows.filter(row => inWindow(row.atMs))
  const attempts = windowRows.filter(row => TERMINAL_STATES.includes(row.state)).map(row => attemptOf({ row, cls: classes.get(row.index) ?? null }))
  const submissions = submissionsOf(windowRows, classes)
  const lastStateOf = new Map<string, string>()
  for (const row of ledger.rows) lastStateOf.set(row.branch, row.state)
  /** A queued, running or held line is still waiting: neither landed nor abandoned. */
  const inFlight = new Set([...lastStateOf].filter(([, state]) => state === 'queued' || state === 'running' || state === 'held').map(([branch]) => branch))
  const rows = [...classified.values()].filter(row => inWindow(parseWallClock(row.at)))

  const pushed = attempts.filter(attempt => attempt.kind === 'pushed')
  const refused = attempts.filter(attempt => attempt.kind === 'refused')
  const noVerdict = attempts.filter(attempt => attempt.kind === 'no-verdict')
  const held = attempts.filter(attempt => attempt.kind === 'held')
  const cancelled = attempts.filter(attempt => attempt.kind === 'cancelled')
  const unknown = attempts.filter(attempt => attempt.kind === 'unknown')
  const landed = submissions.filter(submission => submission.landed !== null)
  const needing = submissions.filter(submission => submission.attempts.some(attempt => attempt.kind === 'refused'))
  const refusedOnLanded = needing
    .filter(submission => submission.landed !== null)
    .reduce((sum, submission) => sum + submission.attempts.filter(attempt => attempt.kind === 'refused').length, 0)
  const repairs = landed.flatMap(submission => {
    const firstRefusal = submission.attempts.find(attempt => attempt.kind === 'refused')
    const landing = submission.landed
    if (firstRefusal === undefined || landing === null || firstRefusal.atMs === null || landing.atMs === null) return []
    return [landing.atMs - firstRefusal.atMs]
  })
  const requeues = submissions.flatMap(submission => submission.attempts.slice(1).map((attempt, index) => ({ attempt, previous: submission.attempts[index] })))
  const abandoned = submissions.filter(submission => submission.landed === null && !inFlight.has(submission.branch))
  const intakeRebases = events.filter(event => event.operation === 'REBASED').length
  const reverts = events.filter(event => event.operation === 'REVERT').length + pushes.filter(push => /(?:^|-)revert(?:-|$)/u.test(push.branch)).length
  const interventions = { refusalsOnLandedLines: refusedOnLanded, intakeRebases, reverts, total: refusedOnLanded + intakeRebases + reverts }

  const rawPushes = pushes.filter(row => inWindow(row.atMs)).length
  const rawClasses: ReadonlyArray<RawClassRow> = sortedClasses(
    [...new Set(rows.map(row => row.cls))].map(cls => {
      const count = rows.filter(row => row.cls === cls).length
      return { cls, count, share: ratio(count, rows.length) }
    }),
  )

  const confirmed = snapshotIncidents(snapshots, window)
  const derived = [...confirmed, ...repeatedIncidents({ rows, covered: confirmed, window })]
  const incidents = derived.map(incident => {
    const matching = rows.filter(row => {
      if (incidentKeyOf(row) !== incident.red) return false
      const at = parseWallClock(row.at)
      if (at === null) return false
      if (incident.fromMs !== null && at < incident.fromMs) return false
      if (incident.toMs !== null && at > incident.toMs) return false
      return true
    })
    const refusalTimes = matching.flatMap(row => {
      const at = parseWallClock(row.at)
      return at === null ? [] : [at]
    })
    const firstRefusal = refusalTimes.length === 0 ? null : Math.min(...refusalTimes)
    const lastRefusal = refusalTimes.length === 0 ? null : Math.max(...refusalTimes)
    const before = firstRefusal === null ? [] : pushes.filter(push => push.atMs !== null && push.atMs < firstRefusal && firstRefusal - push.atMs < 6 * HOUR)
    const culprit = [...before].reverse().find(push => INTERSECTS_TEST(filesOf(push.branch, push.atMs) ?? [], incident.red).length > 0)
    const flake = flakes.find(
      entry => entry.file === incident.red && entry.atMs !== null && firstRefusal !== null && Math.abs(entry.atMs - firstRefusal) < 12 * HOUR,
    )
    const direct = incident.firstRedSha !== null && !pushes.some(push => pushedSha(push.detail) === incident.firstRedSha)
    const origin: IncidentReport['origin'] = flake === undefined ? (culprit === undefined ? (direct ? 'direct-push' : 'unknown') : 'selection-miss') : 'flake'
    const after = lastRefusal === null ? pushes : pushes.filter(push => push.atMs !== null && push.atMs > lastRefusal)
    const fixPush = after.find(push => INTERSECTS_TEST(filesOf(push.branch, push.atMs) ?? [], incident.red).length > 0)
    const evidence = [...incident.evidence]
    if (flake !== undefined) evidence.push('flakes.txt names the same test file within 12 h of the first refusal')
    if (culprit !== undefined)
      evidence.push(
        `${culprit.branch} pushed ${pushedSha(culprit.detail)?.slice(0, 12) ?? '?'} with ${String(INTERSECTS_TEST(filesOf(culprit.branch, culprit.atMs) ?? [], incident.red).length)} path(s) the red reads`,
      )
    if (culprit === undefined) evidence.push('no queue push in the 6 h before the first refusal touched the red’s test or package')
    if (direct) evidence.push(`main ${incident.firstRedSha?.slice(0, 12) ?? '?'} is no queue push’s commit: a direct push moved it`)
    return {
      red: incident.red,
      confirmation: incident.confirmation,
      firstRedSha: incident.firstRedSha,
      lastRedSha: incident.lastRedSha,
      from: incident.from,
      to: incident.to,
      origin,
      culprit: culprit?.branch ?? null,
      refusals: matching.map(row => row.index),
      hold: null,
      fix: fixPush === undefined ? null : `${fixPush.branch} ${pushedSha(fixPush.detail)?.slice(0, 12) ?? '?'}`,
      evidence,
    }
  })
  /** A red the window never made a line pay for is not this window's incident; how many snapshot reds that leaves is printed. */
  const costing = incidents.filter(incident => incident.refusals.length > 0)
  const quietIncidents = incidents.length - costing.length

  const misses: Array<RecallReport> = costing.flatMap(incident => {
    if (incident.culprit === null) return []
    const push = pushes.find(candidate => candidate.branch === incident.culprit && candidate.atMs !== null)
    if (push === undefined) return []
    const touched = INTERSECTS_TEST(filesOf(push.branch, push.atMs) ?? [], incident.red)
    const suggestion = touched.includes(incident.red)
      ? `the selection skipped ${incident.red}, a test file the line itself changed: run a changed test file`
      : `input: ${touched[0] ?? '?'} → ${incident.red}, or the ${incident.red.split('/test/')[0] ?? '?'} package fallback`
    return [{ incident: incident.red, branch: incident.culprit, sha: pushedSha(push.detail) ?? '', touched, suggestion }]
  })

  const branchAttempts = new Map<string, number>()
  for (const submission of submissions) branchAttempts.set(submission.branch, (branchAttempts.get(submission.branch) ?? 0) + submission.attempts.length)
  const topRequeues = [...branchAttempts]
    .filter(([, count]) => count > 1)
    .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
    .slice(0, 10)
    .map(([branch, count]) => ({ branch, attempts: count }))

  const noVerdictDetail = new Map<string, number>()
  for (const row of windowRows) {
    if (row.state !== 'refused' || !isNoVerdict(row)) continue
    const key = /^(no verdict|READY from the lander|host failed|verified commit not pushed)/u.exec(row.detail)?.[1] ?? 'other'
    noVerdictDetail.set(key, (noVerdictDetail.get(key) ?? 0) + 1)
  }

  const unverified: Array<string> = []
  if (confirmed.length === 0)
    unverified.push('confirmed incidents: no known-reds snapshot lies inside the window, so every incident reported here is inferred from two refused lines')
  if (snapshots.length > 0)
    unverified.push(
      `red snapshots: ${String(snapshots.length)} file(s), ${wallClockText(Math.min(...snapshots.map(snapshot => snapshot.atMs ?? 0)))} to ${wallClockText(Math.max(...snapshots.map(snapshot => snapshot.atMs ?? 0)))}: a red outside them has no per-sha record of the commit that first carried it`,
    )
  // `hold_on_red` in `shadow` never writes a ledger row: the decision lives in the base-status records and in
  // `land-queue.log`'s `hold (shadow)` lines. Naming the directory the report looked in is what keeps "0 recorded"
  // apart from "0 observed" (2026-12-14: the live state keeps base-status under `<state>/state/base-status`, and the
  // fixed message said only that the directory it tried had none).
  if (held.length === 0)
    unverified.push(
      input.baseStatus.records === 0
        ? `holds: this queue writes no \`held\` state and no base-status record exists under ${input.baseStatus.directory}, so a hold is 0 recorded, not 0 observed`
        : `holds: ${String(input.baseStatus.records)} base-status record(s) under ${input.baseStatus.directory}; this queue writes no \`held\` state (a \`hold_on_red\` queue logs \`hold (shadow)\` to land-queue.log), so a hold is 0 recorded, not 0 observed`,
    )
  if (intakeRebases === 0)
    unverified.push('intake rebases (S4b/D3): `queue-ops.log` carries no `REBASED` operation in this state, so that term of interventions is 0 recorded')
  if (reverts === 0) unverified.push('reverts: no `REVERT` operation and no revert-named branch in this state')

  unverified.push('gate p50/p95 and time-to-land: `landq.sh stats` reads them from `gates.jsonl`; this report does not duplicate that')

  const discrepancies: Array<string> = []
  if (noVerdictDetail.size > 0)
    discrepancies.push(
      `raw counts ${String(noVerdict.length)} no-verdict attempts as refusals (${[...noVerdictDetail].map(([key, count]) => `${key} ${String(count)}`).join(', ')}): this report requalifies them as attempts without a verdict`,
    )
  const retried = submissions.filter(submission => submission.attempts.filter(attempt => attempt.kind === 'refused').length > 1)
  if (retried.length > 0)
    discrepancies.push(
      `${String(retried.length)} submissions were refused twice or more: the raw table counts every refused row, this report charges the refusals once each to the submission that landed`,
    )
  const rawRate = ratio(rows.length, rows.length + rawPushes)
  const reconciledRate = ratio(refused.length, refused.length + pushed.length)
  if (rawRate !== reconciledRate)
    discrepancies.push(
      `rate: raw ${percent(rawRate)} against the reconciled ${percent(reconciledRate)}; the difference is the ${String(noVerdict.length)} no-verdict attempt(s) the raw count keeps as refusals`,
    )
  if (ledger.malformed.length > 0)
    discrepancies.push(`malformed ledger row(s) skipped at line(s) ${ledger.malformed.join(', ')}: each lacks a numeric seq or a field, and none is counted`)
  const noGate = rows.filter(row => row.gate === null).length
  if (noGate > 0) discrepancies.push(`${String(noGate)} refused rows name no gate (a conflict, a dropped line): they count as refusals with no step to blame`)
  if (input.files === null) discrepancies.push('files: no `--files` table, so no culprit, no selection recall, and `red already on main` reads proximity alone')
  else
    discrepancies.push(
      `files: a pushed row’s files come from its last ` +
        '`QUEUED` enqueue, as the old classifier read them, so a rebase that changed the commit is read from the pre-rebase id' +
        (replaced === 0 ? '' : ` and ${String(replaced)} \`REPLACED\` enqueue(s) name a newer commit the table may not carry`),
    )
  const abandonedRefusals = abandoned.reduce((sum, submission) => sum + submission.attempts.filter(attempt => attempt.kind === 'refused').length, 0)
  if (abandoned.length > 0)
    discrepancies.push(
      `${String(abandonedRefusals)} refusal(s) belong to ${String(abandoned.length)} abandoned submission(s): they count in refusals per landed line, never in interventions per landed line, and are listed apart`,
    )
  const gateLines = input.gates.split('\n').filter(line => line.trim() !== '').length
  if (gateRecords.length < gateLines)
    discrepancies.push(
      `gates: ${String(gateLines - gateRecords.length)} of ${String(gateLines)} gate record(s) do not decode (written before \`repro\`/\`tail\` existed) and only feed the batch rule`,
    )
  discrepancies.push(
    'classifier biases inherited from `classify.mjs`: the fingerprint is cut to 160 characters, `red already on main` is a ±3 h (±4 h per test) proximity window, and no dependency data stands behind it',
  )
  discrepancies.push(
    `times: the ledger, gates and red snapshots write the queue host’s wall clock and \`queue-ops.log\` UTC; both are read on the wall clock with offset ${input.offset}`,
  )

  return {
    v: 1,
    state: input.state,
    inputs: {
      ops: input.ops,
      files: input.files,
      reds: input.reds,
      ledgerRows: ledger.rows.length,
      gateRecords: gateRecords.length,
      enqueues: enqueues.length,
      filesIds: files.byId.size,
      redSnapshots: snapshots.length,
      malformedRows: ledger.malformed.length,
    },
    window: { since: input.since, until: input.until, offset: input.offset },
    raw: { refusals: rows.length, pushes: rawPushes, rate: ratio(rows.length, rows.length + rawPushes), classes: rawClasses },
    reconciled: {
      attempts: attempts.length,
      pushed: pushed.length,
      refused: refused.length,
      noVerdict: noVerdict.length,
      held: held.length,
      cancelled: cancelled.length,
      unknown: unknown.length,
      rate: ratio(refused.length, refused.length + pushed.length),
      submissions: submissions.length,
      firstAttemptPassRate: ratio(submissions.filter(submission => submission.attempts[0]?.kind === 'pushed').length, submissions.length),
      refusalsPerLandedLine: ratio(refused.length, pushed.length),
      interventionsPerLandedLine: ratio(interventions.total, pushed.length),
      medianRepairMilliseconds: median(repairs),
      submissionsNeedingIntervention: needing.length,
      classes: classTable({ attempts, submissions }),
    },
    interventions,
    requeues: {
      total: requeues.length,
      afterNoVerdict: requeues.filter(entry => entry.previous?.kind === 'no-verdict' || entry.previous?.kind === 'held' || entry.previous?.kind === 'unknown')
        .length,
      afterRefusal: requeues.filter(entry => entry.previous?.kind === 'refused').length,
      branches: topRequeues,
    },
    abandoned: abandoned.map(submission => ({
      branch: submission.branch,
      attempts: submission.attempts.length,
      last: submission.attempts.at(-1)?.kind ?? 'unknown',
    })),
    incidents: costing,
    quietIncidents,
    selectionRecall: { misses, escaped: costing.filter(incident => incident.culprit === null).map(incident => `${incident.red} (${incident.origin})`) },
    rows,
    unverified,
    discrepancies,
  }
}

const chunk = (text: string, width: number) => (text.length <= width ? text : `${text.slice(0, width - 1)}…`)

/** A table of padded cells: the first `left` columns widen to their content, the rest are numeric and right-aligned. */
const renderTable = (headers: ReadonlyArray<string>, rows: ReadonlyArray<ReadonlyArray<string>>, left = headers.length) => {
  const widths = headers.map((header, index) => (index >= left ? header.length : Math.max(header.length, ...rows.map(row => (row[index] ?? '').length))))
  const line = (cells: ReadonlyArray<string>) =>
    cells
      .map((cell, index) => (index >= left ? cell.padStart(widths[index] ?? 0) : cell.padEnd(widths[index] ?? 0)))
      .join('  ')
      .trimEnd()
  return [line(headers), ...rows.map(row => line(row))]
}

const formatReport = (report: QueueReport) => {
  const lines: Array<string> = []
  const reports = report.reconciled
  lines.push(`queue report — ${report.state}`)
  lines.push(`window      ${report.window.since ?? 'ledger start'} .. ${report.window.until ?? 'ledger end'} (wall clock, offset ${report.window.offset})`)
  lines.push(
    `inputs      ledger ${String(report.inputs.ledgerRows)} rows, gates ${String(report.inputs.gateRecords)}, enqueues ${String(report.inputs.enqueues)}, files ${String(report.inputs.filesIds)} ids, red snapshots ${String(report.inputs.redSnapshots)}`,
  )
  if (report.inputs.malformedRows > 0) lines.push(`            ${String(report.inputs.malformedRows)} malformed ledger row(s) skipped, named below`)
  lines.push('')
  lines.push('raw — the old classifier’s denominator, every `refused` ledger row, requalification off')
  lines.push(`  refusals ${String(report.raw.refusals)}   pushes ${String(report.raw.pushes)}   rate ${percent(report.raw.rate)}`)
  lines.push(
    ...renderTable(
      ['class', 'n', 'share'],
      report.raw.classes.map(row => [chunk(row.cls, 52), String(row.count), percent(row.share)]),
    ),
  )
  lines.push('')
  lines.push('reconciled — one terminal verdict per attempt; a requeue is an attempt, never a submission')
  lines.push(
    `  attempts ${String(reports.attempts)}: pushed ${String(reports.pushed)}, refused ${String(reports.refused)}, no verdict ${String(reports.noVerdict)}, held ${String(reports.held)}, cancelled ${String(reports.cancelled)}, unknown ${String(reports.unknown)}`,
  )
  lines.push(`  refusal rate ${percent(reports.rate)} (refusals / (refusals + pushes))`)
  lines.push(`  first-attempt pass rate ${percent(reports.firstAttemptPassRate)} over ${String(reports.submissions)} original submissions`)
  lines.push(`  refusals per landed line ${reports.refusalsPerLandedLine.toFixed(2)}`)
  lines.push(
    `  interventions per landed line ${reports.interventionsPerLandedLine.toFixed(2)} = (refusals ${String(report.interventions.refusalsOnLandedLines)} + intake rebases ${String(report.interventions.intakeRebases)} + reverts ${String(report.interventions.reverts)}) / ${String(reports.pushed)} landed lines, median repair ${clock(reports.medianRepairMilliseconds)}`,
  )
  lines.push(`  original submissions needing intervention ${String(reports.submissionsNeedingIntervention)} of ${String(reports.submissions)}`)
  lines.push('')
  lines.push(
    ...renderTable(
      ['class', 'n', 'share', 'first', 'landed', 'next green', 'abandoned'],
      reports.classes.map(row => [
        chunk(row.cls, 52),
        String(row.count),
        percent(row.share),
        String(row.firstAttempts),
        String(row.landed),
        String(row.nextGreen),
        String(row.abandoned),
      ]),
      1,
    ),
  )
  lines.push('')
  lines.push('holds, requeues, abandoned')
  lines.push(
    `  holds ${String(reports.held)} recorded · requeues ${String(report.requeues.total)} (after a refusal ${String(report.requeues.afterRefusal)}, after no verdict ${String(report.requeues.afterNoVerdict)}) · abandoned ${String(report.abandoned.length)}`,
  )
  if (report.requeues.branches.length > 0)
    lines.push(`  most attempts: ${report.requeues.branches.map(entry => `${entry.branch} ${String(entry.attempts)}`).join(', ')}`)
  if (report.abandoned.length > 0)
    lines.push(
      `  abandoned: ${report.abandoned
        .slice(0, 12)
        .map(entry => `${entry.branch} ${entry.last}`)
        .join(', ')}${report.abandoned.length > 12 ? `, … ${String(report.abandoned.length - 12)} more in --json` : ''}`,
    )
  lines.push('')
  lines.push('incidents — a main red is one incident, never N refusals')
  const incidents = [...report.incidents].sort((left, right) => right.refusals.length - left.refusals.length)
  const confirmed = incidents.filter(incident => incident.confirmation === 'known-reds')
  const inferred = incidents.filter(incident => incident.confirmation === 'two-lines')
  lines.push(
    `  ${String(confirmed.length)} confirmed by a red snapshot, ${String(inferred.length)} inferred from two refused lines` +
      (report.quietIncidents === 0 ? '' : ` · ${String(report.quietIncidents)} snapshot red(s) cost no line a refusal in this window`) +
      (report.quietIncidents === 0 ? '' : ''),
  )
  if (incidents.length === 0) lines.push('  none: no snapshot and no red refused on two lines')
  for (const incident of incidents.slice(0, 20)) {
    lines.push(
      `  ${chunk(incident.red, 58)} ${incident.origin.padEnd(14)} refusals ${String(incident.refusals.length)}  ${incident.confirmation}  ${incident.fix === null ? 'open' : `fixed by ${incident.fix}`}`,
    )
    if (incident.from !== null)
      lines.push(
        `    ${incident.from} → ${incident.to ?? 'still red'}  first red ${incident.firstRedSha?.slice(0, 12) ?? 'unknown'}  culprit ${incident.culprit ?? 'unknown'}`,
      )
    for (const evidence of incident.evidence) lines.push(`    · ${evidence}`)
  }
  if (incidents.length > 20) lines.push(`  … ${String(incidents.length - 20)} more in --json`)
  const perConfirmed = confirmed.length === 0 ? null : confirmed.reduce((sum, incident) => sum + incident.refusals.length, 0) / confirmed.length
  const perInferred = inferred.length === 0 ? null : inferred.reduce((sum, incident) => sum + incident.refusals.length, 0) / inferred.length
  lines.push(
    `  refusals per confirmed incident ${perConfirmed === null ? '—' : perConfirmed.toFixed(2)} (target ≤ 1) · per inferred incident ${perInferred === null ? '—' : perInferred.toFixed(2)}`,
  )
  lines.push('')
  lines.push('selection recall — a gate-green line that turned main red, and why the selection missed it')
  if (report.selectionRecall.misses.length === 0) lines.push('  no miss: no culprit line touched a red’s inputs')
  for (const miss of report.selectionRecall.misses.slice(0, 20))
    lines.push(`  ${miss.sha.slice(0, 12)} ${miss.branch} → ${chunk(miss.incident, 48)}: ${miss.suggestion}`)
  if (report.selectionRecall.escaped.length > 0)
    lines.push(`  escaped (no queue line touched its inputs): ${report.selectionRecall.escaped.slice(0, 10).join(', ')}`)
  lines.push('')
  lines.push('unverified — what this state cannot answer, named rather than zeroed')
  for (const item of report.unverified) lines.push(`  - ${item}`)
  lines.push('')
  lines.push('discrepancies — every way this report and the old classifier disagree, named')
  for (const item of report.discrepancies) lines.push(`  - ${item}`)
  return lines.join('\n')
}

/** `--rows`: the per-row output the old classifier printed, the same columns, so the two can be diffed. */
const formatRows = (report: QueueReport) =>
  report.rows.map(row => [String(row.seq), row.at, row.branch, row.gate ?? '', row.cls, row.why, row.fingerprint].join('\t')).join('\n')

const flag = (args: ReadonlyArray<string>, name: string) => {
  const index = args.indexOf(`--${name}`)
  return index === -1 ? undefined : args[index + 1]
}

class UsageError extends Schema.TaggedError<UsageError>()('UsageError', { message: Schema.String, hint: Schema.String }) {
  override readonly [Runtime.errorExitCode] = 2
  override readonly [Runtime.errorReported] = false
}

class MissingInput extends Schema.TaggedError<MissingInput>()('MissingInput', { message: Schema.String, hint: Schema.String }) {
  override readonly [Runtime.errorExitCode] = 2
  override readonly [Runtime.errorReported] = false
}

interface StateOptions {
  readonly state: string
  readonly ops: string | undefined
  readonly files: string | undefined
  readonly gates: string | undefined
  /** Where `known-reds*` and `flakes.txt` live when the queue mirrors them beside its ledger. */
  readonly reds: string | undefined
  /** `--base-status <dir>`: where the base-status records live, defaulting to the two layouts below. */
  readonly baseStatus?: string | undefined
}

/** One required file, or an error naming the path and the flag that points elsewhere. */
const requiredFile = Effect.fn('report required file')(function* (input: {
  readonly fs: FileSystem.FileSystem
  readonly file: string
  readonly flag: string | undefined
}) {
  const exists = yield* input.fs.exists(input.file)
  if (exists) return yield* input.fs.readFileString(input.file)

  return yield* new MissingInput({
    message: `report: ${input.file} is missing`,
    hint:
      input.flag === undefined
        ? 'the state directory needs ledger.tsv, gates.jsonl and queue-ops.log (or pass --gates/--ops)'
        : `point ${input.flag} at the file, or restore ${input.file}`,
  })
})

const optionalFile = Effect.fn('report optional file')(function* (input: { readonly fs: FileSystem.FileSystem; readonly file: string }) {
  const exists = yield* input.fs.exists(input.file).pipe(Effect.orElseSucceed(() => false))
  if (!exists) return ''

  return yield* input.fs.readFileString(input.file).pipe(Effect.orElseSucceed(() => ''))
})

/** Every `known-reds*` the state directory holds: a red's history is the set of snapshots. */
const readRedSnapshots = Effect.fn('report red snapshots')(function* (input: { readonly fs: FileSystem.FileSystem; readonly directory: string }) {
  const path = yield* Path.Path
  const names = yield* input.fs.readDirectory(input.directory).pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))
  const wanted = names.filter(name => name === 'known-reds.txt' || name.startsWith('known-reds.txt.bak')).sort()

  return yield* Effect.forEach(wanted, name =>
    optionalFile({ fs: input.fs, file: path.join(input.directory, name) }).pipe(Effect.map(text => ({ file: name, text }))),
  )
})

const readState = Effect.fn('report read state')(function* (options: StateOptions) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const state = path.resolve(options.state)
  const ledger = yield* requiredFile({ fs, file: path.join(state, 'ledger.tsv'), flag: undefined })
  const gatesFile = options.gates ?? path.join(state, 'gates.jsonl')
  const gates = yield* requiredFile({ fs, file: gatesFile, flag: options.gates === undefined ? undefined : '--gates' })
  const opsFile = options.ops ?? path.join(state, 'queue-ops.log')
  const opsText = yield* requiredFile({ fs, file: opsFile, flag: options.ops === undefined ? undefined : '--ops' })
  const filesText = options.files === undefined ? '' : yield* requiredFile({ fs, file: path.resolve(options.files), flag: '--files' })
  const reds = options.reds === undefined ? state : path.resolve(options.reds)
  const snapshots = yield* readRedSnapshots({ fs, directory: reds })
  const flakesText = yield* optionalFile({ fs, file: path.join(reds, 'flakes.txt') })
  // `--state` is the queue directory; its state directory (`state=`) holds base-status. Both layouts are tried, in that
  // order, so `--state <queue>` and `--state <queue>/state` name the same records.
  const candidates =
    options.baseStatus === undefined ? [path.join(state, 'base-status'), path.join(state, 'state', 'base-status')] : [path.resolve(options.baseStatus)]
  const found = yield* Effect.findFirst(candidates, directory => fs.exists(directory).pipe(Effect.orElseSucceed(() => false)))
  const baseStatusDirectory = Option.getOrElse(found, () => candidates[0] ?? path.join(state, 'base-status'))
  const baseStatusRecords = yield* fs.readDirectory(baseStatusDirectory).pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))
  const baseStatus = { directory: baseStatusDirectory, records: baseStatusRecords.filter(name => name.endsWith('.json')).length }

  return { ledger, gates, opsText, filesText, redTexts: snapshots, flakesText, baseStatus }
})

const program = Effect.gen(function* () {
  const path = yield* Path.Path
  const args = yield* (yield* Stdio.Stdio).args
  const state = flag(args, 'state')
  if (state === undefined)
    return yield* new UsageError({
      message: 'report: --state <dir> is required',
      hint: 'node tooling/land-queue/report.ts --state <queue state dir> [--reds <dir>] [--base-status <dir>] [--since <time>] [--until <time>] [--files <tsv>] [--json|--rows]',
    })
  const texts = yield* readState({
    state,
    ops: flag(args, 'ops'),
    files: flag(args, 'files'),
    gates: flag(args, 'gates'),
    reds: flag(args, 'reds'),
    baseStatus: flag(args, 'base-status'),
  })
  const report = buildReport({
    state: path.resolve(state),
    ops: flag(args, 'ops') ?? path.join(path.resolve(state), 'queue-ops.log'),
    files: flag(args, 'files') ?? null,
    reds: flag(args, 'reds') ?? path.resolve(state),
    since: flag(args, 'since') ?? null,
    until: flag(args, 'until') ?? null,
    offset: flag(args, 'offset') ?? DEFAULT_OFFSET,
    ...texts,
  })
  if (args.includes('--json')) return yield* Console.log(JSON.stringify(report))
  if (args.includes('--rows')) return yield* Console.log(formatRows(report))
  return yield* Console.log(formatReport(report))
})

export class Reports {
  static readonly schema = QueueReport
  static readonly build = buildReport
  static readonly format = formatReport
  static readonly rows = formatRows
  static readonly read = readState
}

/** Report a usage or missing-input failure once: its message names the file and the flag, never a bare exit code. */
const reported = (error: UsageError | MissingInput) => Effect.andThen(Console.error(`${error.message}\n${error.hint}`), Effect.fail(error))

if (import.meta.main) {
  NodeRuntime.runMain(program.pipe(Effect.catchTag('UsageError', reported), Effect.catchTag('MissingInput', reported), Effect.provide(NodeServices.layer)))
}
