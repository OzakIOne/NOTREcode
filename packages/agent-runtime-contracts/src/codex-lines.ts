import type { ExternalEvent } from './events.ts'
import { codexProtocolId } from './ids.ts'
import { Option, Schema } from 'effect'
import { codexFailureMessage } from './codex-failure.ts'
import { jsonOf, short } from './protocol-lines.ts'
import { Spend } from './spend.ts'

const codexUsage = Schema.Struct({
  input_tokens: Schema.Number,
  cached_input_tokens: Schema.optionalKey(Schema.Number),
  /** Part of `input_tokens`, like the cached reads; older CLIs leave it out. */
  cache_write_input_tokens: Schema.optionalKey(Schema.Number),
  output_tokens: Schema.Number,
  reasoning_output_tokens: Schema.optionalKey(Schema.Number),
})

const codexItem = Schema.Union([
  Schema.Struct({ id: Schema.String, type: Schema.Literal('agent_message'), text: Schema.String }),
  Schema.Struct({ id: Schema.String, type: Schema.Literal('reasoning'), text: Schema.String }),
  Schema.Struct({
    id: Schema.String,
    type: Schema.Literal('command_execution'),
    command: Schema.String,
    aggregated_output: Schema.optionalKey(Schema.NullOr(Schema.String)),
    exit_code: Schema.optionalKey(Schema.NullOr(Schema.Number)),
    status: Schema.optionalKey(Schema.NullOr(Schema.String)),
  }),
  Schema.Struct({
    id: Schema.String,
    type: Schema.Literal('file_change'),
    changes: Schema.Json,
    status: Schema.optionalKey(Schema.NullOr(Schema.String)),
  }),
  Schema.Struct({
    id: Schema.String,
    type: Schema.Literal('mcp_tool_call'),
    server: Schema.String,
    tool: Schema.String,
    arguments: Schema.optionalKey(Schema.Json),
    result: Schema.optionalKey(Schema.Json),
    error: Schema.optionalKey(Schema.Json),
    status: Schema.optionalKey(Schema.NullOr(Schema.String)),
  }),
  Schema.Struct({
    id: Schema.String,
    type: Schema.Literal('web_search'),
    query: Schema.optionalKey(Schema.String),
  }),
])

const CodexLine = Schema.Union([
  Schema.Struct({ type: Schema.Literal('thread.started'), thread_id: Schema.String }),
  Schema.Struct({ type: Schema.Literal('turn.completed'), usage: codexUsage }),
  Schema.Struct({ type: Schema.Literal('turn.failed'), error: Schema.Struct({ message: Schema.String }) }),
  Schema.Struct({ type: Schema.Literal('error'), message: Schema.String }),
  Schema.Struct({
    type: Schema.Literal('item.completed'),
    item: codexItem,
  }),
  // Of a started item only a tool is read, for the time it runs: its row comes with the completed item.
  Schema.Struct({
    type: Schema.Literal('item.started'),
    item: Schema.Struct({ id: Schema.String, type: Schema.Literals(['command_execution', 'file_change', 'mcp_tool_call', 'web_search']) }),
  }),
])
export const decodeCodexLine = Schema.decodeUnknownOption(CodexLine)

/** What one line of `codex exec --json` says, on this machine or from a cloud session (`@notrecode/cloud-sessions`). */
export const codexEvents = (line: string): Option.Option<ReadonlyArray<ExternalEvent>> => {
  const parsed = jsonOf(line)
  if (Option.isNone(parsed)) return Option.none()
  const decoded = decodeCodexLine(parsed.value)
  if (Option.isNone(decoded)) return Option.none()
  const value = decoded.value
  if (value.type === 'thread.started') return Option.some([{ _tag: 'Session', sessionId: value.thread_id }])
  if (value.type === 'turn.failed') return Option.some([{ _tag: 'Failure', message: short(codexFailureMessage(value.error.message), 2_000) }])
  // Codex retries a dropped stream itself and says so in this line; exec does not say whether the turn goes on, so the failure
  // is marked recoverable and a `turn.completed` after it takes it back.
  if (value.type === 'error') return Option.some([{ _tag: 'Failure', message: short(codexFailureMessage(value.message), 2_000), recoverable: true }])
  // The session's spend so far, not this turn's: `codex exec resume` reports the earlier turns again (recorded, 0.174).
  if (value.type === 'turn.completed')
    return Option.some([
      {
        _tag: 'Usage',
        provider: codexProtocolId,
        model: null,
        inputTokens: Math.trunc(value.usage.input_tokens),
        outputTokens: Math.trunc(value.usage.output_tokens),
        cachedTokens: Math.trunc(value.usage.cached_input_tokens ?? 0),
        ...Spend.cacheWrites(value.usage.cache_write_input_tokens),
        costMicros: 0,
        ledger: 'session',
        time: { _tag: 'ToolsMarked' },
      },
      { _tag: 'Completed' },
    ])
  if (value.type === 'item.started') return Option.some([{ _tag: 'ToolClock', callId: value.item.id, running: true }])
  // Only completed items become messages: started/updated would duplicate the call and the result.
  const item = value.item
  if (item.type === 'agent_message') return Option.some([{ _tag: 'Text', text: item.text }])
  if (item.type === 'reasoning') return Option.some([{ _tag: 'Reasoning', text: item.text }])
  const ended: ExternalEvent = { _tag: 'ToolClock', callId: item.id, running: false }
  if (item.type === 'command_execution')
    return Option.some([
      { _tag: 'ToolCall', callId: item.id, tool: 'shell', input: { command: item.command } },
      {
        _tag: 'ToolResult',
        callId: item.id,
        output: {
          output: item.aggregated_output ?? null,
          exitCode: item.exit_code ?? null,
          status: item.status ?? null,
        },
        isError: item.exit_code !== undefined && item.exit_code !== null && item.exit_code !== 0,
      },
      ended,
    ])
  if (item.type === 'file_change')
    return Option.some([
      { _tag: 'ToolCall', callId: item.id, tool: 'file_change', input: { changes: item.changes } },
      { _tag: 'ToolResult', callId: item.id, output: { status: item.status ?? null }, isError: item.status === 'failed' },
      ended,
    ])
  if (item.type === 'mcp_tool_call')
    return Option.some([
      {
        _tag: 'ToolCall',
        callId: item.id,
        tool: `${item.server}/${item.tool}`,
        input: item.arguments ?? null,
      },
      {
        _tag: 'ToolResult',
        callId: item.id,
        output: { result: item.result ?? null, error: item.error ?? null, status: item.status ?? null },
        // Codex writes `"error": null` on every call that succeeded.
        isError: (item.error !== undefined && item.error !== null) || item.status === 'failed',
      },
      ended,
    ])
  if (item.type === 'web_search') return Option.some([{ _tag: 'ToolCall', callId: item.id, tool: 'web_search', input: { query: item.query ?? null } }, ended])
  return Option.some([])
}
