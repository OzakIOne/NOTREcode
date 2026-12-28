import { Duration, Effect, Option, Schema } from 'effect'
import { MessagePart, type MessageFindHit, type MessageFindKind, type messagesFind, type ThreadsStorageFailure } from './contracts.ts'
import { FindText } from './find-text.ts'
import type { ThreadsStore } from './store.ts'
import { shownText } from './tool-content-redaction.ts'
import { toolPartsOf, walkStoredParts } from './tool-output-search.ts'

const DecodeParts = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Array(MessagePart)))

/** The words a message's stored parts show a reader: its `Text` parts joined with ' ', each through `shownText`. */
const shownWords = (parts: string): string =>
  Option.match(DecodeParts(parts), {
    onNone: () => '',
    onSome: list =>
      list
        .filter((part): part is Extract<MessagePart, { readonly _tag: 'Text' }> => part._tag === 'Text')
        .map(shownText)
        .join(' '),
  })

/** The words a message's stored parts hold: its `Text` parts' own `text`, joined with ' '. */
const storedWords = (parts: string): string =>
  Option.match(DecodeParts(parts), {
    onNone: () => '',
    onSome: list =>
      list
        .filter((part): part is Extract<MessagePart, { readonly _tag: 'Text' }> => part._tag === 'Text')
        .map(part => part.text)
        .join(' '),
  })

interface FindRow {
  readonly text: string | null
  readonly parts?: string | null | undefined
  /** The stored parts of a background command, for an owner: searched in full, where a reader sees `redacted` only. */
  readonly original?: string | null | undefined
}

const textOfRow = (row: FindRow): string | undefined => {
  if (row.original !== undefined && row.original !== null) return storedWords(row.original)
  return row.parts !== undefined && row.parts !== null ? shownWords(row.parts) : (row.text ?? undefined)
}

/** What one question of `messages.find` may read: the defaults the contract promises; tests may lower them. */
interface MessageFindBounds {
  /** Text messages one statement reads. Default 500. */
  readonly textPage?: number
  /** Text messages walked at most, newest first. Default 10,000. */
  readonly maxTextMessages?: number
  /** Occurrences the answer holds at most, the message that passes it whole. Default 500. */
  readonly maxOccurrences?: number
  /** Bytes of tool-bearing message parts read at most. Default 30 MB. */
  readonly toolBytes?: number
  /** Milliseconds the tool walk may take. Default 500. */
  readonly toolTimeMs?: number
  /** Bytes of message parts one tool statement reads. Default 100 kB, so no statement holds the server long. */
  readonly toolBatch?: number
  /** Message sizes one tool page asks for. Default 100. */
  readonly toolPage?: number
}

const defaults: Required<MessageFindBounds> = {
  textPage: 500,
  maxTextMessages: 10_000,
  maxOccurrences: 500,
  toolBytes: 30_000_000,
  toolTimeMs: 500,
  toolBatch: 100_000,
  toolPage: 100,
}

/** The pattern SQLite answers an ASCII needle with: literal wildcards escaped, `%` around it. */
const likePattern = (needle: string) => `%${needle.replace(/[\\%_]/g, match => `\\${match}`)}%`

const isAscii = (needle: string) => /^\p{ASCII}*$/u.test(needle)

interface Found {
  readonly hits: Array<MessageFindHit>
  /** The oldest seq searched when the walk stopped early: older messages remain. */
  readonly stop: number | undefined
}

/**
 * Messages' own text, newest first by seq, each matching message counted once. `author` kinds split people from
 * everything else. A statement reads `textPage` text messages at a time and the walk gives way between statements.
 */
const findText = Effect.fn('messages find text')(function* (input: {
  readonly store: ThreadsStore
  readonly thread: string
  readonly needle: string
  readonly user: boolean
  readonly agent: boolean
  readonly above: number | undefined
  readonly below: number | undefined
  readonly page: number
  readonly maxTextMessages: number
  readonly maxOccurrences: number
  readonly asRedacted: boolean
}): Effect.fn.Return<Found, ThreadsStorageFailure> {
  const hits: Array<MessageFindHit> = []
  const pattern = isAscii(input.needle) ? likePattern(input.needle) : undefined
  let cursor = input.below
  let scanned = 0
  let found = 0
  let stop: number | undefined
  const pageOf = (below: number | undefined, limit: number) =>
    input.store.findMessages({
      thread: input.thread,
      below,
      above: input.above,
      ...(pattern === undefined ? {} : { pattern }),
      ...(input.asRedacted ? { asRedacted: true } : {}),
      limit,
    })
  const hasOlder = (below: number) => Effect.map(pageOf(below, 1), rows => rows.length > 0)
  while (scanned < input.maxTextMessages) {
    const limit = Math.min(input.page, input.maxTextMessages - scanned)
    const page = yield* pageOf(cursor, limit)
    if (page.length === 0) break
    let last: number | undefined
    let ended = false
    for (const [index, row] of page.entries()) {
      scanned += 1
      last = row.seq
      const text = textOfRow(row)
      const author = row.author
      if (text !== undefined && author !== null) {
        const count = FindText.occurrences(text, input.needle).length
        if (count > 0) {
          const kind: MessageFindKind = author === 'human' ? 'user' : 'agent'
          if (kind === 'user' ? input.user : input.agent) {
            hits.push({ id: row.id, seq: row.seq, callId: '', count })
            found += count
            if (found >= input.maxOccurrences) {
              const more = index < page.length - 1 || (page.length === limit && (yield* hasOlder(row.seq)))
              stop = more ? row.seq : undefined
              ended = true
              break
            }
          }
        }
      }
    }
    if (ended) break
    if (scanned >= input.maxTextMessages) {
      if (last !== undefined && page.length === limit && (yield* hasOlder(last))) stop = last
      break
    }
    if (page.length < limit) break
    cursor = last
    yield* Effect.yieldNow
  }

  return { hits, stop }
})

/** Tool calls and results, newest first: one hit per call or result that holds the needle, whole message at a time. */
const findTools = Effect.fn('messages find tools')(function* (input: {
  readonly store: ThreadsStore
  readonly thread: string
  readonly needle: string
  readonly above: number | undefined
  readonly below: number | undefined
  readonly bounds: Required<MessageFindBounds>
}): Effect.fn.Return<Found, ThreadsStorageFailure> {
  const hits: Array<MessageFindHit> = []
  let found = 0
  // The stored JSON holds every word a call's text holds; only the space between a tool's name and its input is added.
  const pieces = input.needle.split(' ')
  const walked = yield* walkStoredParts({
    store: input.store,
    thread: input.thread,
    before: input.below,
    after: input.above,
    bytes: input.bounds.toolBytes,
    time: Duration.millis(input.bounds.toolTimeMs),
    page: input.bounds.toolPage,
    batch: input.bounds.toolBatch,
    visit: row => {
      if (!row.parts.includes('"ToolCall"') && !row.parts.includes('"ToolResult"')) return false
      const stored = row.parts.toLowerCase()
      if (!pieces.every(piece => stored.includes(piece))) return false
      let held = false
      for (const part of toolPartsOf(row.parts)) {
        const count = FindText.occurrences(FindText.ofTool(part), input.needle).length
        if (count === 0) continue
        hits.push({ id: row.id, seq: row.seq, callId: part.callId, count })
        found += count
        held = true
      }

      return held && found >= input.bounds.maxOccurrences
    },
  })

  return { hits, stop: walked.stoppedAt }
})

const empty: Found = { hits: [], stop: undefined }

/** Text and tool hits merged newest first, trimmed to what both searched, and ended whole at `maxOccurrences`. */
const assemble = (input: {
  readonly text: Found | undefined
  readonly tools: Found | undefined
  readonly maxOccurrences: number
  readonly newest: number
  readonly toolsHidden: boolean
}): typeof messagesFind.output.Type => {
  const stops = [input.text?.stop, input.tools?.stop].filter((stop): stop is number => stop !== undefined)
  let searchedTo: number | null = stops.length === 0 ? null : Math.max(...stops)
  const all = [...(input.text?.hits ?? []), ...(input.tools?.hits ?? [])].filter(hit => searchedTo === null || hit.seq >= searchedTo)
  const ordered = all.toSorted((left, right) => right.seq - left.seq)
  const found: Array<MessageFindHit> = []
  let total = 0
  let at = 0
  while (at < ordered.length) {
    const seq = ordered[at]?.seq
    if (seq === undefined) break
    let end = at
    let groupTotal = 0
    while (end < ordered.length) {
      const hit = ordered[end]
      if (hit === undefined || hit.seq !== seq) break
      found.push(hit)
      groupTotal += hit.count
      end += 1
    }
    total += groupTotal
    if (total >= input.maxOccurrences) {
      // Whole message included: the answer stops here. Older hits found or not, the next slice goes on below `seq`.
      if (end < ordered.length) searchedTo = searchedTo === null ? seq : Math.max(searchedTo, seq)
      break
    }
    at = end
  }

  return { found, searchedTo, newest: input.newest, toolsHidden: input.toolsHidden }
}

/** Finds any part of a word in a thread's messages without loading the thread. */
export class MessageFind {
  static readonly run = Effect.fn('messages find')(function* (input: {
    readonly store: ThreadsStore
    readonly input: typeof messagesFind.input.Type
    readonly bounds?: MessageFindBounds | undefined
  }): Effect.fn.Return<typeof messagesFind.output.Type, ThreadsStorageFailure> {
    const bounds: Required<MessageFindBounds> = {
      textPage: input.bounds?.textPage ?? defaults.textPage,
      maxTextMessages: input.bounds?.maxTextMessages ?? defaults.maxTextMessages,
      maxOccurrences: input.bounds?.maxOccurrences ?? defaults.maxOccurrences,
      toolBytes: input.bounds?.toolBytes ?? defaults.toolBytes,
      toolTimeMs: input.bounds?.toolTimeMs ?? defaults.toolTimeMs,
      toolBatch: input.bounds?.toolBatch ?? defaults.toolBatch,
      toolPage: input.bounds?.toolPage ?? defaults.toolPage,
    }
    const thread = input.input.thread
    const newest = (yield* input.store.messageCounts([thread])).get(thread)?.lastSeq ?? 0
    const needle = input.input.query.trim().toLowerCase()
    if (needle === '') return { found: [], newest, searchedTo: null, toolsHidden: false }
    const kinds = input.input.kinds
    const user = kinds.includes('user')
    const agent = kinds.includes('agent')
    const tools = kinds.includes('tools')
    const text =
      user || agent
        ? yield* findText({
            store: input.store,
            thread,
            needle,
            user,
            agent,
            above: input.input.after,
            below: input.input.before,
            page: bounds.textPage,
            maxTextMessages: bounds.maxTextMessages,
            maxOccurrences: bounds.maxOccurrences,
            asRedacted: input.input.asRedacted === true,
          })
        : empty
    const toolHits = tools
      ? yield* findTools({
          store: input.store,
          thread,
          needle,
          above: input.input.after,
          below: input.input.before,
          bounds,
        })
      : empty

    return assemble({ text, tools: toolHits, maxOccurrences: bounds.maxOccurrences, newest, toolsHidden: false })
  })
}
