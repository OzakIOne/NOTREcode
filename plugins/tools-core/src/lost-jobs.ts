import { Host } from '@notrecode/host'
import { contributeEach } from '@notrecode/kernel/contribution'
import { ParticipantSchema } from '@notrecode/kernel/delegation'
import { CallerGrant, type Invocation, withInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { migrate, type Migration } from '@notrecode/storage'
import { Clock, Duration, Effect, Schema, Semaphore } from 'effect'
import { SqlClient } from 'effect/sql'
import { WrittenCommand } from './written-command.ts'

const withoutContext = (command: string) => WrittenCommand.of(command, { sandboxed: false })

/**
 * Background jobs live in the server's memory, so a server that stops takes them along and nobody was left to say so: the
 * agent went on waiting for an end that never came. Each job of an agent's thread is written down while it runs, with the
 * process that owns it. The next server finds the rows whose owner is gone and tells each thread once, naming its
 * commands. Nothing is started again: only the agent knows whether running the command twice is safe.
 */
const migrations: ReadonlyArray<Migration> = [
  {
    id: '001-background-jobs',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.andThen(
        sql`CREATE TABLE IF NOT EXISTS background_jobs (
          key TEXT PRIMARY KEY,
          workspace TEXT NOT NULL,
          thread TEXT NOT NULL,
          project TEXT,
          participant TEXT NOT NULL,
          job TEXT NOT NULL,
          ownership TEXT NOT NULL,
          command TEXT NOT NULL,
          pid INTEGER,
          owner_pid INTEGER NOT NULL,
          owner_started INTEGER NOT NULL,
          started_at INTEGER NOT NULL,
          stopped INTEGER NOT NULL DEFAULT 0
        )`,
        Effect.asVoid(sql`CREATE INDEX IF NOT EXISTS background_jobs_workspace ON background_jobs (workspace, started_at, key)`),
      ),
    ),
  },
]

interface Row {
  readonly key: string
  readonly thread: string
  readonly project: string | null
  readonly participant: string
  readonly job: string
  readonly ownership: string
  readonly command: string
  readonly pid: number | null
  readonly owner_pid: number
  readonly owner_started: number
  readonly started_at: number
  readonly stopped: number
}

const participantJson = Schema.fromJsonString(ParticipantSchema)

/** How long a loss that cannot be posted is tried again: past it the thread is gone, or nothing here takes messages. */
const giveUpAfter = Duration.days(7)

/** The command a message names: as its caller wrote it, and cut where a long script would fill the message. */
export const shortCommand = (command: string) => {
  const written = withoutContext(command)
  return written.length <= 200 ? written : `${written.slice(0, 199)}…`
}

const unnamed = 'a shell command'

/** `NAME=value` in front of a command. A value that runs a command itself is not read: where it ends is not plain. */
const assignment = /^[A-Za-z_][A-Za-z0-9_]*=(?:'[^']*'|"(?:\\.|[^"\\$`]|\$(?!\())*"|\\.|[^\s'"\\;&|()`])*(?=\s|[;&|]|$)/u
const word = /^[A-Za-z0-9_./][A-Za-z0-9_.+/@-]*(?=\s|[;&|]|$)/u
/** The rest of one simple command and the separator behind it, when no part of it runs another command. */
const toNext = /^(?:'[^']*'|"(?:\\.|[^"\\$`]|\$(?!\())*"|\\.|[^'"\\;&|\n()`])*(?:&&|\|\||[;|&\n])/u

/** They run the command behind them, and these only prepare the shell for the next one. */
const wrappers = new Set(['sudo', 'command', 'exec', 'env', 'nohup', 'time'])
const preparing = new Set(['cd', 'export', 'set', 'source', '.'])
const keywords = new Set(['for', 'while', 'until', 'if', 'case', 'select', 'function'])

/**
 * The program a command runs, without its arguments or variables, which can hold a secret. Read conservatively: a
 * command whose program is not a plain word has no name rather than a piece of its text.
 */
export const commandName = (command: string): string => {
  let rest = withoutContext(command).trimStart()
  while (rest !== '') {
    const variable = assignment.exec(rest)
    if (variable !== null) {
      rest = rest.slice(variable[0].length).replace(/^[\s;&|]+/u, '')
      continue
    }
    const found = word.exec(rest)?.[0]
    if (found === undefined || keywords.has(found)) return unnamed
    const name = found.split('/').at(-1) ?? ''
    if (name === '') return unnamed
    if (wrappers.has(name)) {
      rest = rest.slice(found.length).trimStart()
      continue
    }
    if (!preparing.has(name)) return name
    const next = toNext.exec(rest)
    if (next === null || rest.slice(next[0].length).trim() === '') return name
    rest = rest.slice(next[0].length).trimStart()
  }
  return unnamed
}

/** What became of a lost job's processes, as far as this server can tell. */
type Fate = 'stopped' | 'maybeRunning' | 'gone' | 'unknown'

const fateText = (row: Row, fate: Fate): string => {
  if (fate === 'stopped') return 'It was stopped together with the server.'
  if (fate === 'maybeRunning')
    return `It may still be running without the server, as process group ${row.pid}. Look with \`ps -o pid,command -p ${row.pid}\`, and if it is this command, stop it with \`kill -- -${row.pid}\` before you start it again.`
  if (fate === 'gone') return 'It no longer runs, and how it ended is not known.'
  return 'Whether it still runs is not known.'
}

const lossText = (lost: ReadonlyArray<{ readonly row: Row; readonly fate: Fate }>): string => {
  const one = lost.length === 1
  return [
    one
      ? 'The server stopped while a background command of this thread was running, and its output is lost.'
      : `The server stopped while ${lost.length} background commands of this thread were running, and their output is lost.`,
    ...lost.map(({ row, fate }) => `- ${row.job}: ${row.command}\n  ${fateText(row, fate)}`),
    `${one ? 'It was' : 'They were'} not started again. ${one ? 'Its full command is' : 'Their full commands are'} in the shell.run ${one ? 'call' : 'calls'} of this thread. Check what ${one ? 'it' : 'they'} left behind first, then start ${one ? 'it' : 'each one'} again with shell.run and background: true if you still need ${one ? 'it' : 'them'}.`,
  ].join('\n\n')
}

/** The jobs one process runs for agents' threads, kept so that the next process can say which ones were lost. */
export const makeLostJobs = Effect.fn('lost jobs')(function* (options: {
  readonly sql: SqlClient.SqlClient
  readonly workspace: string
  /** Drops the ownership record of a job that no longer runs (`leftovers.disown`). */
  readonly disown: (ownership: string) => Effect.Effect<void, never, Kernel>
}) {
  const { sql, workspace } = options
  yield* migrate({ plugin: 'tools-core-background-jobs', migrations }).pipe(Effect.provideService(SqlClient.SqlClient, sql))
  const host = yield* Host
  // A pid alone does not name a process: in a container every server is pid 1. The start time tells two apart.
  const ownerStarted = Math.round(globalThis.performance.timeOrigin)
  const lock = Semaphore.makeUnsafe(1)

  /** A job runs whether or not it could be written down: a failure costs only the notice after a stop. */
  const tolerated = (effect: Effect.Effect<unknown, unknown>) =>
    effect.pipe(
      Effect.catchCause(cause =>
        Effect.logWarning('shell.run: a background job could not be recorded; it runs, but its thread may not hear that a server stop ended it', {
          cause: String(cause),
        }),
      ),
      Effect.asVoid,
    )

  const forget = (key: string) => tolerated(sql`DELETE FROM background_jobs WHERE key = ${key}`)

  const ownerGone = (row: Row) =>
    row.owner_pid === host.pid ? Effect.succeed(row.owner_started !== ownerStarted) : Effect.map(host.isAlive(row.owner_pid), alive => !alive)

  const fateOf = (row: Row): Effect.Effect<Fate> => {
    if (row.stopped === 1) return Effect.succeed('stopped')
    // Windows has no process groups to ask about.
    if (row.pid === null || host.platform === 'win32') return Effect.succeed('unknown')

    return Effect.map(host.isGroupAlive(row.pid), (alive): Fate => (alive ? 'maybeRunning' : 'gone'))
  }

  const tell = Effect.fnUntraced(function* (first: Row, rows: ReadonlyArray<Row>) {
    const kernel = yield* Kernel
    const lost = yield* Effect.forEach(rows, row => Effect.map(fateOf(row), fate => ({ row, fate })))
    const onBehalfOf = yield* Schema.decodeEffect(participantJson)(first.participant)
    // The same rows give the same id, so a server that dies between the post and the delete does not say it twice.
    const clientId = `shell-lost:${first.key}+${rows.length}`
    yield* kernel.invokeEncoded('agent.queue.add', { threadId: first.thread, text: lossText(lost), clientId }).pipe(
      withInvocation({
        participant: { id: 'tools-core', kind: 'automation', onBehalfOf },
        scope: { thread: first.thread, ...(first.project === null ? {} : { project: first.project }) },
        correlationId: clientId,
      }),
      Effect.provideService(CallerGrant, undefined),
    )
    yield* Effect.forEach(
      lost,
      // One that may still run keeps its ownership record: that is where a person finds it to stop it.
      ({ row, fate }) => Effect.andThen(forget(row.key), fate === 'stopped' || fate === 'gone' ? options.disown(row.ownership) : Effect.void),
      { discard: true },
    )
  })

  const report = lock
    .withPermit(
      Effect.gen(function* () {
        const rows = yield* sql<Row>`SELECT * FROM background_jobs WHERE workspace = ${workspace} ORDER BY started_at, key`
        const lost = yield* Effect.filter(rows, row => (row.stopped === 1 ? Effect.succeed(true) : ownerGone(row)))
        const now = yield* Clock.currentTimeMillis
        for (const [thread, own] of Map.groupBy(lost, row => row.thread)) {
          const [first] = own
          if (first === undefined) continue
          yield* tell(first, own).pipe(
            Effect.catchCause(cause =>
              Effect.andThen(
                Effect.logWarning(
                  `thread ${thread} could not be told that the server stop ended ${own.length} of its background commands; the next start tries again`,
                  {
                    cause: String(cause),
                  },
                ),
                Effect.forEach(own, row => (now - row.started_at > Duration.toMillis(giveUpAfter) ? forget(row.key) : Effect.void), { discard: true }),
              ),
            ),
          )
        }
      }),
    )
    .pipe(
      Effect.catchCause(cause =>
        Effect.logWarning('the background commands a server stop ended could not be read; the next start tries again', { cause: String(cause) }),
      ),
      Effect.withSpan('lost jobs report'),
    )

  return {
    /** Written once the job is one its thread waits for. */
    keep: (job: {
      readonly key: string
      readonly id: string
      readonly ownership: string
      readonly command: string
      readonly pid: number | null
      readonly startedAt: number
      readonly thread: string
      readonly invocation: Invocation
    }) =>
      tolerated(
        Effect.gen(function* () {
          const participant = yield* Schema.encodeEffect(participantJson)(job.invocation.participant)
          yield* sql`INSERT INTO background_jobs (key, workspace, thread, project, participant, job, ownership, command, pid, owner_pid, owner_started, started_at)
            VALUES (${job.key}, ${workspace}, ${job.thread}, ${job.invocation.scope.project ?? null}, ${participant}, ${job.id}, ${job.ownership}, ${commandName(job.command)}, ${job.pid}, ${host.pid}, ${ownerStarted}, ${job.startedAt})`
        }),
      ),
    /** The job ended and its thread knows, or was told. */
    forget,
    /** The server closing its jobs stopped this one, so the next start knows it does not run any more. */
    stopped: (key: string) => tolerated(sql`UPDATE background_jobs SET stopped = 1 WHERE key = ${key}`),
    /**
     * Run recovery is the moment a server takes over what a dead one left: at boot, and again once a server it replaced
     * has exited. Bound by id, as the queue is: without the runs plugin the hook matches nothing.
     */
    onRecover: contributeEach({
      only: 'runs.recover',
      select: operation => operation.id === 'runs.recover',
      // The start of the pass, not its end: a pass drives the runs it adopts, which takes hours.
      build: () => ({ phase: 'observe', name: 'lost-background-jobs', tap: event => (event._tag === 'Started' ? report : Effect.void) }),
    }),
  }
})

export type LostJobs = Effect.Success<ReturnType<typeof makeLostJobs>>
