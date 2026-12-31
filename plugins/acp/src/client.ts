import { Option, Schema } from 'effect'
import type { ExternalEvent } from '@notrecode/agent-runtime-contracts/events'
import { Envelope } from './json-rpc.ts'
import { acpMethods, protocolVersion } from './schema.ts'
import type { ExternalStdioFrame, ExternalProtocol } from '@notrecode/agent-runtime-contracts/protocol'

// Agent Client Protocol v1 over stdio. The client offers neither file nor terminal delegation.
const optional = Schema.optionalKey
const decode = Schema.decodeUnknownOption(Schema.fromJsonString(Envelope))
const initialized = Schema.decodeUnknownOption(
  Schema.Struct({
    protocolVersion: Schema.Literal(protocolVersion),
    agentCapabilities: optional(Schema.Struct({ loadSession: optional(Schema.Boolean) })),
  }),
)
const opened = Schema.decodeUnknownOption(Schema.Struct({ sessionId: Schema.NonEmptyString }))
const stopped = Schema.decodeUnknownOption(Schema.Struct({ stopReason: Schema.String }))
const call = {
  toolCallId: Schema.NonEmptyString,
  title: optional(Schema.String),
  rawInput: optional(Schema.Json),
}
const permission = Schema.decodeUnknownOption(
  Schema.Struct({
    sessionId: Schema.String,
    toolCall: Schema.Struct(call),
    options: Schema.Array(Schema.Struct({ optionId: Schema.String, kind: Schema.String })),
  }),
)
const updateOf = Schema.decodeUnknownOption(
  Schema.Struct({
    sessionId: Schema.String,
    update: Schema.Union([
      Schema.Struct({
        sessionUpdate: Schema.Literals(['agent_message_chunk', 'agent_thought_chunk']),
        content: Schema.Struct({ type: Schema.Literal('text'), text: Schema.String }),
      }),
      Schema.Struct({
        sessionUpdate: Schema.Literals(['tool_call', 'tool_call_update']),
        ...call,
        status: optional(Schema.String),
        rawOutput: optional(Schema.Json),
        content: optional(Schema.Json),
      }),
    ]),
  }),
)
const eventsOf = (params: Schema.Json | undefined, session: string): ReadonlyArray<ExternalEvent> => {
  const decoded = updateOf(params)
  if (Option.isNone(decoded) || decoded.value.sessionId !== session) return []
  const { update } = decoded.value
  if (!('toolCallId' in update)) return [{ _tag: update.sessionUpdate === 'agent_message_chunk' ? 'Text' : 'Reasoning', text: update.content.text }]
  const events: ExternalEvent[] = []
  const callId = update.toolCallId
  if (update.sessionUpdate === 'tool_call') events.push({ _tag: 'ToolCall', callId, tool: update.title ?? 'ACP', input: update.rawInput ?? null })
  if (update.status === 'completed' || update.status === 'failed')
    events.push({ _tag: 'ToolResult', callId, output: update.rawOutput ?? update.content ?? null, isError: update.status === 'failed' })
  return events
}

const lineOf = (body: Readonly<Record<string, Schema.Json>>) => JSON.stringify({ jsonrpc: '2.0', ...body }) + '\n'
const initialize = 'initialize'
const open = 'open'
const prompt = 'prompt'
const failed = (message: string): ExternalStdioFrame => ({ done: true, events: [{ _tag: 'Failure', message }] })

/** Each process opens one session. A load can replay the entire thread before its response. */
const stdioTurn: NonNullable<ExternalProtocol['stdioTurn']> = input => {
  let pending = initialize
  let session = input.sessionId
  return (line: string): ExternalStdioFrame => {
    const parsed = decode(line)
    if (Option.isNone(parsed)) return failed('Invalid ACP JSON-RPC message')
    const { id, method, result, error, params } = parsed.value
    if (method !== undefined) {
      if (id == null) return pending === prompt && session !== null && method === acpMethods.sessionUpdate ? { events: eventsOf(params, session) } : {}
      if (method !== acpMethods.requestPermission) return { reply: lineOf({ id, error: { code: -32601, message: 'Unsupported ACP client method' } }) }
      const request = permission(params)
      const cancelled = lineOf({ id, result: { outcome: { outcome: 'cancelled' } } })
      if (pending !== prompt || Option.isNone(request) || request.value.sessionId !== session) return { reply: cancelled }
      const { toolCall, options } = request.value
      return {
        permission: {
          ask: { id: String(id), callId: toolCall.toolCallId, tool: toolCall.title ?? 'ACP', input: toolCall.rawInput ?? null },
          answer: (_, answer) => {
            const kind = answer.behavior === 'allow' ? 'allow_once' : 'reject_once'
            const choice = options.find(option => option.kind === kind)
            return choice === undefined ? cancelled : lineOf({ id, result: { outcome: { outcome: 'selected', optionId: choice.optionId } } })
          },
        },
      }
    }
    if (id !== pending) return failed('Unexpected ACP response id')
    if (error !== undefined) return failed('ACP ' + pending + ': ' + error.message)
    if (pending === initialize) {
      const ready = initialized(result)
      if (Option.isNone(ready)) return failed('Expected ACP protocol version 1')
      if (session !== null && !ready.value.agentCapabilities?.loadSession) return failed('This ACP agent cannot load the saved session')
      pending = open
      const base = { cwd: input.cwd, mcpServers: [] }
      return {
        reply: lineOf({
          id: open,
          method: session === null ? acpMethods.newSession : acpMethods.loadSession,
          params: session === null ? base : { ...base, sessionId: session },
        }),
      }
    }
    if (pending === open) {
      if (session === null) {
        const created = opened(result)
        if (Option.isNone(created)) return failed('ACP session/new returned no session id')
        session = created.value.sessionId
      } else if (result === undefined) return failed('Missing ACP session/load response')
      pending = prompt
      return {
        events: [{ _tag: 'Session', sessionId: session }],
        reply: lineOf({ id: prompt, method: acpMethods.prompt, params: { sessionId: session, prompt: [{ type: 'text', text: input.prompt }] } }),
      }
    }
    const stop = stopped(result)
    if (Option.isNone(stop)) return failed('Missing ACP stop reason')
    return stop.value.stopReason === 'end_turn' ? { done: true } : failed('ACP stopped: ' + stop.value.stopReason)
  }
}

/** An ACP agent uses its own executable, model flags and login. The session exchange is common to all. */
export const acpProtocol = (options: Pick<ExternalProtocol, 'id' | 'binary' | 'defaultModel' | 'args'>) =>
  ({
    ...options,
    promptOnSession: true,
    stdin: () => lineOf({ id: initialize, method: acpMethods.initialize, params: { protocolVersion, clientCapabilities: {} } }),
    parseLine: () => Option.none(),
    failureHint: 'Sign in with the CLI in this workspace and check that it supports ACP v1.',
    stdioTurn,
  }) satisfies ExternalProtocol

export const geminiProtocol = acpProtocol({
  id: 'gemini',
  binary: 'gemini',
  defaultModel: 'auto',
  args: input => ['--acp', ...(input.model == null ? [] : ['--model', input.model])],
})
