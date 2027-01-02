import { Host, ParsedCommand } from '@notrecode/host'
import { type Duration, Effect, Option, Queue, Result, Schedule, Schema, Stream } from 'effect'
import { ChildProcessSpawner } from 'effect/process'

/**
 * The process groups of the tools a warm session's CLI runs. Claude Code starts each command in a group of its own, so
 * one outlives a CLI that was killed: the resumed CLI then worked beside it, on the same files. The keeper looks at them
 * while the CLI lives (afterwards nothing says whose they were) and ends what is left when the CLI ends by itself or is
 * killed (a Force stop).
 *
 * It looks once shortly after a tool may have started or ended, and before it kills the CLI, never on a timer: a tool
 * started less than `settle` before something else killed the CLI is missed.
 */

/** How long a tool gets to start its processes, or to end them, before the look that notes them. */
const settle = '1 second'
/** Two looks at one process may read its start a second apart: Linux derives it from the uptime. */
const startSlackMs = 2_000

export interface ProcessRow {
  readonly pid: number
  readonly ppid: number
  readonly pgid: number
  readonly startedAt: number
}

/** Which processes a listing holds, and which of them are the CLI's tools. */
export class ToolProcesses {
  /** The rows of `ps -A -o pid=,ppid=,pgid=,lstart=`. */
  static readonly parse = (text: string): ReadonlyArray<ProcessRow> =>
    text.split('\n').flatMap(line => {
      const [, pid, ppid, pgid, started] = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.+?)\s*$/u.exec(line) ?? []
      const startedAt = Date.parse(started ?? '')
      return Number.isNaN(startedAt) ? [] : [{ pid: Number(pid), ppid: Number(ppid), pgid: Number(pgid), startedAt }]
    })

  /** Every process of the groups, other than the CLI's own, that hold a descendant of the CLI. */
  static readonly of = (rows: ReadonlyArray<ProcessRow>, cli: number): ReadonlyArray<ProcessRow> => {
    const children = Map.groupBy(rows, row => row.ppid)
    const groups = new Set<number>()
    const seen = new Set([cli])
    const left = [cli]
    for (let parent = left.pop(); parent !== undefined; parent = left.pop())
      for (const child of children.get(parent) ?? []) {
        if (seen.has(child.pid)) continue
        seen.add(child.pid)
        left.push(child.pid)
        if (child.pgid !== cli) groups.add(child.pgid)
      }
    return rows.filter(row => groups.has(row.pgid))
  }

  /** The noted groups that still hold a process noted in them: a pid used again by another process does not count. */
  static readonly groupsLeft = (noted: ReadonlyArray<ProcessRow>, rows: ReadonlyArray<ProcessRow>): ReadonlyArray<number> => {
    const now = new Map(rows.map(row => [row.pid, row]))
    const left = noted.filter(row => {
      const current = now.get(row.pid)
      return current !== undefined && current.pgid === row.pgid && Math.abs(current.startedAt - row.startedAt) <= startSlackMs
    })

    return [...new Set(left.map(row => row.pgid))]
  }
}

/**
 * Why no list came back: `ps` could not run at all (a sandbox refusing it, a system without it). An empty list is every
 * tool already gone, which is another thing, so what relied on the list carries this instead.
 */
class PsRefused extends Schema.TaggedError<PsRefused>()('PsRefused', {
  /** What `ps` said, or what kept it from starting. */
  reason: Schema.String,
  /** What to do so the tools of an ended CLI are stopped again. */
  hint: Schema.String,
}) {
  override get message() {
    return `ps could not run, so the tools of the ended CLI were not stopped: ${this.reason}`
  }
}

/** What one run of `ps` came to: everything it printed, or what kept the program from answering. */
type PsAnswer =
  | { readonly _tag: 'Answered'; readonly out: string; readonly err: string; readonly code: number }
  | { readonly _tag: 'Unanswered'; readonly reason: string }

/** What a program, or the runtime starting it, said about a `ps` that gave no answer. */
const saidOf = (error: unknown) => (error instanceof Error && error.message !== '' ? error.message : String(error))

/** One run of `ps` with these arguments, read whole: a look never waits more than five seconds for it. */
const ask = (options: {
  readonly spawner: ChildProcessSpawner.ChildProcessSpawner['Service']
  readonly args: ReadonlyArray<string>
}): Effect.Effect<PsAnswer> =>
  Effect.scoped(
    Effect.gen(function* () {
      const child = yield* options.spawner.spawn(ParsedCommand.make('ps', options.args, { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' }))
      const [out, err, code] = yield* Effect.all(
        [child.stdout.pipe(Stream.decodeText(), Stream.mkString), child.stderr.pipe(Stream.decodeText(), Stream.mkString), child.exitCode],
        { concurrency: 'unbounded' },
      )

      return { _tag: 'Answered' as const, out, err, code: Number(code) }
    }),
  ).pipe(
    Effect.catch(error => Effect.succeed<PsAnswer>({ _tag: 'Unanswered', reason: `it could not start (${saidOf(error)})` })),
    Effect.timeoutOption('5 seconds'),
    Effect.map(Option.getOrElse((): PsAnswer => ({ _tag: 'Unanswered', reason: 'it did not answer within 5 seconds' }))),
  )

/** The start time of one process, as `ps` gives it: a pid whose start is unreadable or newer is not the recorded one. */
export const processStartedAt = Effect.fn('process started at')(function* (pid: number) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const answered = yield* ask({ spawner, args: ['-o', 'pid=,ppid=,pgid=,lstart=', '-p', String(pid)] })
  if (answered._tag === 'Unanswered') return { _tag: 'Unreadable', reason: answered.reason } as const
  const row = ToolProcesses.parse(answered.out).find(each => each.pid === pid)
  if (row !== undefined) return { _tag: 'Started', at: row.startedAt } as const
  // `ps -p` exits non-zero when no process has the pid and prints nothing.
  if (answered.code !== 0 && answered.out.trim() === '' && answered.err.trim() === '') return { _tag: 'Absent' } as const

  return { _tag: 'Unreadable', reason: `it printed no row for pid ${String(pid)}` } as const
})

const Block = Schema.Struct({ type: Schema.String, id: Schema.optionalKey(Schema.String), tool_use_id: Schema.optionalKey(Schema.String) })
const decodeLine = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ type: Schema.Literals(['assistant', 'user']), message: Schema.Struct({ content: Schema.Array(Block) }) })),
)

export const makeToolGroups = Effect.gen(function* () {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const host = yield* Host
  const signals = yield* Queue.sliding<void>(1)
  const open = new Set<string>()
  let noted: ReadonlyArray<ProcessRow> = []
  /** The refusal `ps` gave the last time it was asked, so what acts on a list carries why there is none. */
  let refused: PsRefused | null = null
  /** Whether the keeper's log already says `ps` could not run: one line, however often it is asked. */
  let said = false

  /** A `ps` that gave no list: the log names it once, and every ask carries the same refusal. */
  const refuse = (reason: string) =>
    Effect.suspend(() => {
      const refusal = new PsRefused({
        reason,
        hint: 'Let the keeper run `ps` (allow it in the sandbox, or install it), then stop the tools the ended CLI left with `kill` on their process group.',
      })
      refused = refusal
      if (said) return Effect.fail(refusal)
      said = true

      return Effect.andThen(Effect.logWarning(refusal.message, { reason }), Effect.fail(refusal))
    })

  /** The rows of `ps -A`, or why there are none: an empty list is every tool already gone, which is another thing. */
  const processes = Effect.gen(function* () {
    const answered = yield* ask({ spawner, args: ['-A', '-o', 'pid=,ppid=,pgid=,lstart='] })
    if (answered._tag === 'Unanswered') return yield* refuse(answered.reason)
    if (answered.code !== 0)
      return yield* refuse(`it exited with code ${String(answered.code)}${answered.err.trim() === '' ? '' : ` (${answered.err.trim()})`}`)

    return ToolProcesses.parse(answered.out)
  })

  /** Asks each group to end, then ends it after `grace`; done once all are gone. */
  const stop = (pids: ReadonlyArray<number>, grace: Duration.Duration) =>
    Effect.forEach(
      pids,
      pid =>
        Effect.gen(function* () {
          if (!(yield* host.isGroupAlive(pid))) return
          yield* host.signalGroup({ pid, signal: 'SIGTERM' })
          const gone = yield* host
            .isGroupAlive(pid)
            .pipe(Effect.repeat({ schedule: Schedule.spaced('50 millis'), while: alive => alive }), Effect.timeoutOption(grace))
          if (Option.isNone(gone)) yield* host.signalGroup({ pid, signal: 'SIGKILL' })
        }).pipe(Effect.ignore),
      { concurrency: 'unbounded', discard: true },
    )

  const groups = () => [...new Set(noted.map(row => row.pgid))]
  /** Notes the groups the CLI's commands run in now. A `ps` that could not run leaves them as they were. */
  const look = (cli: number) =>
    Effect.gen(function* () {
      const rows = yield* Effect.option(processes)
      // Without the CLI among them its tools have no parent left to be found by: what was noted before stands.
      if (Option.isSome(rows) && rows.value.some(row => row.pid === cli)) noted = ToolProcesses.of(rows.value, cli)
    })

  return {
    groups,
    /** A line the CLI printed: a tool call, or the results that end some. */
    printed: (line: string) => {
      if (!line.includes('"tool_use"') && !line.includes('"tool_result"')) return
      const blocks = Option.match(decodeLine(line), { onNone: () => [], onSome: each => each.message.content })
      for (const block of blocks) {
        if (block.type === 'tool_use' && block.id !== undefined) open.add(block.id)
        if (block.type === 'tool_result' && block.tool_use_id !== undefined) open.delete(block.tool_use_id)
      }
      if (blocks.some(block => block.type === 'tool_use' || block.type === 'tool_result')) Queue.offerUnsafe(signals, undefined)
    },
    /** What a server wrote to the CLI: an answer lets a tool that waited for it start. */
    written: (text: string) => {
      if (open.size > 0 && text.includes('"control_response"')) Queue.offerUnsafe(signals, undefined)
    },
    /** Notes the tools' groups after each signal, while the CLI lives; `onChange` when they are others than before. */
    follow: (options: { readonly cli: number; readonly onChange: Effect.Effect<void> }) =>
      Effect.gen(function* () {
        yield* Queue.take(signals)
        yield* Effect.sleep(settle)
        if (open.size === 0 && noted.length === 0) return
        const before = groups().join()
        yield* look(options.cli)
        if (groups().join() !== before) yield* options.onChange
      }).pipe(Effect.forever),
    /**
     * The look just before the CLI is killed: a command started a moment ago is in no earlier one. A machine too loaded to
     * answer within a second does not hold the kill back.
     */
    lookBeforeKill: (cli: number) => Effect.ignore(Effect.timeoutOption(look(cli), '1 second')),
    /**
     * The CLI ended by itself or was killed: ends what is left of its own group and of its tools' groups, and waits until
     * it is gone. `Some` when `ps` could not run: which groups its tools still hold is then unknown, so only the CLI's own
     * group was ended and the caller is told why.
     */
    end: (options: { readonly cli: number; readonly grace: Duration.Duration }) =>
      Effect.gen(function* () {
        const read: Effect.Effect<ReadonlyArray<ProcessRow>, PsRefused> = noted.length === 0
          ? refused === null
            ? Effect.succeed<ReadonlyArray<ProcessRow>>([])
            : Effect.fail(refused)
          : processes
        const rows = yield* Effect.result(read)
        if (Result.isFailure(rows)) {
          yield* stop([options.cli], options.grace)
          return Option.some(rows.failure)
        }
        yield* stop([options.cli, ...ToolProcesses.groupsLeft(noted, rows.success)], options.grace)

        return Option.none<PsRefused>()
      }),
    /**
     * Ends the commands a living CLI runs now, each in a group of its own, and leaves the CLI. `Some` when `ps` could not
     * run: which groups those are is then unknown, and nothing of them was ended.
     */
    stopTools: (options: { readonly cli: number; readonly grace: Duration.Duration }) =>
      Effect.gen(function* () {
        const rows = yield* Effect.result(processes)
        if (Result.isFailure(rows)) return Option.some(rows.failure)
        yield* stop([...new Set(ToolProcesses.of(rows.success, options.cli).map(row => row.pgid))], options.grace)

        return Option.none<PsRefused>()
      }),
  }
})
