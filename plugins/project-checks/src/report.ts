import { redactText } from '@notrecode/runtime-contracts/redaction'
import type { DiffLine, ExcerptLine, TestCaseResult, TestFailure, TestFileResult, TestSummary } from './contracts.ts'
import { maxCasesPerFile, maxDiffLines, maxExcerptLines, maxFileResults, maxFrames, maxLineChars } from './contracts.ts'

/**
 * Reads the summary, the per-file lines, the tests, the failures, their expected/actual diff, their code excerpt and
 * their further stack frames out of Vitest's default and verbose text reporters, as a check's output carries them.
 * Adapted from `@dshfiles/test-runs` 0.1.0 `src/vitest-report.ts` (MIT, astahmer/dshfiles): the same line patterns,
 * kept to what a receipt needs, with every kept text redacted and bounded.
 */

// oxlint-disable-next-line no-control-regex -- terminal colour codes are exactly what this strips
const ansi = /\u001B\[[0-9;]*[A-Za-z]/g
const summaryLine = /^ +(Test Files|Tests) {2}(.+) \((\d+)\)$/
const fileLine = /^ ([✓❯×↓]) (?:\|[^|]+\| )?(\S+) \((\d+) tests?((?: \| \d+ \w+)*)\)(?: (\d+(?:\.\d+)?)(ms|s))?$/
/** The verbose reporter's line: `✓ src/x.test.ts > suite > name 12ms`, beside a run that printed no file tally. */
const verboseTestLine = /^ ([✓×↓]) (?:\|[^|]+\| )?(\S+\.\w+) > (.+?)(?: (\d+(?:\.\d+)?)(ms|s))?$/
/** A test the default reporter indented under the file line it belongs to; it names no suite. */
const nestedTestLine = /^ {3,}([✓×↓]) (.+?)(?: (\d+(?:\.\d+)?)(ms|s))?$/
const failHeader = /^ FAIL {2}(?:\|[^|]+\| )?(\S+)(?: > (.+))?$/
const errorLine = /^(\w*(?:Error|Exception)\w*|Error): ?(.*)$/
const locationLine = /^ {0,4}❯ (\S+?):(\d+):(\d+)$/
const frameLine = /^ +(\d+)\| ?(.*)$/
const caretLine = /^ +\| +\^/
const diffHeader = /^- Expected/
/** What a test the runner's own per-test watchdog killed says in its message, as a `FAIL` block keeps it. */
const timeoutMessage = /Test timed out in \d+ms/
const maxFailures = 50
const maxMessageChars = 500
/** A bounded stream's marker: the runner dropped bytes, so no tally in what is left can be trusted. */
const truncatedStream = /… \(\d+ bytes dropped\)/
/** Vitest prints these beside the test tallies when the run had more wrong with it than its failing tests. */
const errorsTally = /^ +Errors {2}\d/m
const failedSuite = / Failed Suites \d/
const unhandledError = /Vitest caught \d+ unhandled error| Uncaught Exception | Unhandled Rejection | Unhandled Error /
/** The first error of a test the runner's own per-test watchdog killed, as Vitest 5.1.1 names it. */
const watchdogError = 'TestTimeoutError'
/** What `TestReport.parse` puts in `name` for a `FAIL` block that named no test. */
const unloadedFile = '(file failed to load)'

type Tally = TestSummary['tests']

const tally = (text: string, total: number): Tally => {
  const count = (word: string) => Number(new RegExp(`(\\d+) ${word}`).exec(text)?.[1] ?? 0)
  return { passed: count('passed'), failed: count('failed'), skipped: count('skipped') + count('todo'), total }
}

/** Redact first, then cut: a credential straddling the cut would otherwise survive as a fragment. */
const clean = (text: string, max = maxLineChars) => redactText(text).text.slice(0, max)

/** The lines with the blank ones the reporter pads a block with taken off both ends. */
const trimBlank = (lines: ReadonlyArray<string>): ReadonlyArray<string> => {
  let start = 0
  let end = lines.length
  while (start < end && (lines[start] ?? '').trim() === '') start += 1
  while (end > start && (lines[end - 1] ?? '').trim() === '') end -= 1
  return lines.slice(start, end)
}

/** A printed duration in whole milliseconds; null when the reporter printed none. */
const milliseconds = (value: string | undefined, unit: string | undefined): number | null =>
  value === undefined ? null : Math.round(Number(value) * (unit === 's' ? 1000 : 1))

/** `✓` passed, `×` failed, `↓` skipped. */
const caseStatus = (mark: string | undefined): TestCaseResult['status'] => (mark === '×' ? 'failed' : mark === '↓' ? 'skipped' : 'passed')

/** A test as the reporter listed it, with the one flag only this parse reads: a `FAIL` block already claimed it. */
interface OpenCase {
  name: string
  suites: Array<string>
  status: TestCaseResult['status']
  durationMs: number | null
  claimed: boolean
}

/**
 * A file being read. Its tallies come from its file line when the reporter printed one, and from the tests it listed
 * otherwise; `caseCount` and the two case tallies count every test line seen, while `cases` keeps `maxCasesPerFile`.
 */
interface OpenFile {
  file: string
  status: TestFileResult['status']
  listed: boolean
  tests: number
  failed: number
  skipped: number
  durationMs: number | null
  cases: Array<OpenCase>
  caseCount: number
  failedCases: number
  skippedCases: number
  timedCases: number
  caseDurationMs: number
}

interface OpenFailure {
  file: string
  name: string
  /** The test this block names (`suite > name`), absent when it names the file alone. */
  test: string | undefined
  message: string | null
  location: string | null
  diff: Array<DiffLine>
  diffState: 'none' | 'header' | 'body' | 'done'
  excerpt: Array<ExcerptLine>
  failingLine: number | null
  framesOpen: boolean
  /** The location lines after the first, which Vitest prints for the frames the failure came through. */
  frames: Array<string>
  /** The message lines after the error's first line, until a diff, a location or the block ends. */
  hintLines: Array<string>
  hintOpen: boolean
}

/**
 * Whether the only thing red about this run was the runner's own per-test watchdog: a complete report (both tallies, no
 * truncated stream), a nonzero failed tally covered exactly by named failure blocks, none of them reported twice, no
 * failed suite/setup/teardown or unhandled error beside them, and every failure led by `TestTimeoutError`. Anything the
 * report cannot prove is negative: this evidence licenses rerunning the file alone (owner fleet `land-git.sh:62–70`),
 * never reading a red gate as green, so a near miss must not look like one.
 */
const timeoutOnly = (text: string, tests: Tally, failures: ReadonlyArray<TestFailure>): boolean => {
  if (truncatedStream.test(text) || errorsTally.test(text) || failedSuite.test(text) || unhandledError.test(text)) return false
  if (tests.failed === 0 || failures.length !== tests.failed) return false
  if (!failures.every(failure => failure.file !== '' && failure.name !== unloadedFile)) return false
  const named = new Set(failures.map(failure => `${failure.file}\u0000${failure.name}`))
  if (named.size !== failures.length) return false
  return failures.every(failure => failure.message === watchdogError || failure.message.startsWith(`${watchdogError}:`))
}

const parse = (output: string): TestSummary | null => {
  const lines = output.replace(ansi, '').split(/\r?\n/)
  let files: Tally | undefined
  let tests: Tally | undefined
  const results = new Map<string, OpenFile>()
  const failures: Array<TestFailure> = []
  let sawFailHeader = false
  let open: OpenFailure | undefined
  /** The file line just printed: the tests the reporter indents under it belong to it. */
  let currentFile: OpenFile | undefined
  const fileFor = (path: string): OpenFile | undefined => {
    const known = results.get(path)
    if (known !== undefined) return known
    if (results.size >= maxFileResults) return undefined
    const created: OpenFile = {
      file: path,
      status: 'passed',
      listed: false,
      tests: 0,
      failed: 0,
      skipped: 0,
      durationMs: null,
      cases: [],
      caseCount: 0,
      failedCases: 0,
      skippedCases: 0,
      timedCases: 0,
      caseDurationMs: 0,
    }
    results.set(path, created)
    return created
  }
  const addCase = (file: OpenFile, name: string, suites: ReadonlyArray<string>, status: TestCaseResult['status'], durationMs: number | null): OpenCase => {
    file.caseCount += 1
    if (status === 'skipped') file.skippedCases += 1
    else if (status !== 'passed') file.failedCases += 1
    if (durationMs !== null) {
      file.timedCases += 1
      file.caseDurationMs += durationMs
    }
    const test: OpenCase = { name: clean(name), suites: suites.map(suite => clean(suite)), status, durationMs, claimed: false }
    if (file.cases.length < maxCasesPerFile) file.cases.push(test)
    return test
  }
  /**
   * Gives a test its suites and its timeout from the `FAIL` block naming it, one test per block: a block answers a test
   * the reporter printed as not passed, whatever its indentation said, and a block no listed test answers to is added.
   */
  const claim = (path: string, title: string, suites: ReadonlyArray<string>, message: string) => {
    const file = results.get(path)
    if (file === undefined) return
    const status: TestCaseResult['status'] = timeoutMessage.test(message) || message.startsWith(watchdogError) ? 'timeout' : 'failed'
    const name = clean(title)
    const namedSuites = suites.map(suite => clean(suite))
    const match = file.cases.find(
      test =>
        !test.claimed && test.name === name && test.status !== 'passed' && (test.suites.length === 0 || test.suites.join(' > ') === namedSuites.join(' > ')),
    )
    if (match !== undefined) {
      match.suites = namedSuites
      match.claimed = true
      if (status === 'timeout') match.status = 'timeout'
      return
    }
    // Only a file whose tests are listed can take one more: a file line alone names none of them.
    if (file.cases.length === 0) return
    addCase(file, title, suites, status, null).claimed = true
  }
  const close = () => {
    if (open === undefined) return
    const hint = trimBlank(open.hintLines).join('\n')
    if (open.test !== undefined) {
      const names = open.test.split(' > ')
      claim(open.file, (names.at(-1) ?? '').trim(), names.slice(0, -1), open.message ?? '')
    }
    if (failures.length < maxFailures)
      failures.push({
        file: open.file,
        name: open.name,
        message: clean(open.message ?? '', maxMessageChars),
        location: open.location,
        diff: open.diff.slice(0, maxDiffLines).map(line => ({ kind: line.kind, text: clean(line.text) })),
        excerpt: open.excerpt.slice(0, maxExcerptLines).map(line => ({ line: line.line, text: clean(line.text), failing: line.failing })),
        ...(hint === '' ? {} : { hint: clean(hint, maxMessageChars) }),
        ...(open.frames.length === 0 ? {} : { frames: open.frames }),
      })
    open = undefined
  }
  for (const line of lines) {
    const summary = summaryLine.exec(line)
    if (summary !== null) {
      close()
      const parsed = tally(summary[2] ?? '', Number(summary[3]))
      if (summary[1] === 'Test Files') files = parsed
      else tests = parsed
      continue
    }
    const header = failHeader.exec(line)
    if (header !== null) {
      close()
      sawFailHeader = true
      open = {
        file: header[1] ?? '',
        name: header[2] ?? '(file failed to load)',
        test: header[2],
        message: null,
        location: null,
        diff: [],
        diffState: 'none',
        excerpt: [],
        failingLine: null,
        framesOpen: false,
        frames: [],
        hintLines: [],
        hintOpen: false,
      }
      continue
    }
    // Only the run's own file and test lines count; a FAIL block's lines come later and are not file tallies.
    if (!sawFailHeader) {
      const file = fileLine.exec(line)
      if (file !== null) {
        const entry = fileFor(file[2] ?? '')
        if (entry !== undefined) {
          const counts = tally(file[4] ?? '', 0)
          entry.listed = true
          entry.status = counts.failed > 0 ? 'failed' : file[1] === '↓' ? 'skipped' : 'passed'
          entry.tests = Number(file[3])
          entry.failed = counts.failed
          entry.skipped = counts.skipped
          entry.durationMs = milliseconds(file[5], file[6])
        }
        currentFile = entry
        continue
      }
      const verbose = verboseTestLine.exec(line)
      if (verbose !== null) {
        currentFile = undefined
        const entry = fileFor(verbose[2] ?? '')
        if (entry !== undefined) {
          const names = (verbose[3] ?? '').split(' > ')
          addCase(entry, (names.at(-1) ?? '').trim(), names.slice(0, -1), caseStatus(verbose[1]), milliseconds(verbose[4], verbose[5]))
        }
        continue
      }
      const nested = currentFile === undefined ? null : nestedTestLine.exec(line)
      if (nested !== null && currentFile !== undefined) {
        addCase(currentFile, (nested[2] ?? '').trim(), [], caseStatus(nested[1]), milliseconds(nested[3], nested[4]))
        continue
      }
    }
    if (open === undefined) continue
    const error = errorLine.exec(line.trim())
    if (error !== null && open.message === null) {
      open.message = `${error[1]}: ${error[2]}`
      open.hintOpen = true
      continue
    }
    const location = locationLine.exec(line)
    if (location !== null) {
      open.hintOpen = false
      if (open.diffState === 'body') open.diffState = 'done'
      if (open.location === null) {
        open.location = `${location[1]}:${location[2]}:${location[3]}`
        open.failingLine = Number(location[2])
        open.framesOpen = true
      } else {
        open.framesOpen = false
        if (open.frames.length < maxFrames) open.frames.push(clean(`${location[1]}:${location[2]}:${location[3]}`))
      }
      continue
    }
    if (open.diffState === 'none' && diffHeader.test(line)) {
      open.hintOpen = false
      open.diffState = 'header'
      continue
    }
    if (open.diffState === 'header') {
      if (line.trim() === '') open.diffState = 'body'
      continue
    }
    if (open.diffState === 'body') {
      if (line.trim() === '') {
        open.diffState = 'done'
        continue
      }
      if (open.diff.length < maxDiffLines)
        open.diff.push(
          line.startsWith('- ')
            ? { kind: 'expected', text: line.slice(2) }
            : line.startsWith('+ ')
              ? { kind: 'actual', text: line.slice(2) }
              : { kind: 'context', text: line.slice(2) },
        )
      continue
    }
    if (open.hintOpen) {
      open.hintLines.push(line)
      continue
    }
    if (!open.framesOpen || caretLine.test(line)) continue
    const frame = frameLine.exec(line)
    if (frame === null || open.excerpt.length >= maxExcerptLines) continue
    const number = Number(frame[1])
    open.excerpt.push({ line: number, text: frame[2] ?? '', failing: number === open.failingLine })
  }
  close()
  if (files === undefined || tests === undefined) return null
  const byFile = [...results.values()].map((file): TestFileResult => {
    const status: TestFileResult['status'] = (() => {
      if (file.listed) return file.status
      if (file.failedCases > 0) return 'failed'
      if (file.caseCount > 0 && file.skippedCases === file.caseCount) return 'skipped'
      return 'passed'
    })()
    return {
      file: file.file,
      status,
      tests: file.listed ? file.tests : file.caseCount,
      failed: file.listed ? file.failed : file.failedCases,
      skipped: file.listed ? file.skipped : file.skippedCases,
      durationMs: file.listed ? file.durationMs : file.timedCases > 0 ? Math.round(file.caseDurationMs) : null,
      ...(file.cases.length === 0
        ? {}
        : { cases: file.cases.map(test => ({ name: test.name, suites: test.suites, status: test.status, durationMs: test.durationMs })) }),
    }
  })
  const report: TestSummary = { reporter: 'vitest', files, tests, failures, byFile }
  return timeoutOnly(lines.join('\n'), tests, failures) ? { ...report, timeoutOnly: true } : report
}

export class TestReport {
  static readonly parse = parse
}
