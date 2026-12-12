import { Caller } from '@maocode/cli-plugin'
import { redactText } from '@maocode/memory/redaction'
import { followProcessLog } from '@maocode/processes/cli/processes'
import { Config, Effect, FileSystem, Option, Path, Ref } from 'effect'
import { withCaller } from '../caller.ts'
import { cliErrors } from '../errors.ts'
import { Output } from '../output.ts'
import type { RemoteTarget } from '../remote-flags.ts'
import { sharedServerSlots } from '../shared-server/attach.ts'
import type { ServerFile, SlotPaths } from '../shared-server/slot.ts'
import { TextKit } from '@maocode/runtime-contracts/text'

/**
 * `mao logs`: the diagnostic log a long-lived process keeps on disk. The shared terminal server's daemon is the one file
 * the harness itself writes (`<home>/servers/<build>-<envKey>/server.log`, capped to its last 1 MiB at every start), so
 * that is what no argument reads; a process name reads that process's output instead, exactly like
 * `mao processes logs <name>`. Every line goes through the memory plugin's `redactText` before it is printed: a log is
 * where a token ends up by accident, and the terminal is not the place to learn it.
 *
 * CLI-local rather than an operation: the file belongs to this machine's CLI slot, not to a kernel plugin, and the
 * process output path already is an operation (`processes.logs` / `processes.follow`).
 */

/** Lines a plain `mao logs` prints when `--lines` is omitted: a screenful of a long-running daemon. */
const defaultLines = 200

/** How often `-f` reads what was appended. Overridable so a test drives it with `TestClock` instead of waiting. */
const defaultIntervalMs = 500

/** Tokenized: a level line is logfmt (`level=warn`), so a line without one counts as `info`. */
const levelRank: ReadonlyMap<string, number> = new Map(Object.entries({ debug: 0, trace: 0, info: 1, warn: 2, error: 3, fatal: 4 }))

/** A level this build ranks; anything else (a level a plugin invented) counts as `info`. */
const rankOf = (level: string): number => levelRank.get(level) ?? 1

const levelOf = (line: string): number => {
  const found = /(?:^|\s)level=("?)(\w+)\1/u.exec(line)
  return found?.[2] === undefined ? 1 : rankOf(found[2])
}

/** The installation home, resolved without importing the runtime: `NOTRECODE_HOME`, else `$HOME/.maocode`. */
const homeOf = Effect.gen(function* () {
  const path = yield* Path.Path
  const explicit = Option.getOrUndefined(yield* Config.option(Config.String('NOTRECODE_HOME')).pipe(Effect.orElseSucceed(() => Option.none<string>())))
  if (explicit !== undefined && explicit !== '') return path.resolve(explicit)
  const home = Option.getOrUndefined(yield* Config.option(Config.String('HOME')).pipe(Effect.orElseSucceed(() => Option.none<string>())))
  return home === undefined || home === '' ? undefined : path.join(home, '.maocode')
})

/** The slot `mao logs` reads: the daemon of this home that started last, which is the one a terminal would attach to. */
const slotsOf = (home: string) =>
  Effect.gen(function* () {
    const slots = yield* sharedServerSlots.allSlots(home)
    return slots.toSorted((left, right) => right.server.startedAt - left.server.startedAt)
  })

/** One slot's files and the record a started daemon left. */
type Slot = { readonly paths: SlotPaths; readonly server: ServerFile }

/** The slots that left a log this run does not read: `mao logs` reads the newest start, and says so when it skips one. */
const unreadLogs = (options: { readonly slots: ReadonlyArray<Slot>; readonly read: Slot }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const candidates = options.slots.filter(slot => slot.paths.directory !== options.read.paths.directory)
    const exists = yield* Effect.forEach(candidates, slot => fs.exists(slot.paths.log), { concurrency: 4 })
    return candidates.filter((_slot, index) => exists[index] === true)
  })

const noServer = (home: string) =>
  Effect.gen(function* () {
    const out = yield* Output
    yield* out.line(`No shared server for ${home}: nothing has started one there yet.`)
    yield* out.status(
      'hint: run `mao server status` to see this home’s slots, or `mao` once with `cli.sharedServer auto` to start one; `mao serve` logs to its own terminal.',
    )
  })

/** What one read prints: the lines it keeps, redacted, above the wanted level. */
const readable = (options: { readonly text: string; readonly level: string | undefined }) => {
  const minimum = options.level === undefined ? 0 : rankOf(options.level)
  return options.text
    .split('\n')
    .filter(line => line !== '' && levelOf(line) >= minimum)
    .map(line => redactText(line).text)
}

/** The last `lines` lines of the file, or everything it holds when it is shorter. */
const tailOf = (options: { readonly text: string; readonly lines: number }) => {
  const kept = options.text.split('\n').filter(line => line !== '')
  return kept.slice(Math.max(0, kept.length - options.lines)).join('\n')
}

/** How many lines the text holds: the denominator of the summary a reader sees before the rows. */
const countLines = (text: string): number => text.split('\n').filter(line => line !== '').length

/** What this read shows, before the rows: how many lines, which filter kept them, and which daemon wrote them. */
const summaryLine = (options: { readonly total: number; readonly kept: number; readonly level: string | undefined; readonly slot: Slot }) =>
  options.level === undefined
    ? `${TextKit.plural({ count: options.total, one: 'line' })} · ${options.slot.server.build} pid ${options.slot.server.pid}`
    : `${options.kept} of ${TextKit.plural({ count: options.total, one: 'line' })} at or above ${options.level} · ${options.slot.server.build} pid ${options.slot.server.pid}`

/** Nothing to print: name the flag or the command that fills the view instead of leaving a blank screen. */
const emptyHint = (options: { readonly total: number; readonly kept: number; readonly level: string | undefined }): string | undefined => {
  if (options.kept > 0) return undefined
  if (options.total === 0) return 'hint: the log is empty so far: it fills on the next start (`mao server restart`), or read it as it grows with `mao logs -f`.'
  return `hint: nothing at or above ${options.level ?? 'info'}: ${TextKit.plural({ count: options.total, one: 'line' })} ${options.total === 1 ? 'is' : 'are'} below it. Add \`--level info\` (or drop \`--level\`) to read ${options.total === 1 ? 'it' : 'them all'}.`
}

/** `-f`: print what the daemon appends until the file goes away, one poll per interval. */
const followFile = (options: { readonly file: string; readonly offset: number; readonly level: string | undefined; readonly intervalMs: number }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const out = yield* Output
    const offset = yield* Ref.make({ seen: options.offset, pending: '' })
    while (true) {
      yield* Effect.sleep(options.intervalMs)
      const current = yield* Ref.get(offset)
      const text = yield* fs.readFileString(options.file).pipe(Effect.option)
      if (Option.isNone(text)) return yield* out.status('[the shared server is gone: its log file was removed]')
      if (text.value.length <= current.seen) continue
      const chunk = `${current.pending}${text.value.slice(current.seen)}`
      const complete = chunk.split('\n')
      const pending = complete.pop() ?? ''
      yield* Ref.set(offset, { seen: text.value.length, pending })
      for (const line of readable({ text: complete.join('\n'), level: options.level })) yield* out.line(line)
    }
  })

export interface LogsOptions {
  /** A process name: reads that process's output instead of the shared server's log. */
  readonly process?: string | undefined
  /** Lines from the end (default 200). */
  readonly lines?: number | undefined
  readonly follow: boolean
  /** `warn` or `error`: drops the lines below it. */
  readonly level?: string | undefined
  readonly intervalMs?: number | undefined
  readonly target: RemoteTarget
}

/** `processes.start` defaults `cwd` to the thread's workspace root, which tools-core (and workspace-jj) answer. */
const processLogProfile = { capabilities: ['tools', 'processes'] } as const

/** `mao logs`: the shared server's redacted tail, or one process's output when a name is given. */
const logs = (options: LogsOptions) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const out = yield* Output
    const lines = options.lines ?? defaultLines
    // A named process reads that process's log, the same read `mao processes logs` runs: the plugin owns it, this command
    // only picks which file to read when the name is absent.
    const name = options.process
    if (name !== undefined)
      return yield* withCaller(options.target, processLogProfile, caller =>
        followProcessLog({ name, tail: lines, follow: options.follow }).pipe(Effect.provideService(Caller, caller)),
      )
    // The shared server's log is this machine's file: a remote target only makes sense with a process name.
    if (options.target._tag === 'Remote')
      return yield* cliErrors.failure(
        'mao logs reads this machine’s shared server log, which has no answer on another installation.',
        'Name a process to read it there (`mao logs <name> --remote`), or drop `--remote` and run `mao logs <name>` on that host.',
        'invalid_value',
      )
    const home = yield* homeOf
    if (home === undefined)
      return yield* cliErrors.failure(
        'No installation home: neither NOTRECODE_HOME nor HOME is set.',
        'Set NOTRECODE_HOME to the directory `mao` keeps its state in, then run `mao logs` again.',
        'missing_required',
      )
    const slots = yield* slotsOf(home)
    const slot = slots[0]
    if (slot === undefined) return yield* noServer(home)
    const exists = yield* fs.exists(slot.paths.log)
    if (!exists)
      return yield* Effect.gen(function* () {
        yield* out.line(`No log for ${home}’s shared server (${slot.server.build}, pid ${slot.server.pid}) yet.`)
        yield* out.status('hint: it writes its log on the next start: run `mao server restart`, or `mao server status` to see the slots of this home.')
      })
    const text = yield* fs
      .readFileString(slot.paths.log)
      .pipe(
        Effect.mapError(() =>
          cliErrors.failure(
            `Could not read ${slot.paths.log}.`,
            'Run `mao server status` to see this home’s slots, or check the file’s permissions; the daemon writes it on its next start.',
            'invalid_value',
          ),
        ),
      )
    const tail = tailOf({ text, lines })
    const kept = readable({ text: tail, level: options.level })
    const total = countLines(tail)
    // The counts and the file come first, so a reader knows what the rows below are before reading them.
    yield* out.status(summaryLine({ total, kept: kept.length, level: options.level, slot }))
    yield* out.status(`[${slot.paths.log}]`)
    for (const line of kept) yield* out.line(line)
    const empty = emptyHint({ total, kept: kept.length, level: options.level })
    if (empty !== undefined) yield* out.status(empty)
    const unread = yield* unreadLogs({ slots, read: slot })
    if (unread.length > 0)
      yield* out.status(
        `hint: ${TextKit.plural({ count: unread.length, one: 'older shared server slot' })} not read: this reads the newest start, and \`mao server status\` lists every slot of this home.`,
      )
    if (!options.follow) return
    // Follow from where the printed tail ended, so no line is printed twice.
    return yield* followFile({ file: slot.paths.log, offset: text.length, level: options.level, intervalMs: options.intervalMs ?? defaultIntervalMs })
  })

/** The logs command, grouped so the module has one export. */
export const logsCommand = { logs }
