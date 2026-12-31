import { Schema } from 'effect'
import { RunState } from './run-state.ts'

/**
 * What a host reads of run recovery. The host calls `runs.recover` and `runs.lease` by id and the runs plugin answers
 * them, so both sides take the shape of the answers from here and the host needs no runs plugin to be built.
 */

/** Who drives a run and until when: the answer of `runs.lease`. */
export const RunLease = Schema.Struct({
  runId: Schema.String,
  state: RunState,
  /** Bumped by every claim; a consumer fences its own writes on the epoch its drive read, so a superseded drive writes nothing. */
  epoch: Schema.Int,
  /** The process driving the run and until when; null when no process holds it. */
  owner: Schema.NullOr(Schema.String),
  leaseUntil: Schema.NullOr(Schema.Number),
})
export type RunLease = typeof RunLease.Type

/** One pass of `runs.recover` as a host reads it; the runs plugin answers each resumed run with its whole summary. */
export const RecoveryPass = Schema.Struct({
  resumed: Schema.Array(Schema.Struct({ runId: Schema.String, state: RunState })),
  drifted: Schema.Array(Schema.Struct({ runId: Schema.String, added: Schema.Array(Schema.String), removed: Schema.Array(Schema.String) })),
  failed: Schema.Array(Schema.Struct({ runId: Schema.String, error: Schema.String })),
  /** Runs another process still drives: their lease is live, so recovery left them; it takes them once the lease lapses. */
  leased: Schema.Array(Schema.Struct({ runId: Schema.String, owner: Schema.String, until: Schema.Number })),
  /**
   * Runs this runtime left parked because they belong to another project: a run started before runs recorded their
   * project, whose thread says another project (or says nothing this runtime can read). Only that project's runtime
   * resumes it.
   */
  parked: Schema.Array(
    Schema.Struct({
      runId: Schema.String,
      /** The project the parked run belongs to as far as its thread says; null when that cannot be read. */
      project: Schema.NullOr(Schema.String),
      hint: Schema.String,
    }),
  ),
})
export type RecoveryPass = typeof RecoveryPass.Type
