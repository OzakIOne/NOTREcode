import { Record, Schema } from 'effect'

const FileResult = Schema.Struct({ duration: Schema.Number, failed: Schema.optionalKey(Schema.Boolean) })
/** Vitest's `results.json`: each project's files with how long they took, and whether they failed. */
export const Results = Schema.Struct({
  version: Schema.optionalKey(Schema.Number),
  projects: Schema.Record(Schema.String, Schema.Struct({ files: Schema.Record(Schema.String, FileResult) })),
})
export type Results = typeof Results.Type

/** The most a known file's recorded duration grows in one full run: a file five times slower is priced right after eight. */
const HELD_GROWTH = 1.25
/** A duration up to this many ms is never held back: 1.25 times nothing would stay nothing. */
const HELD_FLOOR = 100

/**
 * One host's fresh results with each duration held to `HELD_GROWTH` times the one in `old`: a run on a busy host measures
 * every file longer (2026-12-23: 34,242 s against 11,014 s for the same files). Both sides are in that host's own ms. A
 * file `old` lacks keeps its fresh time. A failed file never lowers its time: one that dies at import would record
 * nothing and need many runs to climb back. The failed flags are the fresh run's.
 */
export const holdDurations = (input: { readonly fresh: Results; readonly old: Results }): Results => ({
  ...input.fresh,
  projects: Record.map(input.fresh.projects, (project, name) => ({
    files: Record.map(project.files, (row, file) => {
      const known = input.old.projects[name]?.files[file]?.duration
      if (known === undefined) return row
      const most = Math.max(HELD_FLOOR, HELD_GROWTH * known)
      return { ...row, duration: Math.min(row.failed === true ? Math.max(row.duration, known) : row.duration, most) }
    }),
  })),
})
