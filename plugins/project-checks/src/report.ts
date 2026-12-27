import { redactText } from '@notrecode/runtime-contracts/redaction'
import type { DiffLine, ExcerptLine, TestFailure, TestFileResult, TestSummary } from './contracts.ts'
import { maxDiffLines, maxExcerptLines, maxFileResults, maxLineChars } from './contracts.ts'

/**
 * Reads the summary, the per-file lines, the failures, their expected/actual diff and their code excerpt out of
 * Vitest's default text reporter, as a check's output carries it. Adapted from `@dshfiles/test-runs` 0.1.0
 * `src/vitest-report.ts` (MIT, astahmer/dshfiles): the same line patterns, kept to what a receipt needs, with every
 * kept text redacted and bounded.
 */

// oxlint-disable-next-line no-control-regex -- terminal colour codes are exactly what this strips
const ansi = /\u001B\[[0-9;]*[A-Za-z]/g
const summaryLine = /^ +(Test Files|Tests) {2}(.+) \((\d+)\)$/
const fileLine = /^ ([✓❯×↓]) (?:\|[^|]+\| )?(\S+) \((\d+) tests?((?: \| \d+ \w+)*)\)(?: (\d+(?:\.\d+)?)(ms|s))?$/
const failHeader = /^ FAIL {2}(?:\|[^|]+\| )?(\S+)(?: > (.+))?$/
const errorLine = /^(\w*(?:Error|Exception)\w*|Error): ?(.*)$/
const locationLine = /^ {0,4}❯ (\S+?):(\d+):(\d+)$/
const frameLine = /^ +(\d+)\| ?(.*)$/
const caretLine = /^ +\| +\^/
const diffHeader = /^- Expected/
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

interface OpenFailure {
  file: string
  name: string
  message: string | null
  location: string | null
  diff: Array<DiffLine>
  diffState: 'none' | 'header' | 'body' | 'done'
  excerpt: Array<ExcerptLine>
  failingLine: number | null
  framesOpen: boolean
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
  const byFile: Array<TestFileResult> = []
  const failures: Array<TestFailure> = []
  let sawFailHeader = false
  let open: OpenFailure | undefined
  const close = () => {
    if (open !== undefined && failures.length < maxFailures)
      failures.push({
        file: open.file,
        name: open.name,
        message: clean(open.message ?? '', maxMessageChars),
        location: open.location,
        diff: open.diff.slice(0, maxDiffLines).map(line => ({ kind: line.kind, text: clean(line.text) })),
        excerpt: open.excerpt.slice(0, maxExcerptLines).map(line => ({ line: line.line, text: clean(line.text), failing: line.failing })),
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
        message: null,
        location: null,
        diff: [],
        diffState: 'none',
        excerpt: [],
        failingLine: null,
        framesOpen: false,
      }
      continue
    }
    // Only the run's own file lines count; a FAIL block's lines come later and are not file tallies.
    const file = sawFailHeader ? null : fileLine.exec(line)
    if (file !== null) {
      if (byFile.length < maxFileResults) {
        const counts = tally(file[4] ?? '', 0)
        const duration = file[5]
        byFile.push({
          file: file[2] ?? '',
          status: counts.failed > 0 ? 'failed' : file[1] === '↓' ? 'skipped' : 'passed',
          tests: Number(file[3]),
          failed: counts.failed,
          skipped: counts.skipped,
          durationMs: duration === undefined ? null : Math.round(Number(duration) * (file[6] === 's' ? 1000 : 1)),
        })
      }
      continue
    }
    if (open === undefined) continue
    const error = errorLine.exec(line.trim())
    if (error !== null && open.message === null) {
      open.message = `${error[1]}: ${error[2]}`
      continue
    }
    const location = locationLine.exec(line)
    if (location !== null) {
      if (open.diffState === 'body') open.diffState = 'done'
      if (open.location === null) {
        open.location = `${location[1]}:${location[2]}:${location[3]}`
        open.failingLine = Number(location[2])
        open.framesOpen = true
      } else open.framesOpen = false
      continue
    }
    if (open.diffState === 'none' && diffHeader.test(line)) {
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
    if (!open.framesOpen || caretLine.test(line)) continue
    const frame = frameLine.exec(line)
    if (frame === null || open.excerpt.length >= maxExcerptLines) continue
    const number = Number(frame[1])
    open.excerpt.push({ line: number, text: frame[2] ?? '', failing: number === open.failingLine })
  }
  close()
  if (files === undefined || tests === undefined) return null
  const report: TestSummary = { reporter: 'vitest', files, tests, failures, byFile }
  return timeoutOnly(lines.join('\n'), tests, failures) ? { ...report, timeoutOnly: true } : report
}

export class TestReport {
  static readonly parse = parse
}
