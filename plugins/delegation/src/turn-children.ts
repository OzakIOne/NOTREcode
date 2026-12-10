import type { Message } from '@maocode/threads/contracts'
import { TextKit } from '@maocode/runtime-contracts/text'
import { ToolViews } from '@maocode/runtime-contracts/tool-view'
import type { ToolView } from '@maocode/runtime-contracts/ui'
import { Option, Schema } from 'effect'
import type { TurnChild } from './contracts.ts'

/**
 * The external CLI's own subagents in one turn: Claude Code's `Agent` (and the older `Task`) calls the runtime posted in
 * the turn's stamped messages, each paired with its answer (the call's result, or the `task_notification` a background
 * subagent ends with, which the runtime maps to that same call's result).
 */

const subagentTools: ReadonlySet<string> = new Set(['Agent', 'Task'])

/** Every agent step (the loop's and an external runtime's) carries its run and step under this extension kind. */
const StepStamp = Schema.Struct({ runId: Schema.String, step: Schema.Int })
const decodeStamp = Schema.decodeUnknownOption(StepStamp)

const AgentInput = Schema.Struct({
  description: Schema.optionalKey(Schema.String),
  prompt: Schema.optionalKey(Schema.String),
  subagent_type: Schema.optionalKey(Schema.String),
})
const decodeInput = Schema.decodeUnknownOption(AgentInput)

/** A background subagent's notification (`summary`), a plain answer (`text`) or the CLI's content blocks. */
const AgentOutput = Schema.Union([
  Schema.Struct({ summary: Schema.String }),
  Schema.Struct({ text: Schema.String }),
  Schema.Struct({ content: Schema.Array(Schema.Struct({ text: Schema.optionalKey(Schema.String) })) }),
])
const decodeOutput = Schema.decodeUnknownOption(AgentOutput)

/** The first non-empty line, whitespace folded, clipped to `max`: a row says one line. */
export const oneLine = (text: string, max = 200): string => {
  const line = text
    .split('\n')
    .map(each => each.replaceAll(/\s+/gu, ' ').trim())
    .find(each => each !== '')
  if (line === undefined) return ''
  return line.length > max ? `${line.slice(0, max - 1)}…` : line
}

/** A call's argument on one line: its lone string field, else the first of the fields a step is usually about. */
const argumentOf = (input: Schema.Json): string => {
  if (typeof input === 'string') return input
  if (input === null || typeof input !== 'object' || Array.isArray(input)) return ''
  const strings = Object.entries(input).flatMap(([key, value]) => (typeof value === 'string' && value.trim() !== '' ? [{ key, value }] : []))
  const named = ['command', 'path', 'file_path', 'pattern', 'query', 'url', 'description'].flatMap(key => strings.filter(each => each.key === key))
  return (named[0] ?? strings[0])?.value ?? ''
}

/**
 * A child's row in words: a failed one says how it ended, not its raw error (the error's tag, the `ModelError` of
 * `ModelError: …`, or the run's own end picks the verdict, and the opened row keeps the whole error); a running one says
 * the call it is on.
 */
export class ChildOutcome {
  static readonly verdict = (input: { readonly cancelled: boolean; readonly error: string | null }): string => {
    const tag = /^(\w+)(?::|$)/u.exec(input.error?.trim() ?? '')?.[1] ?? ''
    if (/time(d)?out/iu.test(tag)) return 'Timed out'
    if (input.cancelled || /cancel|interrupt/iu.test(tag)) return 'Cancelled'
    if (tag === 'ModelError') return 'Failed · the model rejected the request'
    return 'Failed'
  }

  /**
   * What a running child does now: its newest tool call among `messages` (any order), read as the timeline reads that
   * call's row, through the tool's declared `ToolView` in `views` (`Run sleep 30`); a tool nobody describes gets the
   * generic label and its argument (`Fixture hold`). Null before its first call.
   */
  static readonly currentStep = (input: { readonly messages: ReadonlyArray<Message>; readonly views: ReadonlyMap<string, ToolView> }): string | null => {
    const newest = input.messages
      .toSorted((a, b) => b.seq - a.seq)
      .flatMap(message => message.parts.filter(part => part._tag === 'ToolCall').toReversed())
      .at(0)
    if (newest === undefined || newest._tag !== 'ToolCall') return null
    const view = input.views.get(newest.tool)
    const summary = view === undefined ? argumentOf(newest.input) : ToolViews.summary(view, newest)
    return oneLine(`${ToolViews.label(view, newest.tool)} ${oneLine(summary, 80)}`, 100)
  }
}

const stampOf = (message: Message) => {
  for (const part of message.parts) if (part._tag === 'Extension' && part.kind === 'agent.step') return decodeStamp(part.data)
  return Option.none()
}

/** The answer's whole text, as the CLI reported it; null when it reported none. */
const answerText = (output: Schema.Json): string | null => {
  const decoded = decodeOutput(output)
  if (Option.isNone(decoded)) return null
  const value = decoded.value
  const text = ('summary' in value ? value.summary : 'text' in value ? value.text : value.content.map(block => block.text ?? '').join('\n')).trim()
  return text === '' ? null : text
}

/** The call's label (its short description, else the subagent type) and its task (the prompt, else the description). */
const askedOf = (input: Schema.Json) => {
  const decoded = Option.getOrNull(decodeInput(input))
  const name = oneLine(decoded?.description ?? decoded?.subagent_type ?? '', 60) || 'Agent'
  return { name, task: oneLine(decoded?.prompt ?? decoded?.description ?? '') || name }
}

/**
 * The CLI subagents of `runId` among `messages` (any order). A call with no answer is running while the turn runs, and
 * failed once the turn settled without one: the CLI never reported it back.
 */
export const cliTurnChildren = (input: {
  readonly messages: ReadonlyArray<Message>
  readonly runId: string
  readonly turnSettled: boolean
}): ReadonlyArray<TurnChild> => {
  const results = new Map<string, { readonly output: Schema.Json; readonly isError: boolean; readonly at: number }>()
  const calls: Array<{ readonly callId: string; readonly input: Schema.Json; readonly at: number }> = []
  for (const message of input.messages) {
    const stamp = stampOf(message)
    if (Option.isNone(stamp) || stamp.value.runId !== input.runId) continue
    for (const part of message.parts) {
      if (part._tag === 'ToolCall' && subagentTools.has(part.tool)) calls.push({ callId: part.callId, input: part.input, at: message.at })
      if (part._tag === 'ToolResult') results.set(part.callId, { output: part.output, isError: part.isError, at: message.at })
    }
  }
  return calls
    .toSorted((a, b) => a.at - b.at)
    .map(call => {
      const result = results.get(call.callId)
      const asked = askedOf(call.input)
      const answer = result === undefined ? null : answerText(result.output)
      const state: TurnChild['state'] = result === undefined ? (input.turnSettled ? 'failed' : 'running') : result.isError ? 'failed' : 'finished'
      return {
        source: 'cli',
        id: call.callId,
        name: asked.name,
        task: asked.task,
        state,
        result: state === 'failed' ? ChildOutcome.verdict({ cancelled: false, error: answer }) : answer === null ? null : oneLine(answer) || null,
        detail: answer === null ? null : TextKit.clip({ text: answer, max: 4_000 }),
        startedAt: call.at,
        finishedAt: result?.at ?? null,
        current: null,
        threadId: null,
        callId: call.callId,
        retryBlockedBy: state === 'failed' ? 'Claude Code ran this subagent inside its turn: ask the turn again to retry it.' : null,
      }
    })
}
