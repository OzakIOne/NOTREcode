import { Context, type Schema } from 'effect'

/**
 * Set by an in-process read whose result goes into a model's prompt (a turn's own history), never to a client: thread
 * content policies such as the tool-content redaction for non-approvers (multiplayer D24) leave that read whole. It lives
 * in the fiber's context, so no caller of a server, MCP or the CLI can set it.
 */
export const PromptRead = Context.Reference<boolean>('notrecode/threads/PromptRead', { defaultValue: () => false })

/** What stands in place of a tool call's arguments for a reader who cannot approve the call (multiplayer D22, D24). */
export const redactedArguments = '[redacted:arguments]'
/** What stands in place of a tool call's result for the same reader. */
export const redactedResult = '[redacted:result]'

/**
 * The marker for one field of a tool-shaped value, by its tag: a thread's `ToolCall`/`ToolResult` parts
 * (`input`/`output`), the agent's `ToolCalled` progress event (`input`) and a model prompt's `ToolCall`/`ToolResult`
 * contents (`params`/`result`). `undefined` for every other field.
 */
const markerOf = (tag: string, key: string): string | undefined => {
  switch (tag) {
    case 'ToolCall':
      return key === 'input' || key === 'params' ? redactedArguments : undefined
    case 'ToolCalled':
      return key === 'input' ? redactedArguments : undefined
    case 'ToolResult':
      return key === 'output' || key === 'result' ? redactedResult : undefined
    default:
      return undefined
  }
}

/** The words a `Text` part shows a reader who may not approve tool calls: its `redacted` words when it has them, else its `text`. */
export const shownText = (part: { readonly text: string; readonly redacted?: string | undefined }): string => part.redacted ?? part.text

/**
 * One redaction for every read and stream path that hands thread content to a caller who may not approve its tool
 * calls: walks an output in its JSON form (a message page, a watch event, an export, an agent delivery, a prompt
 * report) and replaces the arguments and results of each tool-shaped value with the markers, keeping tool names, ids
 * and everything else. A `Text` part that carries `redacted` words is read as those words. Returns the same value when nothing changed, so a page without tool calls costs no copy.
 */
export const redactToolContent = (value: Schema.Json): Schema.Json => {
  if (typeof value !== 'object' || value === null) return value
  if (Array.isArray(value)) {
    const mapped = value.map(redactToolContent)
    return mapped.some((entry, index) => entry !== value[index]) ? mapped : value
  }
  const entries = Object.entries(value)
  const tag = entries.find(([key]) => key === '_tag')?.[1]
  const words = tag === 'Text' ? entries.find(([key]) => key === 'redacted')?.[1] : undefined
  if (typeof words === 'string') {
    const text = entries.find(([key]) => key === 'text')?.[1]
    const shown = shownText({ text: typeof text === 'string' ? text : '', redacted: words })
    return Object.fromEntries(entries.flatMap(([key, entry]) => (key === 'redacted' ? [] : [[key, key === 'text' ? shown : entry]])))
  }
  const redacted = entries.map(([key, entry]): readonly [string, Schema.Json] => [
    key,
    (typeof tag === 'string' ? markerOf(tag, key) : undefined) ?? redactToolContent(entry),
  ])
  return redacted.some(([, entry], index) => entry !== entries[index]?.[1]) ? Object.fromEntries(redacted) : value
}
