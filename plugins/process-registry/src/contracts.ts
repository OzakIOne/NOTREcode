import { defineOperation } from '@maocode/kernel'
import { Schema } from 'effect'

/**
 * The host process registry: one JSON file per running maocode process, in one per-user directory outside every
 * installation home, so the live home, every scratch home and every test server are listed together. A record is what
 * the process said about itself; the state a reader reports is what the operating system says now.
 */

/** Who a process works for: the same vocabulary as the ownership ledger. A `test` or `process` owner's id is a pid. */
export const RegistryOwner = Schema.Struct({
  kind: Schema.Literals(['thread', 'run', 'test', 'person', 'process']),
  id: Schema.String,
  label: Schema.NullOr(Schema.String),
})
export type RegistryOwner = typeof RegistryOwner.Type

/** What a process writes about itself at `procs/<pid>-<startTime>.json`, and rewrites on every heartbeat. */
export const ProcessRecord = Schema.Struct({
  schema: Schema.Literal(1),
  /** `<pid>-<startTime>`: the identity a pid alone is not, because pids are reused. */
  id: Schema.String,
  pid: Schema.Int,
  startTime: Schema.String,
  /** `serve`, `daemon`, `keeper`, `fleet-worker`, `supervisor`, `test-server`, or a kind a plugin declares. */
  kind: Schema.String,
  /** The installation home it runs against, when it has one. */
  home: Schema.NullOr(Schema.String),
  scratch: Schema.Boolean,
  owner: Schema.NullOr(RegistryOwner),
  /** The registry id of the maocode process that started it; it exits when that one is gone. */
  parent: Schema.NullOr(Schema.String),
  /** Version or content hash of the build it runs. */
  build: Schema.NullOr(Schema.String),
  /** URL or socket path when it listens. */
  address: Schema.NullOr(Schema.String),
  cwd: Schema.NullOr(Schema.String),
  /** A summary of what it runs (subcommand and flags), never its environment or secret-bearing arguments. */
  command: Schema.String,
  startedAt: Schema.Int,
  heartbeatAt: Schema.Int,
  /** The heartbeat interval it promised, in milliseconds. */
  heartbeatEvery: Schema.Int,
  /** Since when a keeper or daemon has had no client and no work, or null while it has some. */
  idleSince: Schema.NullOr(Schema.Int),
  /** Set by a person: never a leftover by age. */
  keep: Schema.Boolean,
})
export type ProcessRecord = typeof ProcessRecord.Type

/** A record moved aside under `procs/gone/` once a reader found its process gone, or a stop ended it. */
export const GoneRecord = Schema.Struct({
  record: ProcessRecord,
  endedAt: Schema.Int,
  /** The operation that stopped it, or null when a reader found it already gone (crashed, killed). */
  stoppedBy: Schema.NullOr(Schema.String),
})
export type GoneRecord = typeof GoneRecord.Type

const ProcessState = Schema.Literals(['running', 'unresponsive', 'gone', 'unregistered'])

/** One row of `processRegistry.list`: the record, the state the operating system confirms, and why it is a leftover. */
export const RegistryEntry = Schema.Struct({
  id: Schema.String,
  pid: Schema.Int,
  kind: Schema.String,
  state: ProcessState,
  home: Schema.NullOr(Schema.String),
  scratch: Schema.Boolean,
  owner: Schema.NullOr(RegistryOwner),
  parent: Schema.NullOr(Schema.String),
  build: Schema.NullOr(Schema.String),
  address: Schema.NullOr(Schema.String),
  command: Schema.String,
  startedAt: Schema.NullOr(Schema.Int),
  heartbeatAt: Schema.NullOr(Schema.Int),
  endedAt: Schema.NullOr(Schema.Int),
  keep: Schema.Boolean,
  /** Why nobody needs it any more (owner gone, parent gone, no heartbeat, idle), or null. */
  leftover: Schema.NullOr(Schema.String),
})
export type RegistryEntry = typeof RegistryEntry.Type

export class RegistryFailure extends Schema.TaggedError<RegistryFailure>()('RegistryFailure', {
  message: Schema.String,
  hint: Schema.String,
}) {}

export const processRegistryList = defineOperation({
  id: 'processRegistry.list',
  kind: 'query',
  description:
    'Every maocode process on this host, whatever home it runs against: servers, daemons, keepers, fleet workers, test servers, each with its owner, parent, build, last heartbeat and the state the operating system confirms (running, unresponsive, gone, or unregistered: a maocode process that wrote no record). Leftovers name why nobody needs them. `all` adds the processes that ended in the last days. Read-only.',
  input: Schema.Struct({
    all: Schema.optionalKey(Schema.Boolean).annotate({ description: 'Also list processes that ended recently (kept 7 days).' }),
    kind: Schema.optionalKey(Schema.String).annotate({ description: 'Only this kind: serve, daemon, keeper, fleet-worker, test-server…' }),
    leftovers: Schema.optionalKey(Schema.Boolean).annotate({ description: 'Only the leftovers.' }),
  }),
  output: Schema.Struct({ directory: Schema.String, entries: Schema.Array(RegistryEntry) }),
  error: RegistryFailure,
})

const StopOutcome = Schema.Literals(['would-stop', 'stopped', 'already-gone', 'refused', 'not-found'])

export const StopItem = Schema.Struct({
  id: Schema.String,
  pid: Schema.NullOr(Schema.Int),
  kind: Schema.NullOr(Schema.String),
  home: Schema.NullOr(Schema.String),
  owner: Schema.NullOr(RegistryOwner),
  leftover: Schema.NullOr(Schema.String),
  /** The registered children that stop with it. */
  children: Schema.Array(Schema.String),
  outcome: StopOutcome,
  message: Schema.String,
})
export type StopItem = typeof StopItem.Type

export const StopResult = Schema.Struct({
  /** False for a preview: nothing was signalled. */
  applied: Schema.Boolean,
  items: Schema.Array(StopItem),
})
export type StopResult = typeof StopResult.Type

const confirmField = Schema.optionalKey(Schema.Literal(true)).annotate({
  description: 'Must be true to act. Without it the call returns the preview and changes nothing.',
})

const graceField = Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 60_000 }))).annotate({
  description: 'Milliseconds between SIGTERM and SIGKILL. Default 5000.',
})

export const processRegistryStop = defineOperation({
  id: 'processRegistry.stop',
  kind: 'mutation',
  description:
    'Stops maocode processes of this host by registry id, with the children registered under them. Without `confirm: true` it returns the preview (pid, kind, home, owner, why it is a leftover, its children) and signals nothing. With it, each pid is checked again against its start time, so a reused pid is never signalled, then sent SIGTERM and SIGKILL after the grace period. Runs only when the user asked.',
  input: Schema.Struct({
    ids: Schema.NonEmptyArray(Schema.String).annotate({ description: 'Registry ids from processRegistry.list (`<pid>-<startTime>`).' }),
    confirm: confirmField,
    graceMs: graceField,
  }),
  output: StopResult,
  error: RegistryFailure,
})

export const processRegistryReap = defineOperation({
  id: 'processRegistry.reap',
  kind: 'mutation',
  description:
    'Stops every leftover maocode process of this host at once (owner gone, parent gone, no heartbeat, idle keeper). Without `confirm: true` it returns the preview and signals nothing; with it, each one is stopped as processRegistry.stop does. Runs only when the user asked.',
  input: Schema.Struct({ confirm: confirmField, graceMs: graceField }),
  output: StopResult,
  error: RegistryFailure,
})
