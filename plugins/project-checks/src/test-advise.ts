import type { FileTrace } from './test-select.ts'

/**
 * Which input files cost the most when they change: for every path a `unit` test file recorded as read, probed or listed,
 * the tests that would rerun and the recorded seconds they add up to, highest first (`node --run test:select --advise`).
 *
 * The same data `land advise` answers from, and the cheap half of the question the selection's fan-out asks: the kernel
 * entry and a generic `.md` mark each select hundreds of files, and this names them with a number instead of a hunch
 * (2026-12-08, tooling/land-queue/README.md).
 */

/** One input path, the unit files that would rerun if it changed, and their recorded seconds. */
interface Advise {
  readonly path: string
  /** How many unit test files read, probed or listed this path. */
  readonly files: number
  /** Their recorded seconds, the cost of rerunning them (an unrecorded file counts `unknownSeconds`). */
  readonly seconds: number
}

/** What a file no full run recorded counts as, the same default the budget uses (`plugins/project-checks/src/test-budget.ts`). */
const unknownSeconds = 3

/** The durations a full run recorded, keyed by checkout-relative test file: `results.json`'s `projects.unit.files`. */
export const advise = (input: {
  readonly traces: ReadonlyMap<string, FileTrace>
  readonly durations: Readonly<Record<string, number>>
}): ReadonlyArray<Advise> => {
  const readers = new Map<string, Set<string>>()
  const take = (path: string, file: string) => {
    const files = readers.get(path) ?? new Set<string>()
    files.add(file)
    readers.set(path, files)
  }
  for (const [file, trace] of input.traces) {
    for (const path of new Set([...trace.read, ...trace.probed])) take(path, file)
    // A listed folder stands for everything under it: a file added there is a changed input no trace names.
    for (const folder of new Set(trace.listed)) take(folder, file)
  }
  return [...readers]
    .map(([path, files]) => ({
      path,
      files: files.size,
      seconds: [...files].reduce((sum, file) => sum + (input.durations[file] ?? unknownSeconds), 0),
    }))
    .sort((left, right) => right.seconds - left.seconds || right.files - left.files || left.path.localeCompare(right.path))
}

/** The `--advise` table: the 20 costliest inputs, then how many the record holds. */
export const formatAdvise = (rows: ReadonlyArray<Advise>): string => {
  const shown = rows.slice(0, 20)
  const seconds = (value: number) => value.toFixed(1).padStart(7)
  const files = (value: number) => String(value).padStart(5)
  return [
    `${'seconds'.padStart(7)} ${'tests'.padStart(5)}  path`,
    ...shown.map(row => `${seconds(row.seconds)} ${files(row.files)}  ${row.path}`),
    '',
    `${String(rows.length)} inputs read by the unit project; the ${String(shown.length)} costliest are above (a change to one reruns the tests it names).`,
  ].join('\n')
}
