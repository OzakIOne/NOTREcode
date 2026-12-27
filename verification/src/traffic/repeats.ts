import { ContentHash } from '@notrecode/kernel/hash'
import { Effect, Option, Schema } from 'effect'

/**
 * What a page asks or receives more than once: the same call again, the same answer again, "not changed" answers, refused
 * calls and ids the socket already carried. It reads WebSocket messages as DevTools and a HAR export give them, and keeps
 * counts, sizes, times and operation names only.
 */

/** One WebSocket message of a page, in the order it crossed. */
export interface SocketMessage {
  readonly atMs: number
  readonly direction: 'sent' | 'received'
  readonly payload: string
}

const OperationRepeats = Schema.Struct({
  operation: Schema.String,
  calls: Schema.Number,
  /** Calls whose input this operation was already asked with in the same case. */
  sameCalls: Schema.Number,
  /** How many different inputs it was asked with: several small ones may fit one call. */
  inputs: Schema.Number,
  sentBytes: Schema.Number,
  receivedBytes: Schema.Number,
  /** Answers and stream elements equal to the one before for the same input, also one from before the case. */
  sameAnswers: Schema.Number,
  sameAnswerBytes: Schema.Number,
  notModified: Schema.Number,
  refused: Schema.Number,
  /** Summed time from asking to the first answer. */
  waitMs: Schema.Number,
  /** When each call left, from the start of the case. */
  askedAtMs: Schema.Array(Schema.Number),
})

/** One case's repeats; bytes are the messages' text before compression. */
export const TrafficRepeats = Schema.Struct({
  messagesSent: Schema.Number,
  messagesReceived: Schema.Number,
  sentBytes: Schema.Number,
  receivedBytes: Schema.Number,
  calls: Schema.Number,
  sameCalls: Schema.Number,
  sameAnswers: Schema.Number,
  sameAnswerBytes: Schema.Number,
  notModified: Schema.Number,
  refused: Schema.Number,
  /** Bytes of UUIDs the page's sockets had already carried. */
  repeatedIdBytes: Schema.Number,
  /** Bytes around the inputs and outputs: tags, call ids, cursors, etags. */
  envelopeBytes: Schema.Number,
  operations: Schema.Array(OperationRepeats),
})
export type TrafficRepeats = typeof TrafficRepeats.Type

const Wire = Schema.Struct({
  _tag: Schema.String,
  id: Schema.optionalKey(Schema.String),
  operation: Schema.optionalKey(Schema.String),
  input: Schema.optionalKey(Schema.Json),
  output: Schema.optionalKey(Schema.Json),
  calls: Schema.optionalKey(Schema.Array(Schema.Json)),
})
type Wire = typeof Wire.Type

const decodeText = Schema.decodeUnknownOption(Schema.fromJsonString(Wire))
const decodeWire = Schema.decodeUnknownOption(Wire)

const Har = Schema.Struct({
  log: Schema.Struct({
    entries: Schema.Array(
      Schema.Struct({
        _webSocketMessages: Schema.optionalKey(
          Schema.Array(Schema.Struct({ type: Schema.Literals(['send', 'receive']), time: Schema.Number, opcode: Schema.Number, data: Schema.String })),
        ),
      }),
    ),
  }),
})

const encoder = new TextEncoder()
const bytesOf = (text: string) => encoder.encode(text).byteLength
const jsonBytes = (value: Schema.Json | undefined) => (value === undefined ? 0 : bytesOf(JSON.stringify(value)))
const uuid = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gu

type Row = { -readonly [Key in keyof typeof OperationRepeats.Type]: (typeof OperationRepeats.Type)[Key] } & { askedAtMs: Array<number>; asked: Set<string> }

const newRow = (operation: string): Row => ({
  operation,
  calls: 0,
  sameCalls: 0,
  inputs: 0,
  sentBytes: 0,
  receivedBytes: 0,
  sameAnswers: 0,
  sameAnswerBytes: 0,
  notModified: 0,
  refused: 0,
  waitMs: 0,
  askedAtMs: [],
  asked: new Set(),
})

const newTotals = () => ({ messagesSent: 0, messagesReceived: 0, sentBytes: 0, receivedBytes: 0, repeatedIdBytes: 0, envelopeBytes: 0 })

/** Counts one page's messages; `take` closes a case, and what the page already holds stays known for the next one. */
const counter = () => {
  const open = new Map<string, { readonly operation: string; readonly key: string; readonly atMs: number; answered: boolean }>()
  const answers = new Map<string, string>()
  const ids = new Set<string>()
  let rows = new Map<string, Row>()
  let totals = newTotals()
  let startMs: number | undefined

  const rowOf = (operation: string) => {
    const row = rows.get(operation) ?? newRow(operation)
    rows.set(operation, row)
    return row
  }

  const asked = (call: Wire, atMs: number) => {
    if (call.id === undefined || call.operation === undefined) return
    const key = `${call.operation} ${ContentHash.long(JSON.stringify(call.input ?? null))}`
    open.set(call.id, { operation: call.operation, key, atMs, answered: false })
    const row = rowOf(call.operation)
    row.calls += 1
    if (row.asked.has(key)) row.sameCalls += 1
    row.asked.add(key)
    row.sentBytes += bytesOf(JSON.stringify(call))
    row.askedAtMs.push(Math.round(atMs - (startMs ?? atMs)))
  }

  const answered = (frame: Wire, bytes: number, atMs: number) => {
    const call = frame.id === undefined ? undefined : open.get(frame.id)
    if (call === undefined) return
    const row = rowOf(call.operation)
    row.receivedBytes += bytes
    if (!call.answered && frame._tag !== 'Following') {
      call.answered = true
      row.waitMs += Math.round(atMs - call.atMs)
    }
    if (frame._tag === 'NotModified') row.notModified += 1
    if (frame._tag === 'Failure') row.refused += 1
    if (frame._tag !== 'Result' && frame._tag !== 'Element') return
    const digest = ContentHash.long(JSON.stringify(frame.output ?? null))
    if (answers.get(call.key) === digest) {
      row.sameAnswers += 1
      row.sameAnswerBytes += bytes
    }
    answers.set(call.key, digest)
  }

  const add = (message: SocketMessage) => {
    startMs ??= message.atMs
    const sent = message.direction === 'sent'
    totals[sent ? 'messagesSent' : 'messagesReceived'] += 1
    for (const [id] of message.payload.matchAll(uuid)) {
      if (ids.has(id)) totals.repeatedIdBytes += id.length
      ids.add(id)
    }
    // JSON text holds no raw line break, so one message with several frames is one frame per line.
    for (const line of message.payload.split('\n')) {
      const frame = Option.getOrUndefined(decodeText(line))
      const bytes = bytesOf(line)
      totals[sent ? 'sentBytes' : 'receivedBytes'] += bytes
      if (frame === undefined) continue
      // A new socket numbers its calls from the start again.
      if (frame._tag === 'Hello') open.clear()
      const calls = (frame.calls ?? []).flatMap(call => Option.toArray(decodeWire(call)))
      totals.envelopeBytes += bytes - [frame, ...calls].reduce((sum, part) => sum + jsonBytes(part.input) + jsonBytes(part.output), 0)
      if (sent) for (const call of [frame, ...calls]) asked(call, message.atMs)
      else answered(frame, bytes, message.atMs)
    }
  }

  const take = (): TrafficRepeats => {
    const operations = [...rows.values()]
      .map(({ asked: inputs, ...row }) => ({ ...row, inputs: inputs.size }))
      .sort((left, right) => right.receivedBytes + right.sentBytes - (left.receivedBytes + left.sentBytes) || left.operation.localeCompare(right.operation))
    const sum = (key: 'calls' | 'sameCalls' | 'sameAnswers' | 'sameAnswerBytes' | 'notModified' | 'refused') =>
      operations.reduce((total, row) => total + row[key], 0)
    const report = {
      ...totals,
      calls: sum('calls'),
      sameCalls: sum('sameCalls'),
      sameAnswers: sum('sameAnswers'),
      sameAnswerBytes: sum('sameAnswerBytes'),
      notModified: sum('notModified'),
      refused: sum('refused'),
      operations,
    }
    rows = new Map()
    totals = newTotals()
    startMs = undefined

    return report
  }

  return { add, take }
}

/** Every socket message of a HAR export (Chrome's "Save all as HAR", or Playwright's with embedded content), oldest first. */
const messagesOfHar = (text: string) =>
  Schema.decodeUnknownEffect(Schema.fromJsonString(Har))(text).pipe(
    Effect.map(har =>
      har.log.entries
        .flatMap(entry => entry._webSocketMessages ?? [])
        .filter(message => message.opcode === 1)
        // Chrome writes seconds, Playwright milliseconds.
        .map((message): SocketMessage => ({
          atMs: message.time < 1e11 ? message.time * 1000 : message.time,
          direction: message.type === 'send' ? 'sent' : 'received',
          payload: message.data,
        }))
        .sort((left, right) => left.atMs - right.atMs),
    ),
  )

const render = (title: string, report: TrafficRepeats) =>
  [
    `### ${title}`,
    '',
    `${String(report.calls)} calls, ${String(report.sameCalls)} asked again with the same input; ${String(report.sameAnswers)} equal answers sent again (${String(report.sameAnswerBytes)} B); ${String(report.notModified)} not modified; ${String(report.refused)} refused.`,
    `Messages ${String(report.messagesSent)} sent (${String(report.sentBytes)} B), ${String(report.messagesReceived)} received (${String(report.receivedBytes)} B); repeated ids ${String(report.repeatedIdBytes)} B, envelopes ${String(report.envelopeBytes)} B. Bytes before compression.`,
    '',
    '| operation | calls | same input again | inputs | sent B | received B | equal answers (B) | not modified | refused | wait ms | asked at ms |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
    ...report.operations.map(
      row =>
        `| ${row.operation} | ${String(row.calls)} | ${String(row.sameCalls)} | ${String(row.inputs)} | ${String(row.sentBytes)} | ${String(row.receivedBytes)} | ${String(row.sameAnswers)} (${String(row.sameAnswerBytes)}) | ${String(row.notModified)} | ${String(row.refused)} | ${String(row.waitMs)} | ${row.askedAtMs.slice(0, 8).join(' ')}${row.askedAtMs.length > 8 ? ' …' : ''} |`,
    ),
  ].join('\n')

export class SocketRepeats {
  static readonly counter = counter
  static readonly messagesOfHar = messagesOfHar
  static readonly render = render
}
