import { Clock, Duration, Effect, Option, Schema } from 'effect'
import { MessagePart, type ThreadSearchOutput } from './contracts.ts'
import { FoundText } from './found-text.ts'
import type { ThreadsStore } from './store.ts'

/**
 * What one search reads of a thread's tool calls at most, newest first. No index holds them: they are most of what the
 * server stores. A statement hands over `batch` bytes, or one larger message, so other work waits a few milliseconds. The
 * longest real thread (108 MB, 2026-12-25) fits; numbers in verification/bench/thread-search.
 */
const bounds = { page: 100, batch: 250_000, bytes: 150_000_000, time: Duration.seconds(2) }

/** A long text without one space is data (a picture, an archive), and short words turn up in it by chance. */
const dataCharacters = 2_000

/** A search's own calls hold every word it was asked for: found, they would only say that somebody searched. */
const searchCall = /threads[._]search"/u
const searchTool = /threads[._]search$/u

type ToolPart = Extract<MessagePart, { readonly _tag: 'ToolCall' | 'ToolResult' }>

const decodeParts = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Array(MessagePart)))

const isToolPart = (part: MessagePart): part is ToolPart => part._tag === 'ToolCall' || part._tag === 'ToolResult'

export const toolPartsOf = (parts: string): ReadonlyArray<ToolPart> =>
  Option.match(decodeParts(parts), { onNone: () => [], onSome: decoded => decoded.filter(isToolPart) })

const isList = (value: Schema.Json): value is Schema.JsonArray => Array.isArray(value)

/** The words of a payload: its texts and numbers, each apart from the next, without data. */
const wordsIn = (value: Schema.Json): string => {
  if (typeof value === 'string') return value.length > dataCharacters && !/\s/u.test(value) ? '' : value
  if (isList(value)) return value.map(wordsIn).join(' ')
  if (typeof value === 'object' && value !== null) return Object.values(value).map(wordsIn).join(' ')
  return value === null ? '' : String(value)
}

const textOf = (part: ToolPart): string => (part._tag === 'ToolCall' ? `${part.tool} ${wordsIn(part.input)}` : wordsIn(part.output))

interface Match {
  readonly seq: number
  readonly index: number
  readonly callId: string
  readonly held: ReadonlyArray<string>
}

/** Messages in the order given, in runs of `batch` bytes at most; one larger than that stands alone. */
const batchesOf = (sizes: ReadonlyArray<{ readonly seq: number; readonly bytes: number }>, batch: number) => {
  const batches: Array<{ readonly seqs: Array<number>; bytes: number }> = []
  for (const { seq, bytes } of sizes) {
    const open = batches.at(-1)
    if (open === undefined || open.bytes + bytes > batch) batches.push({ seqs: [seq], bytes })
    else {
      open.seqs.push(seq)
      open.bytes += bytes
    }
  }

  return batches
}

interface StoredMessageParts {
  readonly id: string
  readonly seq: number
  readonly at: number
  readonly parts: string
}

/**
 * Walks a thread's stored messages newest first, a page of sizes at a time and a batch of parts at a time, giving way
 * between batches. Stops before a batch when the byte or time budget is spent, an earlier batch already read, and
 * reports `stoppedAt` as the oldest seq read: `before` goes on from there. `visit` returning true ends the walk after
 * that message, `stoppedAt` its seq.
 */
export const walkStoredParts = Effect.fn('threads search tool output')(function* (input: {
  readonly store: ThreadsStore
  readonly thread: string
  readonly bytes: number
  readonly time: Duration.Duration
  readonly page?: number
  readonly batch?: number
  readonly before?: number | undefined
  readonly after?: number | undefined
  readonly visit: (row: StoredMessageParts) => boolean
}) {
  const pageSize = input.page ?? bounds.page
  const batchSize = input.batch ?? bounds.batch
  const until = (yield* Clock.currentTimeMillis) + Duration.toMillis(input.time)
  let read = 0
  let bytes = 0
  let lastRead: number | undefined
  let cursor = input.before
  while (true) {
    const sizes = yield* input.store.messageSizes({
      thread: input.thread,
      before: cursor,
      limit: pageSize,
      ...(input.after === undefined ? {} : { among: { after: input.after, upto: Number.MAX_SAFE_INTEGER } }),
    })
    const batches = batchesOf(sizes, batchSize)
    for (const [batchIndex, batch] of batches.entries()) {
      if (lastRead !== undefined && (bytes + batch.bytes > input.bytes || (yield* Clock.currentTimeMillis) >= until))
        return { read, bytes, stoppedAt: lastRead }
      yield* Effect.yieldNow
      const rows = yield* input.store.storedParts({ thread: input.thread, seqs: batch.seqs })
      for (const [rowIndex, row] of rows.entries()) {
        if (!input.visit(row)) continue
        if (rowIndex < rows.length - 1 || batchIndex < batches.length - 1) return { read, bytes, stoppedAt: row.seq }
        if (sizes.length < pageSize) return { read, bytes, stoppedAt: undefined }
        const older = yield* input.store.messageSizes({
          thread: input.thread,
          before: row.seq,
          limit: 1,
          ...(input.after === undefined ? {} : { among: { after: input.after, upto: Number.MAX_SAFE_INTEGER } }),
        })
        return { read, bytes, stoppedAt: older.length > 0 ? row.seq : undefined }
      }
      read += rows.length
      bytes += batch.bytes
      lastRead = batch.seqs.at(-1)
    }
    if (sizes.length < pageSize) return { read, bytes, stoppedAt: undefined }
    cursor = lastRead
  }
})

const walk = Effect.fn('threads search tool output')(function* (input: {
  readonly store: ThreadsStore
  readonly thread: string
  readonly words: ReadonlyArray<string>
  readonly bytes: number | undefined
}) {
  const matches: Array<Match> = []
  const searches = new Set<string>()
  const walked = yield* walkStoredParts({
    store: input.store,
    thread: input.thread,
    bytes: input.bytes ?? bounds.bytes,
    time: bounds.time,
    visit: ({ seq, parts }) => {
      const lower = parts.toLowerCase()
      // Most messages end here, before their JSON is read.
      if (!lower.includes('"_tag":"tool') || !(input.words.some(word => lower.includes(word)) || searchCall.test(lower))) return false
      for (const [index, part] of toolPartsOf(parts).entries()) {
        if (part._tag === 'ToolCall' && searchTool.test(part.tool)) searches.add(part.callId)
        const text = textOf(part).toLowerCase()
        const held = input.words.filter(word => text.includes(word))
        if (held.length > 0) matches.push({ seq, index, callId: part.callId, held })
      }

      return false
    },
  })

  return { matches, searches, read: walked.read, stoppedAt: walked.stoppedAt }
})

/**
 * The best matches first: each weighs its words by how few matches hold them, the newer of two equal ones leads. Matches
 * that hold the same words weigh the same, so only the few sets of words are sorted: 70,000 matches held the server 70 ms.
 */
const rank = (input: { readonly matches: ReadonlyArray<Match>; readonly read: number; readonly limit: number }) => {
  const sets = new Map<string, { readonly held: ReadonlyArray<string>; readonly newest: Array<Match>; count: number }>()
  for (const match of input.matches) {
    const key = match.held.join(' ')
    const set = sets.get(key) ?? { held: match.held, newest: [], count: 0 }
    if (set.count === 0) sets.set(key, set)
    set.count++
    if (set.newest.length < input.limit) set.newest.push(match)
  }
  const heldBy = new Map<string, number>()
  for (const { held, count } of sets.values()) for (const word of held) heldBy.set(word, (heldBy.get(word) ?? 0) + count)
  const weight = (held: ReadonlyArray<string>) => held.reduce((sum, word) => sum + Math.log(1 + input.read / (heldBy.get(word) ?? 1)), 0)
  const best = [...sets.values()]
    .map(set => ({ newest: set.newest, weight: weight(set.held) }))
    .toSorted((left, right) => right.weight - left.weight)
    .flatMap(({ newest }) => newest)
    .slice(0, input.limit)

  return { best, heldBy }
}

/**
 * The tool calls and results of one thread that hold the words, best first: a match weighs its words by how few matches
 * hold them. `stoppedAt` is the oldest message read when a bound ended the search before the thread's start.
 */
const run = Effect.fn('threads search tool calls')(function* (input: {
  readonly store: ThreadsStore
  readonly thread: string
  readonly words: ReadonlyArray<string>
  readonly limit: number
  /** Bytes read at most, when not the default. */
  readonly bytes: number | undefined
}) {
  const { matches, searches, read, stoppedAt } = yield* walk(input)
  const kept = matches.filter(match => !searches.has(match.callId))
  yield* Effect.yieldNow
  const { best, heldBy } = rank({ matches: kept, read, limit: input.limit })
  const outputs: Array<ThreadSearchOutput> = []
  for (const { seq, index } of best) {
    const [row] = yield* input.store.storedParts({ thread: input.thread, seqs: [seq] })
    const part = row === undefined ? undefined : toolPartsOf(row.parts)[index]
    if (row === undefined || part === undefined) continue
    const found = { id: row.id, seq, at: row.at, snippet: FoundText.snippet({ text: textOf(part), words: input.words, heldBy }) }
    outputs.push(part._tag === 'ToolCall' ? { ...found, kind: 'call', tool: part.tool } : { ...found, kind: 'result' })
    yield* Effect.yieldNow
  }

  return { outputs, matches: kept.length, stoppedAt }
})

export const ToolOutputSearch = { run }
