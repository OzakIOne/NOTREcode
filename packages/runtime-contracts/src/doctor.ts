import { defineOperation } from '@notrecode/kernel'
import { Schema } from 'effect'

/** How one check ended. `skipped` is a check whose plugin is off: it is not a problem, so it never raises `worst`. */
const DoctorStatus = Schema.Literals(['ok', 'warn', 'fail', 'skipped'])

/**
 * One check's answer. `hint` is required (non-null) for `warn` and `fail`: AGENTS.md "Writing plugins" 4, every
 * warning says what to change or do next, so a caller can always print a recovery path.
 */
export const DoctorFinding = Schema.Struct({
  /** `home`, `database`, `config`, `plugins`, `trust`, `lkg`, `accounts`, `health`, `disk`, `tools`, or a plugin's own `<check>`. */
  check: Schema.NonEmptyString,
  status: DoctorStatus,
  summary: Schema.String,
  hint: Schema.NullOr(Schema.String),
})
export type DoctorFinding = typeof DoctorFinding.Type

/**
 * Healthy, or the worst finding in this report. A plugin that words its own findings can append some through a
 * `finalize` contribution (`contribute(installationDoctor).finalize({ map: … })`) and recompute `worst` the same way.
 */
const DoctorWorst = Schema.Literals(['ok', 'warn', 'fail'])

export const DoctorReport = Schema.Struct({
  worst: DoctorWorst,
  findings: Schema.Array(DoctorFinding),
})
export type DoctorReport = typeof DoctorReport.Type

export const installationDoctor = defineOperation({
  id: 'installation.doctor',
  kind: 'query',
  description:
    'Checks the health of this installation and says how to fix each problem: home writable, database, config layers, plugins that failed or were reverted, project trust, the last-known-good build, AI accounts, the agent CLIs against the versions notrecode recorded their output on, background failures, database size, and each developer tool it drives (node, pnpm, git, jj) against the oldest version this build works with. Plugins add their own findings. Reads only.',
  input: Schema.Struct({
    /** Warn when the database file is larger than this many megabytes. Default 1024. */
    diskWarnMegabytes: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))).annotate({
      description: 'Warn when the database file is larger than this many megabytes. Default 1024.',
    }),
  }),
  output: DoctorReport,
})
