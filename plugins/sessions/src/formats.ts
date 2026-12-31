import type { MessagePart } from '@notrecode/threads/contracts'
import { Option, Schema } from 'effect'
import type { SessionRole } from './contracts.ts'

/**
 * One session as read from another tool's files, before redaction. Parsers are pure: each takes the raw text it needs
 * and never fails on an unknown line (tools add line types often); a file with no conversation parses to `undefined`.
 */
export interface ParsedSession {
  readonly threadRange?: { readonly after: number | null; readonly last: number | null } | undefined
  readonly nativeId: string
  readonly title: string | undefined
  readonly cwd: string | undefined
  readonly startedAt: number | undefined
  readonly updatedAt: number | undefined
  readonly messages: ReadonlyArray<ParsedMessage>
  /**
   * The same conversation with its tool traffic kept typed (`ToolCall`/`ToolResult` parts), for `sessions.import`.
   * `messages` is the searchable text view; both come from the same lines.
   */
  readonly turns: ReadonlyArray<ImportTurn>
}

interface ParsedMessage {
  readonly role: SessionRole
  readonly text: string
  readonly at: number | undefined
}

/** One message `sessions.import` makes: a role, when it happened, and every part it carries (never empty). */
export interface ImportTurn {
  readonly role: 'user' | 'assistant' | 'tool'
  readonly at: number | undefined
  readonly parts: ReadonlyArray<MessagePart>
}

const Json = Schema.fromJsonString(Schema.Json)
const decodeLine = Schema.decodeUnknownOption(Json)
const isRecord = Schema.is(Schema.Record(Schema.String, Schema.Json))
const isArray = Schema.is(Schema.Array(Schema.Json))

type JsonRecord = { readonly [key: string]: Schema.Json }

const field = (value: Schema.Json | undefined, key: string): Schema.Json | undefined => (value !== undefined && isRecord(value) ? value[key] : undefined)
const text = (value: Schema.Json | undefined): string | undefined => (typeof value === 'string' ? value : undefined)
const time = (value: Schema.Json | undefined): number | undefined => {
  if (typeof value === 'number' && Number.isFinite(value)) return value < 1e12 ? value * 1000 : value
  if (typeof value !== 'string') return undefined
  const parsed = Date.parse(value)
  return Number.isNaN(parsed) ? undefined : parsed
}

const records = (raw: string): ReadonlyArray<JsonRecord> =>
  raw.split('\n').flatMap(line => {
    if (line.trim() === '') return []
    const decoded = Option.getOrUndefined(decodeLine(line))
    return decoded !== undefined && isRecord(decoded) ? [decoded] : []
  })

/** Text of a content value: a string, or the `text` of `text`/`input_text`/`output_text` parts. */
const contentText = (content: Schema.Json | undefined, kinds: ReadonlySet<string>): string => {
  if (typeof content === 'string') return content
  if (content === undefined || !isArray(content)) return ''
  return content
    .flatMap(part => {
      const kind = text(field(part, 'type'))
      return kind !== undefined && kinds.has(kind) ? [text(field(part, 'text')) ?? ''] : []
    })
    .filter(value => value.trim() !== '')
    .join('\n')
}

/** Tool output kept for search, from tool_result parts: their text or string content. */
const toolResultText = (content: Schema.Json | undefined): string => {
  if (content === undefined || !isArray(content)) return ''
  return content
    .flatMap(part => {
      if (text(field(part, 'type')) !== 'tool_result') return []
      const inner = field(part, 'content')
      return [typeof inner === 'string' ? inner : contentText(inner, textKinds)]
    })
    .filter(value => value.trim() !== '')
    .join('\n')
}

const textKinds: ReadonlySet<string> = new Set(['text', 'input_text', 'output_text'])

type TurnRole = ImportTurn['role']

/**
 * A turn with no parts is not pushed: a line may carry only a line type this parser ignores. Turns keep the order they
 * were pushed in unless a parser passes an explicit one (opencode orders by the message time).
 */
const pushTurn = (
  turns: Array<ImportTurn & { readonly order: number }>,
  role: TurnRole,
  at: number | undefined,
  parts: ReadonlyArray<MessagePart>,
  order = turns.length,
) => {
  if (parts.length > 0) turns.push({ role, at, parts, order })
}

const textPart = (value: string | undefined): ReadonlyArray<MessagePart> => (value === undefined || value.trim() === '' ? [] : [{ _tag: 'Text', text: value }])

const toolCallPart = (callId: string | undefined, tool: string | undefined, input: Schema.Json | undefined): ReadonlyArray<MessagePart> =>
  callId === undefined || tool === undefined ? [] : [{ _tag: 'ToolCall', callId, tool, input: input ?? null }]

const toolResultPart = (callId: string | undefined, output: Schema.Json | undefined, isError: boolean): ReadonlyArray<MessagePart> =>
  callId === undefined ? [] : [{ _tag: 'ToolResult', callId, output: output ?? '', isError }]

/** The turns in their order (stable for turns that share one), as a `ParsedSession` carries them. */
const orderedTurns = (turns: ReadonlyArray<ImportTurn & { readonly order: number }>): ReadonlyArray<ImportTurn> =>
  [...turns].sort((left, right) => left.order - right.order).map(({ order: _order, ...turn }) => turn)

const bounds = (messages: ReadonlyArray<ParsedMessage>) => {
  const times = messages.flatMap(message => (message.at === undefined ? [] : [message.at]))
  return { first: times.length === 0 ? undefined : Math.min(...times), last: times.length === 0 ? undefined : Math.max(...times) }
}

const firstUserLine = (messages: ReadonlyArray<ParsedMessage>) =>
  messages
    .find(message => message.role === 'user')
    ?.text.split('\n')[0]
    ?.trim()

/**
 * Claude Code: `<config>/projects/<project>/<session>.jsonl`. `user`/`assistant` lines carry `message.content` (a string
 * or parts); a `user` line made only of `tool_result` parts is tool output. `custom-title` and `summary` lines name it.
 */
const parseClaude = (raw: string, fallbackId: string): ParsedSession | undefined => {
  const messages: Array<ParsedMessage> = []
  const turns: Array<ImportTurn & { readonly order: number }> = []
  let title: string | undefined
  let summary: string | undefined
  let cwd: string | undefined
  let sessionId: string | undefined
  for (const line of records(raw)) {
    const type = text(line.type)
    sessionId ??= text(line.sessionId)
    cwd ??= text(line.cwd)
    if (type === 'custom-title') title = text(line.customTitle) ?? title
    if (type === 'summary') summary ??= text(line.summary)
    if (type !== 'user' && type !== 'assistant') continue
    const content = field(line.message, 'content')
    const at = time(line.timestamp)
    const said = contentText(content, textKinds)
    if (said.trim() !== '') messages.push({ role: type, text: said, at })
    const tool = type === 'user' ? toolResultText(content) : ''
    if (tool.trim() !== '') messages.push({ role: 'tool', text: tool, at })
    const parts = isArray(content) ? content : []
    if (type === 'assistant') {
      // One turn per line: its text first, then the calls the model made; `thinking` is not kept.
      pushTurn(turns, 'assistant', at, [
        ...textPart(said),
        ...parts.flatMap(part =>
          text(field(part, 'type')) === 'tool_use' ? toolCallPart(text(field(part, 'id')), text(field(part, 'name')), field(part, 'input')) : [],
        ),
      ])
    }
    if (type === 'user') {
      pushTurn(turns, 'user', at, textPart(said))
      pushTurn(
        turns,
        'tool',
        at,
        parts.flatMap(part => {
          if (text(field(part, 'type')) !== 'tool_result') return []
          const inner = field(part, 'content')
          return toolResultPart(
            text(field(part, 'tool_use_id')),
            typeof inner === 'string' ? inner : contentText(inner, textKinds),
            field(part, 'is_error') === true,
          )
        }),
      )
    }
  }
  if (messages.length === 0) return undefined
  const span = bounds(messages)
  return {
    nativeId: sessionId ?? fallbackId,
    title: title ?? summary ?? firstUserLine(messages),
    cwd,
    startedAt: span.first,
    updatedAt: span.last,
    messages,
    turns: orderedTurns(turns),
  }
}

/**
 * Codex: `<CODEX_HOME>/sessions/YYYY/MM/DD/rollout-*.jsonl` (and `archived_sessions/`). `session_meta` names the session
 * and its cwd; `response_item` lines of type `message` hold the conversation; `function_call_output` is tool output.
 */
const parseCodex = (raw: string, fallbackId: string): ParsedSession | undefined => {
  const messages: Array<ParsedMessage> = []
  const turns: Array<ImportTurn & { readonly order: number }> = []
  let nativeId: string | undefined
  let cwd: string | undefined
  let startedAt: number | undefined
  for (const line of records(raw)) {
    const type = text(line.type)
    const payload = line.payload
    if (type === 'session_meta') {
      nativeId ??= text(field(payload, 'id')) ?? text(field(field(payload, 'meta'), 'id'))
      cwd ??= text(field(payload, 'cwd')) ?? text(field(field(payload, 'meta'), 'cwd'))
      startedAt ??= time(field(payload, 'timestamp')) ?? time(line.timestamp)
      continue
    }
    if (type !== 'response_item') continue
    const kind = text(field(payload, 'type'))
    const at = time(line.timestamp)
    const callId = text(field(payload, 'call_id'))
    if (kind === 'message') {
      const role = text(field(payload, 'role'))
      if (role !== 'user' && role !== 'assistant') continue
      const said = contentText(field(payload, 'content'), textKinds)
      // Codex replays its environment context as a user message; it is not something the user said.
      if (said.trim() === '' || said.trimStart().startsWith('<environment_context>')) continue
      messages.push({ role, text: said, at })
      pushTurn(turns, role, at, [{ _tag: 'Text', text: said }])
    }
    if (kind === 'function_call' || kind === 'custom_tool_call') {
      const args = kind === 'function_call' ? field(payload, 'arguments') : field(payload, 'input')
      const decoded = typeof args === 'string' ? Option.getOrUndefined(decodeLine(args)) : args
      pushTurn(turns, 'assistant', at, toolCallPart(callId, text(field(payload, 'name')), decoded ?? args))
    }
    if (kind === 'function_call_output' || kind === 'custom_tool_call_output') {
      const output = field(payload, 'output')
      const said = typeof output === 'string' ? output : (text(field(output, 'content')) ?? '')
      if (said.trim() !== '') messages.push({ role: 'tool', text: said, at })
      if (callId === undefined) {
        // Without a call id there is nothing to pair the output with: keep the text as today.
        pushTurn(turns, 'tool', at, [{ _tag: 'Extension', kind: 'sessions.tool-output', data: { text: said } }])
      } else {
        pushTurn(turns, 'tool', at, toolResultPart(callId, said, false))
      }
    }
  }
  if (messages.length === 0) return undefined
  const span = bounds(messages)
  return {
    nativeId: nativeId ?? fallbackId,
    title: firstUserLine(messages),
    cwd,
    startedAt: startedAt ?? span.first,
    updatedAt: span.last,
    messages,
    turns: orderedTurns(turns),
  }
}

/**
 * pi: `~/.pi/agent/sessions/<cwd>/<time>_<id>.jsonl`. A `session` line names it; `message` lines hold
 * `{ role: 'user' | 'assistant' | 'toolResult', content: [{ type: 'text', text }] }`, tool calls and results included.
 */
const parsePi = (raw: string, fallbackId: string): ParsedSession | undefined => {
  const messages: Array<ParsedMessage> = []
  const turns: Array<ImportTurn & { readonly order: number }> = []
  let nativeId: string | undefined
  let cwd: string | undefined
  let startedAt: number | undefined
  for (const line of records(raw)) {
    const type = text(line.type)
    if (type === 'session') {
      nativeId ??= text(line.id)
      cwd ??= text(line.cwd)
      startedAt ??= time(line.timestamp)
      continue
    }
    if (type !== 'message') continue
    const role = text(field(line.message, 'role'))
    const at = time(line.timestamp) ?? time(field(line.message, 'timestamp'))
    const content = field(line.message, 'content')
    const said = contentText(content, textKinds)
    if (said.trim() !== '') {
      if (role === 'user' || role === 'assistant') messages.push({ role, text: said, at })
      if (role === 'toolResult') messages.push({ role: 'tool', text: said, at })
    }
    const parts = isArray(content) ? content : []
    // One turn per line: its text, then the calls it made; each call's result follows in a tool turn.
    if (role === 'user' || role === 'assistant') pushTurn(turns, role, at, textPart(said))
    if (role === 'assistant') {
      pushTurn(
        turns,
        'assistant',
        at,
        parts.flatMap(part =>
          text(field(part, 'type')) === 'toolCall' ? toolCallPart(text(field(part, 'id')), text(field(part, 'name')), field(part, 'arguments')) : [],
        ),
      )
    }
    if (role === 'toolResult') {
      const output = contentText(content, textKinds)
      pushTurn(turns, 'tool', at, toolResultPart(text(field(line.message, 'toolCallId')), output, field(line.message, 'isError') === true))
    }
  }
  if (messages.length === 0) return undefined
  const span = bounds(messages)
  return {
    nativeId: nativeId ?? fallbackId,
    title: firstUserLine(messages),
    cwd,
    startedAt: startedAt ?? span.first,
    updatedAt: span.last,
    messages,
    turns: orderedTurns(turns),
  }
}

/** opencode's JSON storage: one session file, its message files (`role`, `time.created`) and each message's part files. */
interface OpencodeFiles {
  readonly session: string
  readonly messages: ReadonlyArray<{ readonly message: string; readonly parts: ReadonlyArray<string> }>
}

/**
 * opencode: `<data>/opencode/storage/session/<project>/<id>.json` (`title`, `directory`, `time`), messages in
 * `storage/message/<session>/<id>.json` and their parts in `storage/part/<message>/<id>.json` (`type: 'text'`, `text`;
 * a `tool` part's `state.output` is tool output).
 */
const parseOpencode = (files: OpencodeFiles, fallbackId: string): ParsedSession | undefined => {
  const session = Option.getOrUndefined(decodeLine(files.session))
  const messages: Array<ParsedMessage & { readonly order: number }> = []
  const turns: Array<ImportTurn & { readonly order: number }> = []
  for (const entry of files.messages) {
    const message = Option.getOrUndefined(decodeLine(entry.message))
    const role = text(field(message, 'role'))
    const at = time(field(field(message, 'time'), 'created'))
    const parts = entry.parts.flatMap(raw => {
      const part = Option.getOrUndefined(decodeLine(raw))
      return part === undefined ? [] : [part]
    })
    const said = parts
      .flatMap(part => (text(field(part, 'type')) === 'text' ? [text(field(part, 'text')) ?? ''] : []))
      .filter(value => value.trim() !== '')
      .join('\n')
    const tool = parts
      .flatMap(part => (text(field(part, 'type')) === 'tool' ? [text(field(field(part, 'state'), 'output')) ?? ''] : []))
      .filter(value => value.trim() !== '')
      .join('\n')
    const order = at ?? messages.length
    if ((role === 'user' || role === 'assistant') && said !== '') messages.push({ role, text: said, at, order })
    if (tool !== '') messages.push({ role: 'tool', text: tool, at, order: order + 0.5 })
    if (role !== 'user' && role !== 'assistant') continue
    // One turn per message: its text, then the calls its parts made; each call's result follows in a tool turn.
    pushTurn(
      turns,
      role,
      at,
      [
        ...textPart(said),
        ...parts.flatMap(part => {
          const state = field(part, 'state')
          return text(field(part, 'type')) === 'tool' ? toolCallPart(text(field(part, 'callID')), text(field(part, 'tool')), field(state, 'input')) : []
        }),
      ],
      order,
    )
    // The result of each call follows it in its own turn, at the same time.
    pushTurn(
      turns,
      'tool',
      at,
      parts.flatMap(part => {
        if (text(field(part, 'type')) !== 'tool') return []
        const state = field(part, 'state')
        return toolResultPart(text(field(part, 'callID')), field(state, 'output') ?? field(state, 'error') ?? '', text(field(state, 'status')) === 'error')
      }),
      order + 0.25,
    )
  }
  if (messages.length === 0) return undefined
  const ordered = [...messages].sort((left, right) => left.order - right.order).map(({ order: _order, ...message }) => message)
  const span = bounds(ordered)
  return {
    nativeId: text(field(session, 'id')) ?? fallbackId,
    title: text(field(session, 'title')) ?? firstUserLine(ordered),
    cwd: text(field(session, 'directory')),
    startedAt: time(field(field(session, 'time'), 'created')) ?? span.first,
    updatedAt: time(field(field(session, 'time'), 'updated')) ?? span.last,
    messages: ordered,
    turns: orderedTurns(turns),
  }
}

/** A DSH projection row's value: `rows.<name>.val`. */
const rowValue = (rows: Schema.Json | undefined, name: string) => field(field(rows, name), 'val')

/**
 * DSH: `$DSH_HOME/storages/session_projcache/sessions/session-<id>.json`, the session's projection cache. `identity` holds
 * the folder it started in and its creation time; `rows.<name>.val` holds one projection each: `title`, the current
 * `workingDirectory`, `timeContext.lastMessageTime`, and `turnOutline.turns` — each turn's prompt and answer, the text
 * the archive searches. The full event log stays DSH's own: an outline is not imported as a thread.
 */
const parseDsh = (raw: string, fallbackId: string): ParsedSession | undefined => {
  const record = field(Option.getOrUndefined(decodeLine(raw)), 'record')
  const identity = field(record, 'identity')
  const rows = field(record, 'rows')
  const outline = field(rowValue(rows, 'turnOutline'), 'turns')
  const messages: Array<ParsedMessage> = []
  const turns: Array<ImportTurn & { readonly order: number }> = []
  for (const turn of outline !== undefined && isArray(outline) ? outline : []) {
    for (const [role, key] of [
      ['user', 'prompt'],
      ['assistant', 'response'],
    ] as const) {
      const said = text(field(turn, key))
      if (said === undefined || said.trim() === '') continue
      messages.push({ role, text: said, at: undefined })
      pushTurn(turns, role, undefined, textPart(said))
    }
  }
  if (messages.length === 0) return undefined
  return {
    nativeId: fallbackId.replace(/^session-/u, ''),
    title: text(rowValue(rows, 'title')) ?? firstUserLine(messages),
    cwd: text(rowValue(rows, 'workingDirectory')) ?? text(field(identity, 'cwd')),
    startedAt: time(field(identity, 'createdAt')),
    updatedAt: time(field(rowValue(rows, 'timeContext'), 'lastMessageTime')) ?? time(field(identity, 'createdAt')),
    messages,
    turns: orderedTurns(turns),
  }
}

/** The parsers, one per tool: each reads that tool's raw session text into a `ParsedSession`. */
export class SessionFormats {
  static readonly dsh = parseDsh
  static readonly claude = parseClaude
  static readonly codex = parseCodex
  static readonly pi = parsePi
  static readonly opencode = parseOpencode
}
