import { redactText } from '@notrecode/runtime-contracts/redaction'
import type { MessagePart } from '@notrecode/threads/contracts'
import { Option, Schema } from 'effect'

/**
 * Redaction of what leaves the plugin as thread messages: an imported session (`sessions.import`) and a DSH session read
 * live (`dsh/`) go through the same rules, so neither carries a secret the other would hide.
 */

export const redact = (text: string) => redactText(text).text

/** Longest tool output text a message keeps per result: the rest is a note, because a thread is read whole. */
const maxToolChars = 32_000

const clip = (text: string): string =>
  text.length <= maxToolChars ? text : `${text.slice(0, maxToolChars)}\n…[${text.length - maxToolChars} characters clipped]`

const decodeText = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Json))
const decodeJsonRecord = Schema.decodeUnknownOption(Schema.Record(Schema.String, Schema.Json))

/** A string as JSON, then redacted, then read back when it still is JSON (a tool input keeps its shape). */
const redactedJson = (value: Schema.Json): Schema.Json => {
  const redacted = redact(JSON.stringify(value))
  return Option.getOrElse(decodeText(redacted), () => redacted)
}

/** Tool output as text: a string as is, anything else as JSON. */
const outputText = (output: Schema.Json): string => (typeof output === 'string' ? output : JSON.stringify(output))

/** Redacts every part of a message before it leaves the plugin, and clips tool output: a thread must never carry a secret. */
export const redactPart = (part: MessagePart): MessagePart => {
  if (part._tag === 'Text') return { _tag: 'Text', text: redact(part.text) }
  if (part._tag === 'ToolResult') return { _tag: 'ToolResult', callId: part.callId, output: clip(redact(outputText(part.output))), isError: part.isError }
  if (part._tag === 'ToolCall') return { _tag: 'ToolCall', callId: part.callId, tool: part.tool, input: redactedJson(part.input) }
  if (part._tag === 'Extension') {
    const data = Option.getOrUndefined(decodeJsonRecord(part.data))
    const said = data?.text
    return data !== undefined && typeof said === 'string' ? { _tag: 'Extension', kind: part.kind, data: { ...data, text: redact(said) } } : part
  }
  return part
}
