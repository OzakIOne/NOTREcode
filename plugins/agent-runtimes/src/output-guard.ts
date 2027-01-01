import { agentSteer } from '@notrecode/agent-loop/contracts'
import type { ExternalTurnInput } from '@notrecode/agent-runtime-contracts/turn'
import { withInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { processState } from '@notrecode/kernel/process-state'
import { TextKit } from '@notrecode/runtime-contracts/text'
import { messagesList, messagesSend, threadsTree } from '@notrecode/threads/contracts'
import { Clock, Effect, FileSystem, Option, Path } from 'effect'
import { EarlierHelper } from './earlier-helper.ts'
import { type SessionLine, SessionLines } from './session-lines.ts'
import { UnreadNotice } from './unread-notice.ts'

/** Whose background command it is: its thread, and the person its messages are posted for. */
type Owner = Pick<ExternalTurnInput, 'threadId' | 'user'>

interface Followed {
  readonly owner: Owner
  readonly taskId: string
  name: string
  /** The call that started the command (`tool_use_id` of its `task_started`): what the person's Stop names. */
  callId: string | undefined
  /** Where its output goes, once the CLI said it. Nothing is read before. */
  file: string | undefined
  size: number
  /** When it was first seen or last grew. */
  grewAt: number
  told: boolean
  /** The person's own row was written for it (`notices`), so its end updates that row. */
  noticed: boolean
  /** Not told again before this: the last try failed. */
  retryAt: number
}

/** A command whose output file is too large, as its notice names it. */
export interface LargeOutput {
  readonly owner: Owner
  readonly taskId: string
  readonly name: string
  readonly file: string
  readonly size: number
  /** The call that started the command, when Claude Code named it. */
  readonly callId?: string | undefined
  /** The free space of its disk, when that is why it is told. */
  readonly free?: number | undefined
}

/** A command the person's row is about ended: by a stop Claude Code confirmed, or by itself. */
export interface CommandEnd {
  readonly owner: Owner
  readonly taskId: string
  readonly callId: string
  readonly name: string
  readonly size: number
  readonly stopped: boolean
}

/** The person's own row of each such command (`background-output-notice.ts`); none when the setting is off. */
export interface PersonNotices<R> {
  readonly told: (output: LargeOutput) => Effect.Effect<void, never, R>
  readonly ended: (end: CommandEnd) => Effect.Effect<void, never, R>
}

/** All in bytes. */
interface OutputLimits {
  /** A file past this is told whatever is free. */
  readonly size: number
  /** With less free than `free`, a file past `suspect` is told too. */
  readonly suspect: number
  readonly free: number
}

const retryAfterMs = 60_000

const once = ({ owner, taskId }: Pick<LargeOutput, 'owner' | 'taskId'>) => `background-output:${owner.threadId}:${taskId}`

/** The words a running turn reads of its command (the steer): kept as they were, the person's row says the rest. */
export const wordsOf = (output: LargeOutput, title: string) => {
  const thread = title === '' ? `thread:${output.owner.threadId}` : `"${title}" (thread:${output.owner.threadId})`
  const command = output.name === '' ? 'A background command' : `The background command "${output.name}"`
  const low = output.free === undefined ? '' : ` The disk has only ${TextKit.bytes(output.free)} left.`

  return `${command} of ${thread} has written ${TextKit.bytes(output.size)} to \`${output.file}\`.${low} If nobody needs that much output, stop the command first, then empty the file. Do not print the file: a command that prints it writes it all again.`
}

/**
 * The output files of the background commands Claude Code runs. A `cat` of its own output file wrote 5.67 GB in minutes
 * and left the machine 0.2 GB (2026-12-26), and nothing said so. This only tells; it stops and empties nothing.
 */
export class OutputGuard {
  readonly #commands = new Map<string, Followed>()
  /** The ends of commands whose person's row is open, read since the last check: written there, once. */
  readonly #ends: Array<CommandEnd> = []

  /** One per installation home of this process, so a settings change does not forget the commands that run. */
  static readonly of = (home: string): OutputGuard => {
    const known = guards.get(home)
    if (known !== undefined) return known
    const guard = new OutputGuard()
    guards.set(home, guard)

    return guard
  }

  /** What a session's line says of its commands. A subagent's commands are followed as the session's own are. */
  readonly read = (owner: Owner, line: SessionLine): void => {
    for (const { taskId, file } of SessionLines.outputsNamed(line)) this.follow(owner, { taskId, file })
    if (line.type !== 'system') return
    if (line.subtype === 'task_notification') {
      if (line.task_id === undefined) return
      const key = once({ owner, taskId: line.task_id })
      const known = this.#commands.get(key)
      // A command whose person's row is open says how it ended: a stop Claude Code confirmed, or its own end.
      if (known?.noticed === true && known.callId !== undefined)
        this.#ends.push({ owner, taskId: known.taskId, callId: known.callId, name: known.name, size: known.size, stopped: line.status === 'stopped' })
      this.#commands.delete(key)
      return
    }
    // The call that started a command is named by its `task_started` only; a listed task keeps the call it was given.
    if (line.subtype === 'task_started' && line.task_id !== undefined && line.description !== undefined)
      this.follow(owner, { taskId: line.task_id, name: line.description, callId: line.tool_use_id })
    for (const { task_id: taskId, description: name } of line.tasks ?? []) if (name !== undefined) this.follow(owner, { taskId, name })
  }

  readonly follow = (
    owner: Owner,
    command: { readonly taskId: string; readonly name?: string | undefined; readonly file?: string | undefined; readonly callId?: string | undefined },
  ): void => {
    const key = once({ owner, taskId: command.taskId })
    const known = this.#commands.get(key) ?? {
      owner,
      taskId: command.taskId,
      name: '',
      callId: undefined,
      file: undefined,
      size: 0,
      grewAt: Number.NaN,
      told: false,
      noticed: false,
      retryAt: 0,
    }
    known.name = command.name?.replaceAll(/\s+/gu, ' ').trim().slice(0, 200) ?? known.name
    known.file = command.file ?? known.file
    known.callId = command.callId ?? known.callId
    this.#commands.set(key, known)
  }

  /**
   * One size read per followed file, and one of the free space only when a file is past `suspect`. A file that is gone, and
   * a command that wrote nothing for `quietMs`, are followed no more: a CLI that was killed reports no end.
   */
  readonly check = <E, R, E2, R2, R3 = never>(options: {
    readonly limits: OutputLimits
    readonly quietMs: number
    readonly freeBytes: (directory: string) => Effect.Effect<number, E, R>
    readonly tell: (output: LargeOutput) => Effect.Effect<void, E2, R2>
    /** The person's own row, when `backgroundOutputPersonNotice` is on; absent, no row is written or updated. */
    readonly notices?: PersonNotices<R3> | undefined
  }) => {
    const commands = this.#commands
    const ends = this.#ends
    const notices = options.notices

    return Effect.gen(function* () {
      const finished = ends.splice(0)
      if (notices !== undefined) yield* Effect.forEach(finished, end => notices.ended(end), { discard: true })
      if (commands.size === 0) return
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const now = yield* Clock.currentTimeMillis
      const look = Effect.fnUntraced(function* (key: string, command: Followed) {
        if (Number.isNaN(command.grewAt)) command.grewAt = now
        const { file } = command
        const read = file === undefined ? undefined : yield* Effect.result(fs.stat(file))
        const size = read?._tag === 'Success' ? Number(read.success.size) : command.size
        if (size !== command.size) command.grewAt = now
        command.size = size
        const gone = read?._tag === 'Failure' && read.failure.reason._tag === 'NotFound'
        if (gone || now - command.grewAt >= options.quietMs) commands.delete(key)
        if (file === undefined || gone || command.told || now < command.retryAt || size <= Math.min(options.limits.suspect, options.limits.size)) return
        const free = size > options.limits.size ? undefined : Option.getOrUndefined(yield* Effect.option(options.freeBytes(path.dirname(file))))
        if (size <= options.limits.size && (free === undefined || free >= options.limits.free)) return
        const output: LargeOutput = {
          owner: command.owner,
          taskId: command.taskId,
          name: command.name,
          file,
          size,
          free,
          ...(command.callId === undefined ? {} : { callId: command.callId }),
        }
        command.told = yield* options.tell(output).pipe(
          Effect.as(true),
          Effect.catchCause(cause =>
            Effect.as(Effect.logWarning('the notice of a large background output was not posted; it is tried again in a minute', { cause }), false),
          ),
        )
        if (!command.told) command.retryAt = now + retryAfterMs
        // The person's row names the call that started the command: without it there is no Stop to offer, so no row.
        if (command.told && notices !== undefined && command.callId !== undefined) {
          command.noticed = true
          yield* notices.told(output)
        }
      })
      yield* Effect.forEach([...commands], ([key, command]) => look(key, command), { discard: true })
    })
  }

  /**
   * Posts the notice in the command's thread and in each thread above it that delegated the work, once each for good, also
   * over a restart: the thread itself may sit in a long call and read it late. A running turn reads it at its next step;
   * an ended one gets a turn.
   */
  static readonly tell = Effect.fn('large background output notice')(function* (output: LargeOutput) {
    const kernel = yield* Kernel
    const { threadId, user } = output.owner
    const tree = yield* kernel.invoke(threadsTree, { threadId }).pipe(Effect.option)
    const nodes = new Map(Option.match(tree, { onNone: () => [], onSome: ({ nodes }) => nodes.map(node => [node.thread.id, node] as const) }))
    const readers = new Set([threadId])
    for (let at = nodes.get(threadId)?.parent; at?.kind === 'delegation' && !readers.has(at.threadId); at = nodes.get(at.threadId)?.parent)
      readers.add(at.threadId)
    const text = wordsOf(output, nodes.get(threadId)?.thread.title.trim() ?? '')
    const key = once(output)
    const post = Effect.fnUntraced(
      function* (thread: string) {
        const said = yield* kernel.invoke(messagesList, { thread, correlationId: key, order: 'desc', limit: 1 })
        if (said.messages.length > 0) return
        const latest = yield* UnreadNotice.latestTurn(thread)
        if (latest === undefined) yield* kernel.invoke(messagesSend, { thread, parts: [{ _tag: 'Text', text }], once: key })
        else yield* kernel.invoke(agentSteer, { runId: latest.runId, text, mode: 'next-step', once: key })
      },
      // An archived thread takes no message, today or in a minute.
      Effect.catchTag('ThreadArchived', () => Effect.logDebug('an archived thread is not told of a large background output')),
      (posted, thread) => posted.pipe(withInvocation(EarlierHelper.teller({ thread, user, about: key }))),
    )
    // One thread that cannot be told keeps the notice from no other.
    const failed = yield* Effect.forEach(readers, thread => Effect.exit(post(thread)))
    yield* Effect.forEach(failed, exit => exit, { discard: true })
  })
}

const guards = processState({ key: '@notrecode/agent-runtimes/output-guard#guards', make: () => new Map<string, OutputGuard>() })
