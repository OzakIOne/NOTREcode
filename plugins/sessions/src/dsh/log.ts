import type { Message, MessagePart, ParticipantRef } from '@notrecode/threads/contracts'
import { decompress } from 'fzstd'
import { Option, Schema } from 'effect'
import { redact, redactPart } from '../redact-part.ts'

/**
 * A DSH session's event log (`$DSH_HOME/sessions/<folder>/<session>/session.v4.jsonl.zstd`, format version 4) as notrecode
 * thread messages, read only. One JSON event per line; the lines this view draws are the person's prompts, each step's
 * answer (reasoning, text, tool calls), each tool result, a relayed message from another agent and a compaction. Every
 * other line (requests, jobs, context injections such as the time or the skill catalog) is left out, as DSH's own thread
 * view leaves it out.
 */

/** The thread id a DSH session is opened under: `dsh:` and DSH's own session id (`session-<uuid>`). */
export const dshThreadPrefix = 'dsh:'

const Seq = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))
const At = Schema.Number

const TextContent = Schema.Struct({ type: Schema.Literal('text'), text: Schema.String })
const ReasoningContent = Schema.Struct({ type: Schema.Literal('reasoning'), text: Schema.String })
const ToolCallContent = Schema.Struct({ type: Schema.Literal('tool-call'), id: Schema.String, name: Schema.String, arguments: Schema.String })
/** An image or a part kind this view does not draw. */
const OtherContent = Schema.Struct({ type: Schema.String })
const Content = Schema.Union([TextContent, ReasoningContent, ToolCallContent, OtherContent])

const UserLine = Schema.Struct({
  type: Schema.Literal('user/message'),
  seq: Seq,
  time: At,
  data: Schema.Struct({ content: Schema.Array(Content), source: Schema.optionalKey(Schema.Struct({ kind: Schema.String })) }),
})
const AssistantLine = Schema.Struct({
  type: Schema.Literal('assistant/message'),
  seq: Seq,
  time: At,
  data: Schema.Struct({ turn: Schema.Int, step: Schema.Int, message: Schema.Struct({ content: Schema.Array(Content) }) }),
})
const ToolResultLine = Schema.Struct({
  type: Schema.Literal('tool/result'),
  seq: Seq,
  time: At,
  data: Schema.Struct({
    turn: Schema.Int,
    step: Schema.Int,
    message: Schema.Struct({ toolCallId: Schema.String, content: Schema.Array(Content), isError: Schema.optionalKey(Schema.Boolean) }),
  }),
})
const CompactionLine = Schema.Struct({ type: Schema.Literal('compaction/summary'), seq: Seq, time: At })

const DshLine = Schema.Union([UserLine, AssistantLine, ToolResultLine, CompactionLine])
export type DshLine = typeof DshLine.Type

const decodeLine = Schema.decodeUnknownOption(Schema.fromJsonString(DshLine))
const decodeArguments = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Json))

/**
 * Prompts a person typed (`user`) and messages another agent relayed (`agent-message`) are drawn; DSH's injected
 * context (time, instructions, skill catalog, job notices…) is not. A line with no source predates sources: a prompt.
 */
const drawnSources = new Set(['user', 'agent-message'])

const textDecoder = new TextDecoder()

/** The lines of `bytes`' frames this view draws, in order; a line that does not decode is one it does not draw. */
export const decodeFrames = (bytes: Uint8Array, frames: ReadonlyArray<readonly [number, number]>): ReadonlyArray<DshLine> =>
  frames.flatMap(([start, end]) =>
    textDecoder
      .decode(decompress(bytes.subarray(start, end)))
      .split('\n')
      .flatMap(line => (line === '' ? [] : Option.toArray(decodeLine(line)))),
  )

const textOf = (content: ReadonlyArray<typeof Content.Type>): string =>
  content.flatMap(part => (part.type === 'text' && 'text' in part ? [part.text] : [])).join('\n')

/** Who wrote what: the reader stands for the DSH user (as an imported session does), DSH's agent for the rest. */
export interface Authors {
  readonly me: ParticipantRef
  readonly agent: ParticipantRef
  readonly relay: ParticipantRef
}

/** DSH's turn and step as the agent loop's step stamp, so the timeline folds a DSH turn as it folds its own runs. */
const stamp = (turn: number, step: number): MessagePart => ({ _tag: 'Extension', kind: 'agent.step', data: { runId: `dsh-turn-${turn}`, step } })

const assistantParts = (content: ReadonlyArray<typeof Content.Type>): ReadonlyArray<MessagePart> =>
  content.flatMap((part): ReadonlyArray<MessagePart> => {
    if (part.type === 'reasoning' && 'text' in part)
      return part.text.trim() === '' ? [] : [{ _tag: 'Extension', kind: 'agent.reasoning', data: { text: redact(part.text) } }]
    if (part.type === 'text' && 'text' in part) return part.text.trim() === '' ? [] : [redactPart({ _tag: 'Text', text: part.text })]
    if (part.type === 'tool-call' && 'arguments' in part)
      return [
        redactPart({ _tag: 'ToolCall', callId: part.id, tool: part.name, input: Option.getOrElse(decodeArguments(part.arguments), () => part.arguments) }),
      ]
    return []
  })

/** One line as a thread message, or nothing when the line draws nothing. */
const messageOf = (input: { readonly thread: string; readonly authors: Authors; readonly line: DshLine }): ReadonlyArray<Message> => {
  const line = input.line
  const base = { id: `${input.thread}:${line.seq}`, thread: input.thread, seq: line.seq, correlationId: input.thread, at: line.time, onBehalfOf: null }
  if (line.type === 'user/message') {
    const source = line.data.source?.kind ?? 'user'
    if (!drawnSources.has(source)) return []
    const text = textOf(line.data.content)
    if (text.trim() === '') return []
    const author = source === 'user' ? input.authors.me : input.authors.relay
    return [{ ...base, author, parts: [redactPart({ _tag: 'Text', text })] }]
  }
  if (line.type === 'assistant/message') {
    const parts = assistantParts(line.data.message.content)
    return parts.length === 0 ? [] : [{ ...base, author: input.authors.agent, parts: [stamp(line.data.turn, line.data.step), ...parts] }]
  }
  if (line.type === 'tool/result') {
    const result = redactPart({
      _tag: 'ToolResult',
      callId: line.data.message.toolCallId,
      output: textOf(line.data.message.content),
      isError: line.data.message.isError === true,
    })
    return [{ ...base, author: input.authors.agent, parts: [stamp(line.data.turn, line.data.step), result] }]
  }
  return [{ ...base, author: input.authors.agent, parts: [{ _tag: 'Extension', kind: 'agent.compaction', data: {} }] }]
}

/** The lines as messages, in order. */
export const messagesOf = (input: { readonly thread: string; readonly authors: Authors; readonly lines: ReadonlyArray<DshLine> }): ReadonlyArray<Message> =>
  input.lines.flatMap(line => messageOf({ thread: input.thread, authors: input.authors, line }))
