import type { Message, MessagePart, messagesList } from './contracts.ts'
import type { UiContribution } from '@notrecode/runtime-contracts/ui-contribution'
import { MailTexts } from './mail-text.ts'
import { quotePartKind } from './quotes.ts'
import { ToolNames } from './tool-names.ts'
import { reasoningPartKind, turnTriggerPartKind } from './turn-triggers.ts'

/** How much of a tool call's input or result the text view keeps. */
const toolBytes = 240

/**
 * How much of one string a tool payload keeps where a row draws from it before anyone opens it: a card
 * (`timeline.card:<tool>`), a result whose call is on another page, a live delta. Everything else such a view reads (a
 * picture's reference, a path, an exit code) is far under it and stays.
 */
const bodyBytes = 2_000

/**
 * How much of one string a closed row keeps: it draws one line of its call, its result, its thought or its trigger, and
 * reads the message again once opened. 240 bytes are more than a line of the widest timeline holds.
 */
const lineBytes = 240

/** How much of one string a part keeps whose view draws one line per report (`SlotItem.brief`), headings skipped. */
const briefBytes = 500

const encoder = new TextEncoder()
const decoder = new TextDecoder()

/** Cut on a code-point boundary: a character the byte cut split in half decodes to U+FFFD, which is dropped. */
const clip = (text: string) => {
  const bytes = encoder.encode(text)
  if (bytes.length <= toolBytes) return text
  return `${decoder.decode(bytes.subarray(0, toolBytes - 3)).replace(/\uFFFD$/u, '')}…`
}

/** The mark that ends a cut string, 3 bytes in UTF-8. */
const ellipsis = '…'
const ellipsisBytes = 3

/**
 * The start of `text` in at most `limit` bytes, on a code-point boundary, and the bytes that left out; undefined when it
 * fits. The answer fits its own limit, so a page of a paired server, cut there and viewed again here, is not cut twice.
 */
const cutBytes = (text: string, limit: number) => {
  // A string never has more UTF-16 units than bytes, and at most three bytes per unit.
  if (text.length * 3 <= limit) return undefined
  const bytes = encoder.encode(text)
  if (bytes.length <= limit) return undefined
  const kept = decoder.decode(bytes.subarray(0, limit - ellipsisBytes)).replace(/\uFFFD$/u, '')
  return { text: `${kept}${ellipsis}`, dropped: bytes.length - encoder.encode(kept).length }
}

type ToolJson = Extract<Message['parts'][number], { readonly _tag: 'ToolCall' }>['input']

/** A payload as a compact view answers it, with the bytes it left out (`0` when it is whole). */
type CutPayload = {
  readonly value: ToolJson
  readonly dropped: number
}

const cutValue = (value: ToolJson, limit: number): CutPayload => {
  if (typeof value === 'string') {
    const cut = value.startsWith('data:') ? undefined : cutBytes(value, limit)
    return cut === undefined ? { value, dropped: 0 } : { value: cut.text, dropped: cut.dropped }
  }
  if (Array.isArray(value)) {
    const clipped = value.map(each => cutValue(each, limit))
    return { value: clipped.map(each => each.value), dropped: clipped.reduce((total, each) => total + each.dropped, 0) }
  }
  if (typeof value !== 'object' || value === null) return { value, dropped: 0 }
  let dropped = 0
  const cutEntries = Object.entries(value).map(([key, each]) => {
    const clipped = cutValue(each, limit)
    dropped += clipped.dropped
    return [key, clipped.value] as const
  })

  return { value: Object.fromEntries(cutEntries), dropped }
}

/** What a part left out in all: a page another installation already cut keeps the count it came with. */
const droppedOf = (part: { readonly dropped?: number }, more: number) => ({ dropped: (part.dropped ?? 0) + more })

/**
 * One part with each string of its payload cut to `limit`, saying how much it left out. `dropped` is written by the page
 * view alone: no stored part and no other view ever carries it.
 */
const cutPart = (part: MessagePart, limit: number): MessagePart => {
  if (part._tag === 'ToolCall') {
    const clipped = cutValue(part.input, limit)
    return clipped.dropped === 0 ? part : { ...part, input: clipped.value, ...droppedOf(part, clipped.dropped) }
  }
  if (part._tag === 'ToolResult') {
    const clipped = cutValue(part.output, limit)
    return clipped.dropped === 0 ? part : { ...part, output: clipped.value, ...droppedOf(part, clipped.dropped) }
  }
  if (part._tag === 'Extension') {
    const clipped = cutValue(part.data, limit)
    return clipped.dropped === 0 ? part : { ...part, data: clipped.value, ...droppedOf(part, clipped.dropped) }
  }
  // A text with other words for some readers is short, and what it left out would tell them how long the hidden one is.
  if (part._tag === 'Text' && part.redacted === undefined) {
    const cut = cutBytes(part.text, limit)
    return cut === undefined ? part : { ...part, text: cut.text, ...droppedOf(part, cut.dropped) }
  }
  return part
}

/** What the page's plugins draw before a row is opened, read once per answer from `ui.contributions`. */
interface Folds {
  /** Tools whose row carries a card under it (`timeline.card:<tool>`), always drawn from the call and its result. */
  readonly carded: ReadonlySet<string>
  /** Extension kinds whose view draws one line per report (`SlotItem.brief`), standing for the message's text. */
  readonly brief: ReadonlySet<string>
}

const cardSlot = 'timeline.card:'
const partSlot = 'timeline.part:'

const foldsOf = (entries: ReadonlyArray<UiContribution>): Folds => {
  const items = entries.flatMap(entry => (entry._tag === 'SlotItem' ? [entry] : []))
  const parts = items.filter(item => item.slot.startsWith(partSlot))
  // One view that reads the whole part keeps it whole for every other on that slot.
  const whole = new Set(parts.flatMap(item => (item.brief === true ? [] : [item.slot])))
  return {
    carded: new Set(items.flatMap(item => (item.slot.startsWith(cardSlot) ? [item.slot.slice(cardSlot.length)] : []))),
    brief: new Set(parts.flatMap(item => (whole.has(item.slot) ? [] : [item.slot.slice(partSlot.length)]))),
  }
}

/** Parts the timeline itself draws as one closed row: a step's reasoning and what started a turn. */
const rowKinds: ReadonlySet<string> = new Set([reasoningPartKind, turnTriggerPartKind])

const flat = (value: ToolJson) => clip(typeof value === 'string' ? value : JSON.stringify(value))

/**
 * A message as a reader catching up on the thread needs it: its text, quotes and attachments whole, a tool call's input
 * and a result clipped to one line, and the other extensions (reasoning, step stamps, markers) left out. A page of 500
 * messages of an agent's work weighed 1.3 MB in full, too much for an agent reading back what it did; a message left with
 * no part is left out.
 */
const text = (message: Message): Message | null => {
  const parts = message.parts.flatMap((part): Message['parts'] => {
    if (part._tag === 'ToolCall') return [{ ...part, input: flat(part.input) }]
    if (part._tag === 'ToolResult') return [{ ...part, output: flat(part.output) }]
    if (part._tag === 'Extension') return part.kind === quotePartKind ? [part] : []
    return [part]
  })
  return parts.length === 0 ? null : { ...message, parts }
}

/** One page of `messages.list`: the messages it carries and the cursor the next one starts at. */
type MessagePage = typeof messagesList.output.Type

/**
 * A mail with only the first `MailTexts.fold` lines of its body, its head and its last line kept so it still parses as the same
 * mail, and how many lines the whole body has. Null for a text that is no mail, or one short enough to be drawn whole.
 */
const foldedMail = (text: string, parts: Message['parts']): { readonly text: string; readonly lines: number } | null => {
  const envelope = MailTexts.envelopeOf(parts, text)
  const mail = envelope ?? MailTexts.parse(text)
  if (mail === null) return null
  const lines = mail.body.split('\n')
  if (lines.length <= MailTexts.fold) return null
  // A relayed reply ends with its body; a mail's body follows its head and a blank line.
  const start = envelope?.headerLength ?? (mail.id === null ? text.length - mail.body.length : text.indexOf('\n\n') + 2)
  return { text: `${text.slice(0, start)}${lines.slice(0, MailTexts.fold).join('\n')}${text.slice(start + mail.body.length)}`, lines: lines.length }
}

/**
 * Another agent's mail as its closed card draws it: its head, its first `MailTexts.fold` lines and the line that ends it,
 * so it still reads as a mail. A mail that folds nothing, or saves less than `briefBytes`, stays whole.
 */
const foldMail = (part: MessagePart, parts: Message['parts']): MessagePart => {
  if (part._tag !== 'Text' || part.audience !== undefined || part.redacted !== undefined) return part
  const folded = foldedMail(part.text, parts)
  if (folded === null) return part
  const dropped = encoder.encode(part.text).length - encoder.encode(folded.text).length
  return dropped < briefBytes ? part : { ...part, text: folded.text, lines: folded.lines, ...droppedOf(part, dropped) }
}

/**
 * A page of messages as the timeline draws it before any row is opened: a closed row keeps one line of its payload, a
 * folded mail its first lines, and each cut part says how much it left out (`dropped`). A tab reads that one message
 * again when the person opens the row. What is drawn whole stays whole: what a person wrote, an agent's own answers, a
 * card's call and result (up to `bodyBytes`), and the whole of a call nobody answered yet: a person may be asked to
 * approve it, and must read what it does to its end.
 *
 * A result is stored after the message that called its tool, so the page names its tool; one whose call is on an earlier
 * page keeps `bodyBytes`, since a card may draw it.
 */
const page = (messages: ReadonlyArray<Message>, folds: Folds): ReadonlyArray<Message> => {
  const toolOf = new Map<string, string>()
  const answered = new Set<string>()
  for (const message of messages)
    for (const part of message.parts) {
      if (part._tag === 'ToolCall') toolOf.set(part.callId, ToolNames.kernel(part.tool))
      if (part._tag === 'ToolResult') answered.add(part.callId)
    }
  const payloadBytes = (callId: string) => {
    const tool = toolOf.get(callId)
    return tool === undefined || folds.carded.has(tool) ? bodyBytes : lineBytes
  }

  return messages.map(message => {
    const human = message.author.kind === 'human'
    const reports = message.parts.some(part => part._tag === 'Extension' && folds.brief.has(part.kind))
    return {
      ...message,
      parts: message.parts.map(part => {
        if (part._tag === 'ToolCall' && !answered.has(part.callId)) return part
        if (part._tag === 'ToolCall' || part._tag === 'ToolResult') return cutPart(part, payloadBytes(part.callId))
        if (part._tag === 'Extension') return rowKinds.has(part.kind) ? cutPart(part, lineBytes) : folds.brief.has(part.kind) ? cutPart(part, briefBytes) : part
        if (part._tag !== 'Text' || human) return part
        // The brief view stands for the message: its text is not drawn at all.
        return reports ? cutPart(part, lineBytes) : foldMail(part, message.parts)
      }),
    }
  })
}

/** One message as it arrives on a page already open: only a tool payload string over `bodyBytes` is cut. */
const arriving = (message: Message): Message => ({
  ...message,
  parts: message.parts.map(part => (part._tag === 'ToolCall' || part._tag === 'ToolResult' ? cutPart(part, bodyBytes) : part)),
})

/**
 * A message as a reader that only asks "did the thread change, and how" needs it: who wrote it, when, and the kinds of
 * its extension parts. No text, no tool payload and no extension data: the timeline beside it already carries those.
 */
const outline = (message: Message): Message => ({
  ...message,
  parts: message.parts.flatMap((part): Message['parts'] => (part._tag === 'Extension' ? [{ ...part, data: null }] : [])),
})

/** Characters a drawn line holds at a desktop's reading width; a phone wraps earlier, so a page fills more of it. */
const lineWidth = 110

/** Lines a person's message draws before it folds behind "Show all". */
const foldedLines = 12

/** The lines a message's own words draw, its author's line included; 0 when it has none, such as a tool call. */
const drawnLines = (message: Message): number => {
  let lines = 0
  for (const part of message.parts)
    if (part._tag === 'Text' && part.text.trim() !== '') for (const line of part.text.split('\n')) lines += 1 + Math.floor(line.length / lineWidth)
  if (lines === 0) return 0
  return 1 + (message.author.kind === 'human' ? Math.min(lines, foldedLines) : lines)
}

/** How many of `messages`, nearest first, one side of a jump keeps: until `lines` are drawn or `bytes` are used. */
const filled = (messages: ReadonlyArray<Message>, bound: { readonly lines: number; readonly bytes: number }): number => {
  let lines = 0
  let bytes = 0
  let folding = false
  for (const [index, message] of messages.entries()) {
    if (lines >= bound.lines) return index
    if (bound.bytes !== Number.POSITIVE_INFINITY) bytes += encoder.encode(JSON.stringify(message)).length
    if (index > 0 && bytes > bound.bytes) return index
    const drawn = drawnLines(message)
    // Tool calls in a row are one row of the timeline, however many there are.
    lines += drawn > 0 ? drawn : folding ? 0 : 1
    folding = drawn === 0
  }
  return messages.length
}

/** How much of one text the short view keeps, in characters: past the 200 a line shows, so a redaction still sees whole keys. */
export const briefText = 2_000
/** The blank space the short view drops before a text: the four characters the statement gives `ltrim`. */
const leadingBlank = /^[ \t\r\n]+/u

/** The first `briefText` characters, counted as SQLite's `substr` counts them: a character is never cut in half. */
const briefCut = (value: string) =>
  Array.from(value.replace(leadingBlank, '').slice(0, 2 * briefText))
    .slice(0, briefText)
    .join('')

const briefData = (data: ToolJson): ToolJson =>
  typeof data === 'object' && data !== null && 'runId' in data && typeof data.runId === 'string' ? { runId: data.runId } : null

/**
 * A message as a reader that counts what happened needs it: who wrote it and when, the start of each text, which tools
 * were called without what they were given, and the run that stamped it. Results and attachments are left out. SQLite
 * cuts its rows the same way before they leave the statement (`briefParts` in `store.ts`), so this finds nothing left to
 * cut there; it is for the implementations that answer whole messages (a paired server's, a shared thread's).
 */
const brief = (message: Message): Message => ({
  ...message,
  parts: message.parts.flatMap((part): Message['parts'] => {
    if (part._tag === 'Text') return [{ ...part, text: briefCut(part.text) }]
    if (part._tag === 'ToolCall') return [{ _tag: 'ToolCall', callId: part.callId, tool: part.tool, input: null }]
    if (part._tag === 'Extension') return [{ ...part, data: briefData(part.data) }]
    return []
  }),
})

/** Who wrote a message and when. The statement leaves the parts out too; this is for the implementations that answer whole messages. */
const authors = (message: Message): Message => ({ ...message, parts: [] })

export class MessageViews {
  static readonly text = text
  static readonly brief = brief
  /** The views `messages.list` cuts one message at a time, by the name a caller gives; null for a message a view leaves out. */
  static readonly byName = { full: (message: Message): Message | null => message, text, brief, authors }

  /**
   * `page` cut to `maxBytes`: it always keeps one message, and the last one kept is where the reader continues, so a
   * thread read in bounded pages holds nothing twice and skips nothing.
   */
  static readonly bounded = (page: MessagePage, maxBytes: number): MessagePage => {
    let used = 0
    let kept = 0
    for (const message of page.messages) {
      const bytes = encoder.encode(JSON.stringify(message)).length
      if (kept > 0 && used + bytes > maxBytes) break
      used += bytes
      kept += 1
    }
    if (kept === page.messages.length) return page
    const messages = page.messages.slice(0, kept)
    return { ...page, messages, next: messages.at(-1)?.seq ?? page.next }
  }

  /**
   * The page around one message, cut from both ends to what a reader who jumps there needs: enough on each side to fill
   * the screen and some more, never the message itself. An agent's work folds into few rows, so a fixed number of
   * messages was one time a tenth of a screen and another time ten of them.
   */
  static readonly around = (
    page: MessagePage,
    {
      around,
      lines = Number.POSITIVE_INFINITY,
      maxBytes = Number.POSITIVE_INFINITY,
    }: { readonly around: string | number; readonly lines?: number; readonly maxBytes?: number },
  ): MessagePage => {
    const at =
      typeof around === 'number'
        ? Math.max(
            0,
            page.messages.findLastIndex(message => message.seq <= around),
          )
        : page.messages.findIndex(message => message.id === around)
    if (at === -1 || (lines === Number.POSITIVE_INFINITY && maxBytes === Number.POSITIVE_INFINITY)) return page
    const bound = { lines, bytes: maxBytes / 2 }
    const before = page.messages.slice(0, at).toReversed()
    // Nearest first, so the message before a heavy one is kept; the first of a side may be over the bound by itself.
    const from = at - filled(before, bound)
    const until = at + filled(page.messages.slice(at), bound)
    const messages = page.messages.slice(from, until)
    return { ...page, messages, next: until === page.messages.length ? page.next : (messages.at(-1)?.seq ?? page.next) }
  }
  static readonly folds = foldsOf
  static readonly page = page
  static readonly arriving = arriving
  static readonly outline = outline
}
