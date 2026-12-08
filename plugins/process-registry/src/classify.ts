import type { ProcessEntry } from '@maocode/host'
import { Option } from 'effect'
import type { ProcessRecord, RegistryEntry, RegistryOwner } from './contracts.ts'

/**
 * What a reader makes of the records: each one against the process table of this host, and why a live one is a
 * leftover. Pure: the store reads the files and the table, these rules only judge them.
 */
export interface Thresholds {
  /** A live process with no heartbeat for this long is a leftover. */
  readonly staleAfterMs: number
  /** A keeper or daemon idle for this long is a leftover. */
  readonly idleAfterMs: number
  /** How long a gone record stays listable before the next reader prunes it. */
  readonly goneRetentionMs: number
}

export const defaultThresholds: Thresholds = {
  staleAfterMs: 10 * 60_000,
  idleAfterMs: 30 * 60_000,
  goneRetentionMs: 7 * 24 * 60 * 60_000,
}

/** The titles `titleProcess` gives the long-running maocode processes: one with no record is `unregistered`. */
const longRunningTitle = /^mao (serve|daemon|keeper|worker|supervisor|mcp serve|plugin)\b/u

const idleKinds: ReadonlySet<string> = new Set(['keeper', 'daemon'])

const registryId = (entry: { readonly pid: number; readonly startTime: string }): string => `${entry.pid}-${entry.startTime}`

const parseId = (id: string): Option.Option<{ readonly pid: number; readonly startTime: string }> => {
  const match = /^(\d+)-(\d+(?:\.\d+)?)$/u.exec(id)
  return match?.[1] === undefined || match[2] === undefined ? Option.none() : Option.some({ pid: Number(match[1]), startTime: match[2] })
}

const minutes = (ms: number) => `${Math.max(1, Math.round(ms / 60_000))} min`

const ownerKey = (owner: RegistryOwner) => `${owner.kind}:${owner.id}`

/** Thread and run owners need the plugins that own them; pid owners are judged here from the table. */
const judgedOwners = (records: ReadonlyArray<ProcessRecord>): ReadonlyArray<RegistryOwner> =>
  records.flatMap(record => (record.owner !== null && (record.owner.kind === 'thread' || record.owner.kind === 'run') ? [record.owner] : []))

const entryOf = (record: ProcessRecord, extra: Pick<RegistryEntry, 'state' | 'leftover' | 'endedAt'>): RegistryEntry => ({
  id: record.id,
  pid: record.pid,
  kind: record.kind,
  state: extra.state,
  home: record.home,
  scratch: record.scratch,
  owner: record.owner,
  parent: record.parent,
  build: record.build,
  address: record.address,
  command: record.command,
  startedAt: record.startedAt,
  heartbeatAt: record.heartbeatAt,
  endedAt: extra.endedAt,
  keep: record.keep,
  leftover: extra.leftover,
})

interface Classified {
  readonly live: ReadonlyArray<RegistryEntry>
  readonly gone: ReadonlyArray<ProcessRecord>
}

/**
 * Each record against the process table: alive with the same start time is `running` (or `unresponsive` past two
 * missed beats), anything else is `gone`. A live process is a leftover when its owner or parent is gone, when it stopped
 * beating for `staleAfterMs`, or when a keeper or daemon stayed idle for `idleAfterMs`; a kept process or a person's
 * is a leftover only when its owner is gone.
 */
const classify = (input: {
  readonly records: ReadonlyArray<ProcessRecord>
  readonly table: ReadonlyArray<ProcessEntry>
  /** `<kind>:<id>` of the thread and run owners the plugins that own them called gone. */
  readonly ownersGone: ReadonlySet<string>
  readonly now: number
  readonly thresholds: Thresholds
  /** The reader itself, which is never unregistered. */
  readonly self: number
}): Classified => {
  const byPid = new Map(input.table.map(entry => [entry.pid, entry]))
  const alive = (id: string) =>
    Option.match(parseId(id), {
      onNone: () => /^\d+$/u.test(id) && byPid.has(Number(id)),
      onSome: identity => byPid.get(identity.pid)?.startTime === identity.startTime,
    })
  const ownerGone = (owner: RegistryOwner | null) => {
    if (owner === null) return false
    if (owner.kind === 'test' || owner.kind === 'process') return !alive(owner.id)
    return input.ownersGone.has(ownerKey(owner))
  }
  const leftoverOf = (record: ProcessRecord): string | null => {
    if (ownerGone(record.owner)) return `owner ${record.owner?.kind} ${record.owner?.label ?? record.owner?.id} is gone`
    if (record.parent !== null && !alive(record.parent)) return `parent ${record.parent} is gone`
    if (record.keep || record.owner?.kind === 'person') return null
    const silent = input.now - record.heartbeatAt
    if (silent > input.thresholds.staleAfterMs) return `no heartbeat for ${minutes(silent)}`
    if (idleKinds.has(record.kind) && record.idleSince !== null && input.now - record.idleSince > input.thresholds.idleAfterMs)
      return `idle for ${minutes(input.now - record.idleSince)}`
    return null
  }
  const live: Array<RegistryEntry> = []
  const gone: Array<ProcessRecord> = []
  for (const record of input.records) {
    if (!alive(record.id)) {
      gone.push(record)
      continue
    }
    const state = input.now - record.heartbeatAt > 2 * record.heartbeatEvery ? 'unresponsive' : 'running'
    live.push(entryOf(record, { state, leftover: leftoverOf(record), endedAt: null }))
  }
  const registered = new Set(input.records.map(record => record.pid))
  for (const entry of input.table) {
    if (entry.pid === input.self || registered.has(entry.pid) || !longRunningTitle.test(entry.command)) continue
    live.push({
      id: registryId(entry),
      pid: entry.pid,
      kind: entry.command.split(' ')[1] ?? 'unknown',
      state: 'unregistered',
      home: null,
      scratch: false,
      owner: null,
      parent: null,
      build: null,
      address: null,
      command: entry.command,
      startedAt: null,
      heartbeatAt: null,
      endedAt: null,
      keep: false,
      leftover: null,
    })
  }
  return { live, gone }
}

export class RegistryRules {
  static readonly idOf = registryId
  static readonly parseId = parseId
  static readonly judgedOwners = judgedOwners
  static readonly entryOf = entryOf
  static readonly classify = classify
}
