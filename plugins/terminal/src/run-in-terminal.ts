/* oxlint-disable antislop/no-export-bag -- Run in terminal's one typing seam: `terminalName` names the shell, `inputPieces` cuts the keys and `textFor` composes what is typed from the caller's folder, and the test drives those three steps as they run; a class would only nest them. */
import { invoke } from '@notrecode/kernel/kernel-service'
import { type Process, processesList, processesLogs } from '@notrecode/processes/contracts'
import { Clock, Duration, Effect, FileSystem, Path, Scope, Semaphore } from 'effect'
import { type TerminalRunInput, TerminalRefused, terminalInput, terminalOpen } from './contracts.ts'
import type { ShellReader } from './shell-reader.ts'

/** A terminal's process name, which `notre processes list` reads as whose it is: the thread (or `here`) and a short id. */
export const terminalName = (thread: string | undefined, key: string) => `terminal:${thread ?? 'here'}:${key}`

/** The size a shell gets until a panel shows it and sets its own. */
const initialSize = { cols: 80, rows: 24 }

const ctrlC = '\u0003'

/** What a new terminal shows instead of running code when its shell never showed a prompt that can be read. */
const notSentNotice =
  '\r\nNo command was sent: this terminal did not show a shell prompt in time.\r\nOnce you see a prompt, press Run in terminal again, or paste the command here.\r\n'

/** How long a shell's echo may take to settle after the code is typed. */
const echoSettleMs = 1_000

/** A fish that prints nothing for Ctrl+C is at its prompt once this long passed with no output. */
const quietAfterCtrlCMs = 300

/** The most one `terminal.input` takes. */
const inputLimit = 65_536

/** Code as a keyboard types it: each line ended by Enter (`\r`), the last one too. */
const typedLines = (text: string) => `${text.replaceAll(/\r?\n/gu, '\r')}\r`

/** Cuts data into pieces `terminal.input` takes, in order, never between a surrogate pair. */
export const inputPieces = (data: string): ReadonlyArray<string> => {
  const pieces: Array<string> = []
  for (let from = 0; from < data.length;) {
    let to = Math.min(from + inputLimit, data.length)
    const last = data.charCodeAt(to - 1)
    if (to < data.length && last >= 0xd800 && last <= 0xdbff) to -= 1
    pieces.push(data.slice(from, to))
    from = to
  }
  return pieces
}

/** A folder as one shell word, whatever it holds. */
const quoted = (folder: string) => `'${folder.replaceAll("'", `'\\''`)}'`

const pollEvery = Duration.millis(50)

/**
 * The code as the shell receives it: from `folder`, when the caller resolved one, so a terminal someone moved to another
 * folder still runs the code where it belongs. The `cd` stands on its own line: joined to the first line with `&&`, a
 * background job would take the whole list with it (`cd '<w>' && pnpm dev &` leaves bash in the folder it was in, and
 * every later line runs there) and `||` would read the `cd`'s failure as its turn. The folder is checked before anything
 * is typed (`fs.stat` here), so the `&&` protected little, and never the lines after the first.
 */
export const textFor = (folder: string | undefined, input: { readonly text: string; readonly folder?: string | undefined }, fresh: boolean) =>
  // A new terminal already starts in the folder the caller asked for, so it takes the code alone.
  folder === undefined || (fresh && input.folder === '') ? input.text : `cd ${quoted(folder)}\n${input.text}`

/**
 * Run in terminal's server half (`terminal.run`): the server that types also picks the terminal, so the code never sits in
 * a panel's saved params, where a reload could run it again, and nothing changes between the check and the keys.
 *
 * An open terminal takes the code only while its shell reads a command line. Ctrl+C goes first, as VS Code sends it: it
 * drops a half-typed line and leaves a continuation prompt (`dquote>`), which would otherwise swallow the code. Keys sent
 * along with Ctrl+C can be lost, so the code waits until the new prompt is up; if a reused terminal never comes back, its
 * code is not typed there and the next open one idle takes it instead.
 */
export const makeRunInTerminal = Effect.fn('terminal run setup')(function* (options: {
  readonly shells: ShellReader
  /** The thread's workspace, as `terminal.open` starts a shell in it. */
  readonly workspaceOf: (thread: string) => Effect.Effect<string, never, Effect.Services<ReturnType<typeof invoke>>>
  readonly startupMs: number
}) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const scope = yield* Scope.Scope
  // One pick at a time per thread, and a terminal whose code is still on its way is taken: two presses never share a prompt.
  const locks = new Map<string, Semaphore.Semaphore>()
  const lockFor = (thread: string) => {
    const lock = locks.get(thread) ?? Semaphore.makeUnsafe(1)
    locks.set(thread, lock)
    return lock
  }
  const taken = new Set<string>()
  // The last terminal Run in terminal itself opened in each thread, so a second press whose page still says `open: []` uses it.
  const openedByPress = new Map<string, { readonly key: string; readonly at: number }>()

  const release = (shell: Process) =>
    Effect.sync(() => {
      taken.delete(shell.name)
    })

  const printed = (shell: Process) => Effect.map(fs.stat(shell.log), info => Number(info.size)).pipe(Effect.orElseSucceed(() => 0))

  /**
   * Waits until the shell printed something after `from`, then nothing for a moment, with `when` true; at most `forMs`.
   * True when that happened, false when time ran out. A fish that prints nothing after Ctrl+C is also accepted at its
   * prompt once `emptyMs` passed with no output.
   */
  const untilQuiet = Effect.fn('terminal quiet wait')(function* (
    shell: Process,
    wait: { from: number; when: Effect.Effect<boolean>; forMs: number; emptyMs?: number },
  ) {
    const startedAt = yield* Clock.currentTimeMillis
    const until = startedAt + wait.forMs
    let last = -1
    while ((yield* Clock.currentTimeMillis) < until) {
      const size = yield* printed(shell)
      if (size === last) {
        const waited = size > wait.from || (wait.emptyMs !== undefined && size === wait.from && (yield* Clock.currentTimeMillis) - startedAt >= wait.emptyMs)
        if (waited && (yield* wait.when)) return true
      } else last = size
      yield* Effect.sleep(pollEvery)
    }

    return yield* wait.when
  })

  /**
   * Frees a terminal after its code is typed: as soon as its output is quiet; if it is still printing after `echoSettleMs`,
   * once the shell no longer reads a command line (a running command or its own loop), or else at `startupMs` so a job that
   * prints without a pause cannot keep it taken for ever.
   */
  const settle = Effect.fn('terminal run settle')(function* (shell: Process, from: number) {
    const settleBy = (yield* Clock.currentTimeMillis) + echoSettleMs
    const until = settleBy + options.startupMs
    let last = -1
    for (;;) {
      const now = yield* Clock.currentTimeMillis
      const size = yield* printed(shell)
      if (size === last && size > from) return
      last = size
      if (now >= settleBy && (now >= until || !(yield* options.shells.atPrompt(shell.pid)))) return
      yield* Effect.sleep(pollEvery)
    }
  })

  const type = Effect.fn('terminal run type')(function* (shell: Process, input: { readonly text: string; readonly fresh: boolean }) {
    return yield* Effect.gen(function* () {
      const from = input.fresh ? 0 : yield* printed(shell)
      const fish = !input.fresh && (yield* options.shells.foreground(shell.pid))?.shell === 'fish'
      if (!input.fresh) yield* invoke(terminalInput, { name: shell.name, data: ctrlC })
      // A reused shell must come back to its prompt with new output, except fish that prints nothing for Ctrl+C.
      const ready = yield* untilQuiet(shell, {
        from,
        when: options.shells.atPrompt(shell.pid, { fresh: input.fresh }),
        forMs: options.startupMs,
        ...(fish ? { emptyMs: quietAfterCtrlCMs } : {}),
      })
      if (!ready || (!input.fresh && !fish && (yield* printed(shell)) <= from)) {
        // The panel follows this append-only output log. Never send the notice to the process reading stdin.
        if (input.fresh) {
          yield* fs
            .writeFileString(shell.log, notSentNotice, { flag: 'a' })
            .pipe(Effect.catch(error => Effect.logWarning(`Run in terminal sent nothing to ${shell.name} and could not say so there`, error)))
        }
        yield* release(shell)
        return false
      }
      const before = yield* printed(shell)
      for (const piece of inputPieces(typedLines(input.text))) {
        yield* invoke(terminalInput, { name: shell.name, data: piece })
      }
      // The shell has read Enter once its echo settles: from then on it says itself whether it is busy.
      yield* settle(shell, before).pipe(Effect.ensuring(release(shell)), Effect.forkIn(scope))

      return true
    }).pipe(
      Effect.onError(() => release(shell)),
      Effect.uninterruptible,
    )
  })

  const pick = Effect.fn('terminal run pick')(function* (input: TerminalRunInput, tried: ReadonlySet<string>) {
    const startedAt = yield* Clock.currentTimeMillis
    const deadline = startedAt + options.startupMs + echoSettleMs
    const shells = yield* invoke(processesList, { thread: input.thread })
    const preferred = input.open ?? []
    const last = input.open === undefined ? undefined : openedByPress.get(input.thread)
    const nearby = last !== undefined && startedAt - last.at < options.startupMs + echoSettleMs && !preferred.includes(last.key) ? last.key : undefined
    const keys = nearby === undefined ? preferred : [...preferred, nearby]
    // Busy and not starting: asking again every round would start `ps` and `stty` for nothing.
    const busy = new Set<string>()
    for (;;) {
      let soon = false
      // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop -- the first free terminal in order wins
      for (const key of keys) {
        if (tried.has(key) || busy.has(key)) continue
        const shell = shells.find(each => each.terminal && each.status === 'running' && each.name === terminalName(input.thread, key))
        if (shell === undefined) continue
        if (taken.has(shell.name)) {
          soon = true
          if ((yield* Clock.currentTimeMillis) >= deadline) continue
          break
        }
        const starting = (yield* Clock.currentTimeMillis) - shell.startedAt < options.startupMs
        if (starting && ((yield* options.shells.foreground(shell.pid))?.commands ?? []).length > 0) {
          busy.add(key)
          continue
        }
        if (yield* options.shells.atPrompt(shell.pid)) {
          taken.add(shell.name)
          return { key, shell }
        }
        if (starting) soon = true
        else busy.add(key)
      }
      if (!soon || (yield* Clock.currentTimeMillis) >= deadline) return undefined
      yield* Effect.sleep(pollEvery)
    }
  })

  const answer = (key: string, shell: Process) => ({
    key,
    name: shell.name,
    thread: shell.thread,
    cwd: shell.cwd,
    status: shell.status,
    pid: shell.pid,
    startedAt: shell.startedAt,
  })

  /** Opens a new terminal, starts typing in its background, logs a failure and answers it. */
  const openNew = Effect.fn('terminal run new')(function* (input: TerminalRunInput, folder: string | undefined) {
    const at = yield* Clock.currentTimeMillis
    const key = `run-${at.toString(36)}`
    const opened = yield* invoke(terminalOpen, { thread: input.thread, key, size: initialSize })
    const { process: shell } = yield* invoke(processesLogs, { name: opened.name, tail: 1 })
    openedByPress.set(input.thread, { key, at })
    taken.add(shell.name)
    // A new terminal is shown while its shell starts; its screen says if the shell died meanwhile.
    yield* type(shell, { text: textFor(folder, input, true), fresh: true }).pipe(
      Effect.catchCause(cause => Effect.logWarning(`Run in terminal could not type into ${shell.name}`, cause)),
      Effect.forkIn(scope),
    )

    return answer(key, shell)
  })

  // A caller that leaves halfway never leaves a terminal taken, nor its half-typed code: every wait here is bounded.
  return Effect.fn('terminal run')(function* (input: TerminalRunInput) {
    // An open terminal may have moved to any folder, so a script goes to its own by full path. An absolute folder stays
    // as it is; a missing one fails before any terminal is picked or typed into.
    const folder = input.folder === undefined ? undefined : path.resolve(yield* options.workspaceOf(input.thread), input.folder)
    if (folder !== undefined) {
      const info = yield* fs.stat(folder).pipe(Effect.orElseSucceed(() => undefined))
      if (info === undefined || info.type !== 'Directory') {
        return yield* new TerminalRefused({
          message: `Cannot run in ${folder}: it does not exist or is not a folder.`,
          hint: 'Create that folder in the thread’s workspace or choose one that exists, or leave `folder` out to run in the terminal’s own folder.',
        })
      }
    }

    const lock = lockFor(input.thread)
    const tried = new Set<string>()
    for (;;) {
      const found = yield* lock.withPermit(
        Effect.gen(function* () {
          // Each failed reuse can wait startupMs for a prompt; after two open terminals, a new one is faster.
          const reused = tried.size < 2 ? yield* pick(input, tried) : undefined
          if (reused !== undefined) return { reused }
          const fresh = yield* openNew(input, folder)

          return { fresh }
        }),
      )
      if ('fresh' in found) return found.fresh
      const reused = found.reused
      tried.add(reused.key)
      const typed = yield* type(reused.shell, { text: textFor(folder, input, false), fresh: false })
      if (typed) return answer(reused.key, reused.shell)
      // The reused shell did not come back after Ctrl+C: it stays untouched, and the next open one idle takes the code.
    }
  }, Effect.uninterruptible)
})
