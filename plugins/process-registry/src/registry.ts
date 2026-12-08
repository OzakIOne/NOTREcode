import { Home, Host, type HostShape, makeProcessTable, type ProcessEntry, type ProcessTableShape } from '@maocode/host'
import { SecureRandom } from 'effect/crypto'
import { ChildProcessSpawner } from 'effect/process'
import { Clock, Config, Effect, FileSystem, Option, Path, Ref, Schedule, Schema, type Scope, Semaphore } from 'effect'
import { RegistryRules, type Thresholds } from './classify.ts'
import { GoneRecord, ProcessRecord, RegistryFailure, type RegistryEntry, type RegistryOwner } from './contracts.ts'

/**
 * The registry on disk and the rules a reader applies to it. Writers (`register`) need no kernel: a keeper and a fleet
 * worker run without one. Readers never trust a file alone: every state comes from the process table of this host.
 */

const failure = (what: string, hint: string) => (error: { readonly message: string }) => new RegistryFailure({ message: `${what}: ${error.message}`, hint })

const unwritable = (directory: string) => `Check that ${directory} is writable, or point MAOCODE_REGISTRY_DIR at a directory this user owns.`

/**
 * `MAOCODE_REGISTRY_DIR` when set, else `<state>/maocode/registry` under the per-user state directory (`XDG_STATE_HOME`,
 * `~/.local/state`, `~/Library/Application Support`): outside every installation home, so all of them meet here.
 */
export const registryDirectory = Effect.gen(function* () {
  const configured = yield* Config.option(Config.String('MAOCODE_REGISTRY_DIR')).pipe(Effect.orElseSucceed(() => Option.none<string>()))
  if (Option.isSome(configured) && configured.value.trim() !== '') return configured.value.trim()
  const path = yield* Path.Path
  const state = yield* Effect.flatMap(Effect.service(Home), home => home.state).pipe(
    Effect.mapError(error => new RegistryFailure({ message: error.message, hint: `${error.hint} Or set MAOCODE_REGISTRY_DIR.` })),
  )
  return path.join(state, 'maocode', 'registry')
})

interface Io {
  readonly fs: FileSystem.FileSystem
  readonly path: Path.Path
}

/** Whole-file replacement through a temporary neighbour and a rename: a reader never sees half a record. */
const writeJson = (io: Io, file: string, value: ProcessRecord | GoneRecord) =>
  Effect.gen(function* () {
    const suffix = Array.from(SecureRandom.randomBytesUnsafe(6), byte => byte.toString(16).padStart(2, '0')).join('')
    const temporary = `${file}.${suffix}.tmp`
    yield* io.fs.makeDirectory(io.path.dirname(file), { recursive: true })
    yield* io.fs.writeFileString(temporary, `${JSON.stringify(value, null, 2)}\n`)
    yield* io.fs.rename(temporary, file).pipe(Effect.ensuring(io.fs.remove(temporary, { force: true }).pipe(Effect.ignore)))
  }).pipe(Effect.mapError(failure(`could not write ${file}`, unwritable(io.path.dirname(file)))))

/** The `.json` files of a directory, decoded; a missing directory is empty, an undecodable file is skipped, not fatal. */
const readAll = Effect.fn('process registry read directory')(function* <A, E>(io: Io, directory: string, decode: (text: string) => Effect.Effect<A, E>) {
  const names = yield* io.fs.readDirectory(directory).pipe(
    Effect.catchIf(
      error => error.reason._tag === 'NotFound',
      () => Effect.succeed<ReadonlyArray<string>>([]),
    ),
    Effect.mapError(failure(`could not list ${directory}`, unwritable(directory))),
  )
  const read = yield* Effect.forEach(
    names.filter(name => name.endsWith('.json')),
    name =>
      io.fs.readFileString(io.path.join(directory, name)).pipe(
        Effect.flatMap(decode),
        Effect.map(value => Option.some({ name, value })),
        // A record removed between the listing and the read, or one this build cannot decode: not a process to list.
        Effect.orElseSucceed(() => Option.none<{ readonly name: string; readonly value: A }>()),
      ),
    { concurrency: 16 },
  )
  return read.flatMap(entry => (Option.isSome(entry) ? [entry.value] : []))
})

interface Snapshot {
  /** Running, unresponsive and unregistered processes. */
  readonly live: ReadonlyArray<RegistryEntry>
  /** Processes that ended within the retention, newest first. */
  readonly gone: ReadonlyArray<RegistryEntry>
}

export interface RegistryStore {
  readonly directory: string
  /** Reads every record, moves the gone ones aside, prunes expired ones, and answers what runs and what ended. */
  readonly snapshot: <R>(input: {
    readonly thresholds: Thresholds
    readonly judgeOwners: (owners: ReadonlyArray<RegistryOwner>) => Effect.Effect<ReadonlySet<string>, never, R>
  }) => Effect.Effect<Snapshot, RegistryFailure, R>
  /** The current identity of one pid, or none when it no longer runs. */
  readonly identity: (pid: number) => Effect.Effect<Option.Option<ProcessEntry>, RegistryFailure>
  /** Moves a record to `gone/`, with what ended it. */
  readonly retire: (input: { readonly id: string; readonly stoppedBy: string | null }) => Effect.Effect<void, RegistryFailure>
}

const decodeRecord = Schema.decodeUnknownEffect(Schema.fromJsonString(ProcessRecord))
const decodeGone = Schema.decodeUnknownEffect(Schema.fromJsonString(GoneRecord))

const tableFailure = failure('could not read the process table', 'Check that /proc is mounted (Linux) or that `ps` answers in a shell (macOS).')

export const makeStore = (deps: Io & { readonly directory: string; readonly table: ProcessTableShape; readonly self: number }): RegistryStore => {
  const procs = deps.path.join(deps.directory, 'procs')
  const goneDirectory = deps.path.join(procs, 'gone')
  const recordFile = (id: string) => deps.path.join(procs, `${id}.json`)

  const retire = (input: { readonly id: string; readonly stoppedBy: string | null }) =>
    Effect.gen(function* () {
      const file = recordFile(input.id)
      const record = yield* deps.fs.readFileString(file).pipe(Effect.flatMap(decodeRecord), Effect.option)
      if (Option.isNone(record)) return
      const endedAt = yield* Clock.currentTimeMillis
      yield* writeJson(deps, deps.path.join(goneDirectory, `${input.id}.json`), { record: record.value, endedAt, stoppedBy: input.stoppedBy })
      yield* deps.fs.remove(file, { force: true }).pipe(Effect.mapError(failure(`could not remove ${file}`, unwritable(procs))))
    })

  const snapshot = <R>(input: {
    readonly thresholds: Thresholds
    readonly judgeOwners: (owners: ReadonlyArray<RegistryOwner>) => Effect.Effect<ReadonlySet<string>, never, R>
  }) =>
    Effect.gen(function* () {
      const records = (yield* readAll(deps, procs, decodeRecord)).map(entry => entry.value)
      const table = yield* Effect.mapError(deps.table.all, tableFailure)
      const ownersGone = yield* input.judgeOwners(RegistryRules.judgedOwners(records))
      const now = yield* Clock.currentTimeMillis
      const classified = RegistryRules.classify({ records, table, ownersGone, now, thresholds: input.thresholds, self: deps.self })
      yield* Effect.forEach(classified.gone, record => retire({ id: record.id, stoppedBy: null }), { discard: true })
      const ended = yield* readAll(deps, goneDirectory, decodeGone)
      const expired = ended.filter(entry => now - entry.value.endedAt > input.thresholds.goneRetentionMs)
      yield* Effect.forEach(expired, entry => deps.fs.remove(deps.path.join(goneDirectory, entry.name), { force: true }).pipe(Effect.ignore), {
        discard: true,
      })
      const gone = ended
        .filter(entry => now - entry.value.endedAt <= input.thresholds.goneRetentionMs)
        .map(entry =>
          RegistryRules.entryOf(entry.value.record, {
            state: 'gone',
            leftover: null,
            endedAt: entry.value.endedAt,
          }),
        )
        .toSorted((left, right) => (right.endedAt ?? 0) - (left.endedAt ?? 0))
      return { live: classified.live, gone }
    }).pipe(Effect.withSpan('process registry snapshot'))

  return {
    directory: deps.directory,
    snapshot,
    identity: pid => Effect.map(Effect.mapError(deps.table.read([pid]), tableFailure), entries => Option.fromNullishOr(entries[0])),
    retire,
  }
}

/** What a process says about itself when it registers. */
export interface RegisterInput {
  readonly kind: string
  readonly command: string
  readonly home?: string | null
  readonly scratch?: boolean
  readonly owner?: RegistryOwner | null
  readonly parent?: string | null
  readonly build?: string | null
  readonly address?: string | null
  readonly cwd?: string | null
  readonly keep?: boolean
  /** Heartbeat interval in milliseconds. Default 30 000. */
  readonly heartbeatEvery?: number
  /** The registry directory. Default `registryDirectory` (`MAOCODE_REGISTRY_DIR`, else the per-user state directory). */
  readonly directory?: string
  /** Runs once when the parent's identity is gone: a child exits instead of outliving it. */
  readonly onParentGone?: Effect.Effect<void>
}

export interface Registration {
  readonly id: string
  readonly file: string
  /** Rewrites the fields that change while it runs. */
  readonly update: (patch: { readonly address?: string | null; readonly idleSince?: number | null }) => Effect.Effect<void>
}

/**
 * Writes this process's record, rewrites its heartbeat every `heartbeatEvery`, watches its parent, and deletes the record
 * when the scope closes. A registry it cannot write is a warning naming the variable to set, never a failed start.
 */
export const register = (
  input: RegisterInput,
): Effect.Effect<Option.Option<Registration>, never, Scope.Scope | FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const host: HostShape = yield* Host
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const table = makeProcessTable({ fs, spawner, platform: host.platform })
    const directory = input.directory ?? (yield* registryDirectory)
    const [self] = yield* Effect.mapError(table.read([host.pid]), tableFailure)
    if (self === undefined)
      return yield* new RegistryFailure({
        message: 'this process is missing from its own process table',
        hint: 'Check that /proc is mounted (Linux) or that `ps` answers.',
      })
    const id = RegistryRules.idOf(self)
    const file = path.join(directory, 'procs', `${id}.json`)
    const every = input.heartbeatEvery ?? 30_000
    const now = yield* Clock.currentTimeMillis
    const current = yield* Ref.make<ProcessRecord>({
      schema: 1,
      id,
      pid: self.pid,
      startTime: self.startTime,
      kind: input.kind,
      home: input.home ?? null,
      scratch: input.scratch ?? false,
      owner: input.owner ?? null,
      parent: input.parent ?? null,
      build: input.build ?? null,
      address: input.address ?? null,
      cwd: input.cwd ?? null,
      command: input.command,
      startedAt: now,
      heartbeatAt: now,
      heartbeatEvery: every,
      idleSince: null,
      keep: input.keep ?? false,
    })
    const io = { fs, path }
    // One write at a time, each of the record as it is when the write starts: a beat never overwrites a newer update.
    const writes = yield* Semaphore.make(1)
    const save = writes.withPermits(1)(Effect.flatMap(Ref.get(current), record => writeJson(io, file, record)))
    yield* save
    yield* Effect.addFinalizer(() => fs.remove(file, { force: true }).pipe(Effect.ignore))
    const parentGone = (parent: string) =>
      Option.match(RegistryRules.parseId(parent), {
        onNone: () => Effect.succeed(false),
        onSome: identity =>
          table.read([identity.pid]).pipe(
            Effect.map(entries => entries[0]?.startTime !== identity.startTime),
            // A table it cannot read proves nothing: the child keeps running.
            Effect.orElseSucceed(() => false),
          ),
      })
    const beat = Effect.gen(function* () {
      const at = yield* Clock.currentTimeMillis
      yield* Ref.update(current, record => ({ ...record, heartbeatAt: at }))
      yield* save.pipe(Effect.catch(error => Effect.logWarning(`${error.message} — ${error.hint}`)))
      if (input.parent !== undefined && input.parent !== null && input.onParentGone !== undefined && (yield* parentGone(input.parent)))
        yield* input.onParentGone
    })
    // Started at once, so the first beat's timer exists before `register` returns.
    yield* Effect.forkScoped(Effect.repeat(Effect.delay(beat, `${every} millis`), Schedule.forever), { startImmediately: true })
    return Option.some<Registration>({
      id,
      file,
      update: patch =>
        Ref.update(current, record => ({
          ...record,
          address: patch.address === undefined ? record.address : patch.address,
          idleSince: patch.idleSince === undefined ? record.idleSince : patch.idleSince,
        })).pipe(
          Effect.andThen(save),
          Effect.catch(error => Effect.logWarning(`${error.message} — ${error.hint}`)),
        ),
    })
  }).pipe(
    Effect.catch(error => Effect.as(Effect.logWarning(`process registry: ${error.message} — ${error.hint}`), Option.none<Registration>())),
    Effect.withSpan('process registry register', { attributes: { kind: input.kind } }),
  )
