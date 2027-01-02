import { ToolViews } from '@notrecode/runtime-contracts/tool-view'
import { TextKit } from '@notrecode/runtime-contracts/text'
import { type SteerStatus, type SteerWait, TimelineRead } from '@notrecode/threads/timeline'
import { Format } from '@notrecode/web-plugin/format'
import { pageRegistry } from '@notrecode/web-plugin/page-registry'
import { Predicate, Schema } from 'effect'

/**
 * What a message on its way to a running turn says about itself: under a sent message in the timeline and on a queued
 * message's row above the composer, which share these words because a person does not tell the two Send now apart.
 */

/**
 * A sent message the turn holds: when it is read, for one message or for several sent together. Send all's answer and one
 * message's own Send now say it with these words, so a person does not read two rules for one turn.
 */
export const sentWords = (count: number, readAt: 'step-end' | 'turn-end') => {
  if (count > 1) return `${count} messages sent. The agent reads them ${readAt === 'step-end' ? 'at its next step' : 'when this turn ends'}.`
  return readAt === 'step-end' ? 'Sent, read at the next step' : 'Sent, read when this turn ends'
}

/** What a Send now does to the command the turn runs: said before the press, wherever it is offered. */
export const leavesCommand = 'The command it waits for goes on in the background, or stops where it cannot.'

/** One line for several messages sent one after another: how many, then the words one of them would say. */
const forMany = (count: number, words: string) => (count < 2 ? words : `${count} messages ${words.charAt(0).toLowerCase()}${words.slice(1)}`)

/**
 * What a queued steering message waits for, once that is worth saying (owner 2026-12-22: a steer sat "queued for the next
 * step" for an hour beside a long command, and nothing said which): the call the turn is in and how long it has run, or
 * the person it is parked on. The clock is the call's own start, or the message's own when this page never saw the call
 * start; under 10 s the line keeps the words it always had. `title` is the call's title as the page reads tools.
 */
export class SteerWaitWords {
  static readonly of = (input: {
    readonly wait: SteerWait | null | undefined
    readonly at: number
    readonly now: number
    readonly title: (call: { readonly tool: string; readonly input: Schema.Json }) => string
  }): { readonly state: SteerWait['state']; readonly words: string } | null => {
    const wait = input.wait
    if (wait === undefined || wait === null) return null
    if (wait.state === 'approval') return { state: 'approval', words: 'Waiting for your approval' }
    if (wait.state === 'question') return { state: 'question', words: 'Waiting for your answer' }
    const since = wait.since > 0 ? wait.since : input.at
    if (since <= 0 || input.now - since < 10_000) return null
    return { state: 'running', words: `Waiting for: ${input.title(wait)}, ${TextKit.elapsed({ since, now: input.now })}` }
  }
}

/** Segments that only prepare a command: a folder change, a shell option, an exported variable, a comment line. */
const shellSetup = /^(?:\s*(?:#[^\n]*\n|(?:cd|set|export|source)\s[^\n;&|]*(?:&&|;|\n)))+/u
const shellPrefix = /^\s*(?:(?:[A-Za-z_]\w*=(?:"[^"]*"|'[^']*'|\S*)|sudo|time|nohup|exec)\s+)+/u
const shellKeywords = new Set(['for', 'while', 'until', 'if', 'case', 'function'])

/**
 * A running command's short name, never its raw line (owner 2026-12-23): what the agent called it when it said so, else its
 * program and the plain words right after it (`pnpm run test`), without the folder change and variables in front.
 */
export class CommandNames {
  /** The command line a call runs, `undefined` for a call that runs none. */
  static readonly line = (input: Schema.Json): string | undefined => {
    if (!Predicate.isObject(input)) return undefined
    const line = Predicate.hasProperty(input, 'command') ? input.command : Predicate.hasProperty(input, 'cmd') ? input.cmd : undefined
    return typeof line === 'string' && line.trim() !== '' ? line : undefined
  }

  static readonly short = (input: Schema.Json): string | undefined => {
    const line = CommandNames.line(input)
    if (line === undefined) return undefined
    const described = Predicate.hasProperty(input, 'description') ? input.description : undefined
    if (typeof described === 'string' && described.trim() !== '') return described.trim()
    const words = line.replace(shellSetup, '').replace(shellPrefix, '').trim().split(/\s+/u)
    const program = (words[0] ?? '').split('/').at(-1) ?? ''
    if (shellKeywords.has(program) || !/^[\w.@+-]+$/u.test(program)) return 'a shell script'
    const named: Array<string> = []
    for (const word of words.slice(1)) {
      if (named.length === 2 || !(word === '--run' || /^[A-Za-z][\w:-]*$/u.test(word))) break
      named.push(word)
    }

    return [program, ...named].join(' ')
  }

  /**
   * A call's own title, as its row heads it: the plugin's summary of the call (the command, the query), else its label.
   * The timeline's data names the call; the page's registry says how it reads.
   */
  static readonly title = (call: { readonly tool: string; readonly input: Schema.Json }): string => {
    const view = pageRegistry.of().toolView(TimelineRead.kernelTool(call.tool))
    const summary = view === undefined ? Format.summarizeInput(call.input) : ToolViews.summary(view, call)
    return summary !== '' ? summary : (view?.label ?? Format.toolLabel(call.tool))
  }
}

/**
 * A steering message's line in words (owner 2026-12-23): `slot` is the word where the press stands, `null` while the press
 * is there; `detail` is what it waits for, what Send now does about it, or why it did not go. `tip` is the whole text.
 */
interface SteerLine {
  readonly slot: string | null
  readonly detail: string
  readonly tip: string
  readonly tone: 'plain' | 'refused'
  readonly wait: SteerWait['state'] | null
}

/** The words of a steering message's line, for each state it can be in. */
export class SteerLines {
  static readonly of = (input: {
    readonly steer: SteerStatus
    readonly wait: SteerWait | null | undefined
    readonly at: number
    readonly now: number
    /** How many messages the line speaks for. */
    readonly count?: number
    readonly title: (call: { readonly tool: string; readonly input: Schema.Json }) => string
  }): SteerLine => {
    const count = input.count ?? 1
    const { steer, wait } = input
    if (steer.state !== 'queued') return { slot: steer.state === 'applied' ? 'Applied' : 'Delivered', detail: '', tip: '', tone: 'plain', wait: null }
    if (steer.taking === 'slow') {
      const detail = 'Waiting for the server.'
      return { slot: 'Sending…', detail, tip: detail, tone: 'plain', wait: null }
    }
    const short = (call: SteerWait) => CommandNames.short(call.input) ?? input.title(call)
    const whole = (call: SteerWait) => CommandNames.line(call.input) ?? input.title(call)
    if (steer.taking === 'sending') {
      if (wait === undefined || wait === null || wait.state !== 'running')
        return { slot: 'Sending…', detail: 'The agent reads it next.', tip: '', tone: 'plain', wait: null }
      return { slot: 'Sending…', detail: `Not waiting for: ${short(wait)}`, tip: `Not waiting for: ${whole(wait)}`, tone: 'plain', wait: 'running' }
    }
    if (steer.refused !== undefined) return { slot: null, detail: steer.refused, tip: steer.refused, tone: 'refused', wait: null }
    // A press takes it no sooner: none is offered.
    if (steer.readAt !== undefined) return { slot: '', detail: sentWords(count, steer.readAt), tip: '', tone: 'plain', wait: null }
    const waits = SteerWaitWords.of({ ...input, title: call => CommandNames.short(call.input) ?? input.title(call) })
    if (waits === null) {
      const detail = steer.mode === 'now' ? forMany(count, 'Interrupting') : sentWords(count, 'step-end')
      return { slot: null, detail, tip: '', tone: 'plain', wait: null }
    }
    return {
      slot: null,
      detail: forMany(count, waits.words),
      tip: waits.state === 'running' && wait !== undefined && wait !== null ? `Waiting for: ${whole(wait)}` : '',
      tone: 'plain',
      wait: waits.state,
    }
  }
}
