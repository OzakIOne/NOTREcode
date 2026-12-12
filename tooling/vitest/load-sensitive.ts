import { Option, Schema } from 'effect'
import { TextKit } from '../../packages/runtime-contracts/src/text.ts'
import { EvidenceLine } from './failure-load.ts'

/**
 * Which failing tests depend on machine load (VISION 16.42), read from the lines `load-reporter.ts` writes beside every
 * red case: one sample of the 1 m load divided by the CPUs the run could use. One line proves nothing, so the verdict is
 * per test across every log given:
 *
 * 1. `load-sensitive`: it failed at least twice, and every failure with a known ratio was at or above the threshold.
 * 2. `suspect`: one failure, under load. Run it again before acting.
 * 3. `fails-idle`: it failed at least once below the threshold, so the machine is not the explanation.
 * 4. `unknown`: no failure carried a ratio (macOS and other hosts without `/proc` record `unavailable`).
 *
 * The threshold defaults to 1: more runnable work than CPUs, the point where a wall-clock wait starts to lose.
 */

type Verdict = 'load-sensitive' | 'suspect' | 'fails-idle' | 'unknown'

interface TestRow {
  readonly verdict: Verdict
  readonly project: string
  readonly file: string
  readonly test: string
  readonly failures: number
  readonly timeouts: number
  /** The lowest and highest normalized load among its failures; null when none carried one. */
  readonly minLoad: number | null
  readonly maxLoad: number | null
}

interface Report {
  readonly threshold: number
  /** Decodable evidence lines read, the dropped-count lines included. */
  readonly lines: number
  /** Failures the reporter's cap counted without recording. */
  readonly dropped: number
  readonly tests: ReadonlyArray<TestRow>
}

const decodeLine = Schema.decodeUnknownOption(Schema.fromJsonString(EvidenceLine))

const order = { 'load-sensitive': 0, suspect: 1, 'fails-idle': 2, unknown: 3 } satisfies Record<Verdict, number>

interface Failure {
  readonly project: string
  readonly file: string
  readonly test: string
  readonly timeout: boolean
  readonly load: number | null
}

const verdictOf = (loads: ReadonlyArray<number>, threshold: number): Verdict => {
  if (loads.length === 0) return 'unknown'
  if (loads.some(load => load < threshold)) return 'fails-idle'
  return loads.length >= 2 ? 'load-sensitive' : 'suspect'
}

const rowOf = (failures: ReadonlyArray<Failure>, threshold: number): TestRow | undefined => {
  const first = failures[0]
  if (first === undefined) return undefined
  const loads = failures.flatMap(failure => (failure.load === null ? [] : [failure.load]))
  return {
    verdict: verdictOf(loads, threshold),
    project: first.project,
    file: first.file,
    test: first.test,
    failures: failures.length,
    timeouts: failures.filter(failure => failure.timeout).length,
    minLoad: loads.length === 0 ? null : Math.min(...loads),
    maxLoad: loads.length === 0 ? null : Math.max(...loads),
  }
}

const report = (input: { readonly logs: ReadonlyArray<string>; readonly threshold: number }): Report => {
  const byTest = new Map<string, Array<Failure>>()
  let lines = 0
  let dropped = 0
  for (const log of input.logs)
    for (const text of log.split('\n')) {
      if (!text.startsWith('{"event":')) continue
      const decoded = decodeLine(text)
      if (Option.isNone(decoded)) continue
      lines += 1
      const line = decoded.value
      if (line.event === 'failures-dropped') {
        dropped += line.count
        continue
      }
      // A run that ended on an unhandled error names no test to blame.
      if (line.event === 'failed-run') continue
      const key = `${line.project}\u0000${line.file}\u0000${line.test}`
      const failures = byTest.get(key) ?? []
      failures.push({ project: line.project, file: line.file, test: line.test, timeout: line.kind === 'timeout', load: line.load.normalized })
      byTest.set(key, failures)
    }
  const tests = [...byTest.values()]
    .flatMap(failures => {
      const row = rowOf(failures, input.threshold)
      return row === undefined ? [] : [row]
    })
    .sort((left, right) => order[left.verdict] - order[right.verdict] || right.failures - left.failures || left.test.localeCompare(right.test))
  return { threshold: input.threshold, lines, dropped, tests }
}

const loadText = (row: TestRow): string => (row.minLoad === null || row.maxLoad === null ? 'load unknown' : `load ${row.minLoad}–${row.maxLoad}`)

const describe = (value: Report): string => {
  if (value.lines === 0)
    return 'No failure evidence in these logs: the load reporter writes a line only for a red case (`NOTRECODE_TEST_LOAD_REPORT=0` turns it off).'
  const rows = value.tests.map(
    row =>
      `${row.verdict.padEnd(16)}${row.file} > ${row.test}  ${TextKit.plural({ count: row.failures, one: 'failure' })}${row.timeouts === 0 ? '' : ` (${TextKit.plural({ count: row.timeouts, one: 'timeout' })})`}, ${loadText(row)}`,
  )
  const sensitive = value.tests.some(row => row.verdict === 'load-sensitive')
  return [
    `Threshold: normalized load ${value.threshold} (1 m load ÷ usable CPUs).`,
    ...rows,
    ...(sensitive
      ? [
          'Next: quarantine each load-sensitive case (tooling/quarantine/quarantine.json, with this output as its evidence), then replace its wall-clock wait with a signal or a TestClock; a fails-idle case is a real failure.',
        ]
      : []),
    ...(value.dropped === 0 ? [] : [`${TextKit.plural({ count: value.dropped, one: 'failure' })} past the reporter cap were not recorded.`]),
  ].join('\n')
}

/** Reads failure evidence across Vitest logs and names the tests whose failures follow machine load. */
export class LoadSensitive {
  static readonly report = report
  static readonly describe = describe
}
