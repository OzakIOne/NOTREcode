import { Effect, FileSystem, Option, Schema } from 'effect'
import { ChildProcess, type ChildProcessSpawner } from 'effect/process'

/**
 * What the operating system says runs right now: each process's pid, the moment it started, and its command line. The
 * start time is what makes a pid an identity: a pid alone is reused, a pid with its start time names one process for
 * its whole life. Linux reads `/proc` (the start time is the kernel's own tick count, field 22 of `stat`); macOS asks
 * `ps` once for the whole table (the start time is `lstart`, printed in UTC and turned into epoch seconds). Both are
 * opaque tokens a caller compares and stores, never arithmetic.
 */

export interface ProcessEntry {
  readonly pid: number
  /** The start time as a decimal token: comparable on one host, meaningless across hosts. */
  readonly startTime: string
  /** The command line as the process shows it now (`titleProcess` rewrites it to `mao serve :7340`). */
  readonly command: string
}

class ProcessTableUnreadable extends Schema.TaggedError<ProcessTableUnreadable>()('ProcessTableUnreadable', {
  message: Schema.String,
  hint: Schema.String,
}) {}

export interface ProcessTableShape {
  /** The processes among `pids` that run now; a pid missing from the answer has exited. */
  readonly read: (pids: ReadonlyArray<number>) => Effect.Effect<ReadonlyArray<ProcessEntry>, ProcessTableUnreadable>
  /** Every process this user can see. */
  readonly all: Effect.Effect<ReadonlyArray<ProcessEntry>, ProcessTableUnreadable>
}

const unreadable = (what: string) => (error: { readonly message: string }) =>
  new ProcessTableUnreadable({
    message: `could not read ${what}: ${error.message}`,
    hint: 'Check that /proc is mounted (Linux) or that `ps` answers in a shell (macOS); until then no process can be told alive or gone.',
  })

/** `pid (comm) S ppid …`: the fields after the closing parenthesis, which a command name may itself contain. */
const parseStat = (text: string): Option.Option<{ readonly startTime: string; readonly name: string }> => {
  const close = text.lastIndexOf(')')
  const open = text.indexOf('(')
  if (close < 0 || open < 0) return Option.none()
  const fields = text
    .slice(close + 1)
    .trim()
    .split(/\s+/u)
  // Field 3 (the state) is index 0 here, so field 22 (starttime) is index 19.
  const startTime = fields[19]
  return startTime === undefined || !/^\d+$/u.test(startTime) ? Option.none() : Option.some({ startTime, name: text.slice(open + 1, close) })
}

const linuxTable = (fs: FileSystem.FileSystem): ProcessTableShape => {
  const one = (pid: number) =>
    Effect.gen(function* () {
      const stat = yield* fs.readFileString(`/proc/${pid}/stat`)
      const parsed = parseStat(stat)
      if (Option.isNone(parsed)) return Option.none<ProcessEntry>()
      const argv = yield* fs.readFileString(`/proc/${pid}/cmdline`).pipe(Effect.orElseSucceed(() => ''))
      const command = argv.replaceAll('\u0000', ' ').trim()
      return Option.some<ProcessEntry>({ pid, startTime: parsed.value.startTime, command: command === '' ? parsed.value.name : command })
    }).pipe(
      // Gone between the listing and the read, or never there: absent, not unknown.
      Effect.catchIf(
        error => error.reason._tag === 'NotFound',
        () => Effect.succeed(Option.none<ProcessEntry>()),
      ),
      Effect.mapError(unreadable(`/proc/${pid}`)),
    )
  const read = (pids: ReadonlyArray<number>) =>
    Effect.map(Effect.forEach(pids, one, { concurrency: 16 }), entries => entries.flatMap(entry => (Option.isSome(entry) ? [entry.value] : [])))
  return {
    read,
    all: Effect.flatMap(Effect.mapError(fs.readDirectory('/proc'), unreadable('/proc')), names => read(names.filter(name => /^\d+$/u.test(name)).map(Number))),
  }
}

/** `  123 Tue Dec  8 09:48:20 2026     mao serve :7340`: pid, five `lstart` words, then the command. */
const psLine = /^\s*(\d+)\s+(\w{3}\s+\w{3}\s+\d{1,2}\s+\d{2}:\d{2}:\d{2}\s+\d{4})\s+(.*)$/u

export const parsePs = (text: string): ReadonlyArray<ProcessEntry> =>
  text.split('\n').flatMap(line => {
    const match = psLine.exec(line)
    if (match === null) return []
    const [, pid, started, command] = match
    const epoch = Date.parse(`${started} UTC`)
    if (pid === undefined || started === undefined || command === undefined || Number.isNaN(epoch)) return []
    return [{ pid: Number(pid), startTime: String(epoch / 1000), command: command.trim() }]
  })

const psTable = (spawner: ChildProcessSpawner.ChildProcessSpawner['Service']): ProcessTableShape => {
  // One `ps -A` for every read: macOS refuses a pid above its limit for the whole call, and the table is a few hundred lines.
  const all = spawner
    .string(
      ChildProcess.make('ps', ['-A', '-ww', '-o', 'pid=,lstart=,args='], {
        env: { LC_ALL: 'C', TZ: 'UTC' },
        extendEnv: true,
        stdin: 'ignore',
      }),
    )
    .pipe(Effect.map(parsePs), Effect.mapError(unreadable('the process table (ps)')))
  return {
    all,
    read: pids => Effect.map(all, entries => entries.filter(entry => pids.includes(entry.pid))),
  }
}

/** The table of this host: `/proc` on Linux, `ps` elsewhere. */
export const makeProcessTable = (deps: {
  readonly fs: FileSystem.FileSystem
  readonly spawner: ChildProcessSpawner.ChildProcessSpawner['Service']
  readonly platform: string
}): ProcessTableShape => (deps.platform === 'linux' ? linuxTable(deps.fs) : psTable(deps.spawner))
