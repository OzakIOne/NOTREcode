// Ported from apps/web/src/web/timeline.ts (this repository, MIT): the TUI and the web build the same rows from a thread.
import { ContextReminder } from '@maocode/agent-loop/context-reminder'
import {
  Interrupts,
  interruptPartKind,
  type Message as ThreadMessage,
  ModelChanges,
  modelChangePartKind,
  RemoteStalls,
  remoteStallPartKind,
} from '@maocode/threads/contracts'
import { Option, Schema } from 'effect'
import type { Style } from '../render/style.ts'
import { Text } from '../render/text.ts'
import { markdownLines, type Line, type Span } from './markdown.ts'
import type { Model } from './model.ts'
import { ApprovalAnswers } from './approval-answers.ts'
import type { Theme } from './theme.ts'
import type { FindRow } from './transcript-find.ts'
import type { DrawnRow, ViewportBlock } from './transcript-viewport.ts'

/** Where a tool call stands, from its result part or the live `agent.events` of the running turn. */
type ToolStatus = 'running' | 'approval' | 'done' | 'failed' | 'idle'

/** A steering message's delivery, from `agent.events` `SteerDelivery`: queued → delivered → applied. */
export interface SteerStatus {
  readonly state: 'queued' | 'delivered' | 'applied'
  readonly mode: 'next-step' | 'now'
}

export type Item =
  | {
      readonly _tag: 'User'
      readonly key: string
      readonly author: string | undefined
      readonly text: string
      readonly steer: SteerStatus | undefined
      /** Attached files, drawn as chips: name, type and size. */
      readonly files: ReadonlyArray<{ readonly name: string; readonly mediaType: string; readonly size: number | undefined }>
    }
  | { readonly _tag: 'Prose'; readonly key: string; readonly author: string | undefined; readonly text: string; readonly live: boolean }
  | {
      readonly _tag: 'Tool'
      readonly key: string
      readonly callId: string
      readonly tool: string
      readonly input: Schema.Json
      readonly result: { readonly output: Schema.Json; readonly isError: boolean } | undefined
      readonly status: ToolStatus
    }
  | { readonly _tag: 'Notice'; readonly key: string; readonly text: string }
  | {
      /** A turn that ended failed: the reason the run recorded, and the recovery hint it carries when it carries one. */
      readonly _tag: 'Failure'
      readonly key: string
      readonly reason: string
      readonly hint: string | undefined
    }

export interface LiveStep {
  readonly runId: string
  readonly step: number
  readonly text: string
  readonly calls: ReadonlyArray<{ readonly callId: string; readonly operationId: string; readonly input: Schema.Json }>
}

export const emptyLive: LiveStep = { runId: '', step: 0, text: '', calls: [] }

export interface TimelineInput {
  readonly messages: ReadonlyArray<ThreadMessage>
  readonly live: LiveStep
  readonly toolStatus: Readonly<Record<string, 'running' | 'approval' | 'done' | 'failed'>>
  /** The local participant: their messages carry no name. */
  readonly me: string
  readonly busy: boolean
  readonly steers: Readonly<Record<string, SteerStatus>>
  /**
   * Display names by participant id, from `participants.resolve` (at most 200 ids per call). Optional: without it the
   * timeline prints the ids it always printed, and passing it never changes a row whose name equals that id.
   */
  readonly names?: ReadonlyMap<string, string>
  /** The outcome of the run that ended last: a failed one is drawn as the transcript's own row. */
  readonly lastRun?: Model['lastRun'] | undefined
}

/** The loop stamps each step's message with `{ runId, step }` under this extension kind. */
const stepKind = 'agent.step'
const compactionKind = 'agent.compaction'
const StepStamp = Schema.Struct({ runId: Schema.String, step: Schema.Number })
const decodeStamp = Schema.decodeUnknownOption(StepStamp)

const stampOf = (message: ThreadMessage) => {
  for (const part of message.parts) if (part._tag === 'Extension' && part.kind === stepKind) return Option.getOrUndefined(decodeStamp(part.data))
  return undefined
}

const livePosted = (messages: ReadonlyArray<ThreadMessage>, live: LiveStep): boolean =>
  messages.some(message => {
    const stamp = stampOf(message)
    return stamp !== undefined && stamp.runId === live.runId && stamp.step === live.step
  })

const nameOf = (id: string, names: ReadonlyMap<string, string> | undefined): string => names?.get(id) ?? id.replace(/^agent:/u, '')

/** Every tool result the thread holds, by call id: what a call's row resolves its status from. */
type Results = ReadonlyMap<string, { readonly output: Schema.Json; readonly isError: boolean }>

const resultsOf = (messages: ReadonlyArray<ThreadMessage>): Results => {
  const results = new Map<string, { readonly output: Schema.Json; readonly isError: boolean }>()
  for (const message of messages)
    for (const part of message.parts) if (part._tag === 'ToolResult') results.set(part.callId, { output: part.output, isError: part.isError })
  return results
}

const statusOf = (input: TimelineInput, results: Results, callId: string): ToolStatus => {
  const result = results.get(callId)
  if (result !== undefined) return result.isError ? 'failed' : 'done'
  return input.toolStatus[callId] ?? (input.busy ? 'running' : 'idle')
}

/**
 * What separates a run's reason from the recovery hint it carries: `plugins/runs/src/run-control.ts` writes a failed
 * run's reason as `<Tag>: <message> — <hint>`, so `runs.get`, `mao runs show` and this row all name a next step.
 */
const hintSeparator = ' — '

/** A leading `<Tag>: ` on the reason: the error's own name, which is not what a reader acts on. */
const tagPrefix = /^[A-Z][A-Za-z0-9]*(?:\.[A-Z][A-Za-z0-9]*)*: /u

/**
 * A turn that ended failed, as the one row it leaves: the reason's first line without its error tag, and the hint under
 * it when the failure carried one. The rest of the reason is a detail (`runs.get` has it whole), never a transcript row.
 */
const failedTurnOf = (lastRun: Model['lastRun'] | undefined): Item | undefined => {
  if (lastRun === null || lastRun === undefined || lastRun.state !== 'failed') return undefined
  const [first = ''] = (lastRun.reason ?? '').split('\n')
  const line = first.trim()
  if (line === '') return undefined
  const cut = line.lastIndexOf(hintSeparator)
  const said = (cut < 0 ? line : line.slice(0, cut)).replace(tagPrefix, '').trim()
  const hint = cut < 0 ? '' : line.slice(cut + hintSeparator.length).trim()
  return { _tag: 'Failure', key: 'last-run', reason: said === '' ? line : said, hint: hint === '' ? undefined : hint }
}

/** The items the thread's own messages draw: everything the run has already posted. */
const postedItemsOf = (input: TimelineInput, results: Results): ReadonlyArray<Item> => {
  const items: Array<Item> = []
  /** The first answer's receipt, held until its turn ends (the next message a person sends, or the transcript's end), as the web draws it. */
  let receipt: Item | undefined
  const settle = () => {
    if (receipt !== undefined) items.push(receipt)
    receipt = undefined
  }
  for (const message of input.messages) {
    if (message.author.kind === 'human') {
      settle()
      const text = message.parts.flatMap(part => (part._tag === 'Text' ? [part.text] : [])).join('\n')
      const files = message.parts.flatMap(part =>
        part._tag === 'AttachmentRef' ? [{ name: part.name ?? part.uri, mediaType: part.mediaType, size: part.size }] : [],
      )
      const author = message.author.id === input.me ? undefined : message.author.id
      if (text.trim() !== '' || files.length > 0) items.push({ _tag: 'User', key: message.id, author, text, steer: input.steers[message.id], files })
      continue
    }
    const author = nameOf(message.author.id, input.names)
    // The loop's context reminder is for its agent: one quiet line, never its `<system-reminder>` text.
    const reminder = ContextReminder.lineFor(message.parts)
    if (reminder !== undefined) {
      items.push({ _tag: 'Notice', key: message.id, text: reminder })
      continue
    }
    message.parts.forEach((part, index) => {
      const key = `${message.id}:${index}`
      if (part._tag === 'Text' && part.text.trim() !== '') items.push({ _tag: 'Prose', key, author, text: part.text, live: false })
      if (part._tag === 'ToolCall')
        items.push({
          _tag: 'Tool',
          key,
          callId: part.callId,
          tool: part.tool,
          input: part.input,
          result: results.get(part.callId),
          status: statusOf(input, results, part.callId),
        })
      if (part._tag === 'Extension' && part.kind === compactionKind) items.push({ _tag: 'Notice', key, text: 'Context compacted' })
      if (part._tag === 'Extension' && part.kind === modelChangePartKind) {
        const change = ModelChanges.decode(part.data)
        const first = change === undefined ? undefined : ModelChanges.receipt(change)
        if (first !== undefined) receipt = { _tag: 'Notice', key: `${message.id}:receipt`, text: first }
        else if (change !== undefined) items.push({ _tag: 'Notice', key, text: ModelChanges.describe(change) })
      }
      if (part._tag === 'Extension' && part.kind === remoteStallPartKind) {
        const stall = RemoteStalls.decode(part.data)
        if (stall !== undefined) items.push({ _tag: 'Notice', key, text: RemoteStalls.describe(stall) })
      }
      if (part._tag === 'Extension' && part.kind === interruptPartKind) {
        const interrupt = Interrupts.decode(part.data)
        // The terminal is the surface this reader stops turns from: a stop from the page names the page.
        if (interrupt !== undefined)
          items.push({
            _tag: 'Notice',
            key,
            text: Interrupts.describe(interrupt, {
              me: input.me,
              channel: 'tui',
              nameOf: input.names === undefined ? undefined : id => input.names?.get(id) ?? id,
            }),
          })
      }
    })
  }
  settle()
  const failed = failedTurnOf(input.lastRun)
  if (failed !== undefined) items.push(failed)
  return items
}

/** The items the running step draws until its own message lands. */
const liveItemsOf = (input: TimelineInput, results: Results): ReadonlyArray<Item> => {
  const items: Array<Item> = []
  if (input.live.runId !== '' && !livePosted(input.messages, input.live)) {
    if (input.live.text !== '') items.push({ _tag: 'Prose', key: 'live', author: undefined, text: input.live.text, live: true })
    for (const call of input.live.calls)
      items.push({
        _tag: 'Tool',
        key: `live:${call.callId}`,
        callId: call.callId,
        tool: call.operationId,
        input: call.input,
        result: results.get(call.callId),
        status: statusOf(input, results, call.callId),
      })
  }
  return items
}

/**
 * The thread as items to draw: user messages, assistant prose, one row per tool call with its result folded in, and the
 * running step's streamed text and calls until its message is posted.
 */
export const timelineItems = (input: TimelineInput): ReadonlyArray<Item> => {
  const results = resultsOf(input.messages)
  return [...postedItemsOf(input, results), ...liveItemsOf(input, results)]
}

/** One drawn row: the spans of a markdown line, the item it belongs to, and whether it is part of the inline card. */
export interface TimelineRow extends Line {
  readonly item?: number
  /** A line of the inline card; `buttons` marks its `[a] approve  [r] reject …` line. */
  readonly card?: 'body' | 'buttons'
}

/** The transcript as the frame draws it: the rows, and the blocks a viewport anchors against. */
interface Transcript {
  readonly rows: ReadonlyArray<TimelineRow>
  readonly blocks: ReadonlyArray<ViewportBlock>
  /** The rows the error banner takes above the transcript; the viewport must not count them. */
  readonly banner: number
}

const json = (value: Schema.Json | undefined): string => {
  if (value === undefined) return ''
  try {
    return JSON.stringify(value, null, 2) ?? ''
  } catch {
    return String(value)
  }
}

/** A one-line summary of a tool input: its string fields as `key=value`, else compact JSON. */
const summarize = (input: Schema.Json): string => {
  if (input !== null && typeof input === 'object' && !Array.isArray(input)) {
    const fields = Object.entries(input)
      .filter(([, value]) => typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean')
      .map(([key, value]) => `${key}=${String(value).replace(/\s+/gu, ' ')}`)
    if (fields.length > 0) return fields.join(' ')
    if (Object.keys(input).length === 0) return ''
  }
  return JSON.stringify(input) ?? ''
}

const statusGlyph = (status: ToolStatus, theme: Theme): Span => {
  switch (status) {
    case 'running':
      return { text: '… running', style: theme.accent }
    case 'approval':
      return { text: '⏸ approval', style: theme.warn }
    case 'done':
      return { text: '✓', style: theme.ok }
    case 'failed':
      return { text: '✗ failed', style: theme.error }
    case 'idle':
      return { text: '·', style: theme.faint }
  }
}

const capLines = (text: string, width: number, max: number, style: Style, theme: Theme): ReadonlyArray<Line> => {
  const rows = text.split('\n').flatMap(row => Text.wrap(row, Math.max(1, width)))
  const shown = rows.slice(0, max).map(row => ({ spans: [{ text: `    ${row}`, style }] }))
  return rows.length > max ? [...shown, { spans: [{ text: `    … ${rows.length - max} more lines`, style: theme.faint }] }] : shown
}

/** One attached file as a chip: ` ▤ shot.png · image/png · 7 KB `. Images are not drawn in a terminal. */
const fileChip = (file: { readonly name: string; readonly mediaType: string; readonly size: number | undefined }) => {
  const size = file.size === undefined ? '' : file.size < 1024 ? ` · ${file.size} B` : ` · ${Math.round(file.size / 1024)} KB`
  return ` ▤ ${file.name} · ${file.mediaType}${size} `
}

interface PreviousRows {
  speaker: string
  answer: string
}

/** The rows one item draws at `width`, top first; `above` is whether anything was drawn before it. */
const itemRows = (
  item: Item,
  width: number,
  theme: Theme,
  selected: boolean,
  expanded: ReadonlyArray<string>,
  above: boolean,
  previous: PreviousRows,
): ReadonlyArray<Line> => {
  const mark = selected ? '›' : ' '
  const rows: Array<Line> = []
  switch (item._tag) {
    case 'User': {
      if (above) rows.push({ spans: [] })
      const steer = item.steer === undefined ? '' : ` · steer ${item.steer.mode} · ${item.steer.state}`
      rows.push({
        spans: [
          { text: `${mark}${item.author ?? 'you'}`, style: theme.user },
          { text: steer, style: theme.muted },
        ],
      })
      for (const file of item.files)
        rows.push({
          spans: [
            { text: '  ', style: theme.text },
            { text: fileChip(file), style: theme.codeLabel },
          ],
        })
      if (item.text !== '') for (const row of Text.wrap(item.text, Math.max(1, width - 3))) rows.push({ spans: [{ text: `  ${row}`, style: theme.text }] })
      previous.speaker = 'user'
      return rows
    }
    case 'Prose': {
      const speaker = item.author ?? 'agent'
      if (speaker !== previous.speaker) {
        if (above) rows.push({ spans: [] })
        rows.push({ spans: [{ text: `${mark}${speaker}`, style: theme.agent }] })
      }
      previous.speaker = speaker
      // A model with nothing reachable answers every turn with the same words (the offline fallback): the paragraph is
      // drawn once, and each repeat keeps one row so the timeline still selects and clicks it.
      if (item.text !== '' && !item.live && item.text === previous.answer) {
        rows.push({ spans: [{ text: `${mark}  ↳ the same answer as above`, style: theme.faint }] })
        return rows
      }
      previous.answer = item.text
      const body = markdownLines(item.text + (item.live ? '▍' : ''), Math.max(1, width - 3), theme)
      for (const line of body) rows.push({ spans: [{ text: '  ', style: theme.text }, ...line.spans], ...(line.fill === undefined ? {} : { fill: line.fill }) })
      return rows
    }
    case 'Tool': {
      const open = expanded.includes(item.callId)
      const glyph = statusGlyph(item.status, theme)
      const head = `${mark} ${open ? '▾' : '▸'} ${item.tool} `
      const room = Math.max(0, width - Text.width(head) - Text.width(glyph.text) - 2)
      rows.push({
        spans: [
          { text: head, style: theme.accent },
          { text: Text.fit(summarize(item.input), room), style: theme.muted },
          { text: ' ', style: theme.text },
          glyph,
        ],
      })
      if (open) {
        rows.push({ spans: [{ text: '    input', style: theme.faint }] })
        rows.push(...capLines(json(item.input), width - 4, 12, theme.text, theme))
        if (item.result !== undefined) {
          rows.push({ spans: [{ text: item.result.isError ? '    error' : '    output', style: item.result.isError ? theme.error : theme.faint }] })
          const output = typeof item.result.output === 'string' ? item.result.output : json(item.result.output)
          rows.push(...capLines(output, width - 4, 20, theme.text, theme))
        }
      }
      return rows
    }
    case 'Notice':
      // A notice wraps inside the pane like any other row: a failover's reason is longer than a narrow transcript.
      for (const row of Text.wrap(`── ${item.text} ──`, Math.max(1, width - 2))) rows.push({ spans: [{ text: `  ${row}`, style: theme.faint }] })
      return rows
    case 'Failure': {
      if (above) rows.push({ spans: [] })
      for (const [index, row] of Text.wrap(item.reason, Math.max(1, width - 5)).entries())
        rows.push({
          spans: [
            { text: index === 0 ? `${mark}✗ ` : '  ', style: theme.error },
            { text: row, style: theme.error },
          ],
        })
      if (item.hint !== undefined)
        for (const row of Text.wrap(`→ ${item.hint}`, Math.max(1, width - 6)))
          rows.push({
            spans: [
              { text: '    ', style: theme.text },
              { text: row, style: theme.faint },
            ],
          })
      return rows
    }
  }
  return rows
}

/** The inline card under the transcript: a parked approval first, else a review waiting for a decision. */
const cardRows = (model: Model, width: number, theme: Theme): ReadonlyArray<TimelineRow> => {
  const focused = model.focus === 'card'
  const title = (text: string): TimelineRow => ({
    spans: [{ text: ` ${text}`, style: { ...theme.card, ...theme.warn, bg: theme.card.bg } }],
    fill: theme.card,
    card: 'body',
  })
  const body = (text: string): ReadonlyArray<TimelineRow> =>
    Text.wrap(text, Math.max(1, width - 4)).map(row => ({ spans: [{ text: ` ${row}`, style: theme.card }], fill: theme.card, card: 'body' as const }))
  const keys = (text: string): TimelineRow => ({
    spans: [{ text: ` ${text}`, style: { ...theme.card, bold: focused } }],
    fill: theme.card,
    card: 'buttons',
  })
  if (model.question !== null)
    return [
      title('❓ Agent asks'),
      ...body(model.question.question),
      ...model.question.options.flatMap((option, index) => {
        const picked = model.questionPick.includes(option.label)
        const digit = index < 9 ? String(index + 1) : '·'
        const description = option.description === undefined ? '' : ` — ${option.description}`
        return body(`${picked ? '●' : '○'} [${digit}] ${option.label}${description}`)
      }),
      keys(focused ? '[1-9] pick  [enter] send  [tab] type  [esc] palette' : 'tab to answer · esc palette'),
    ]
  const answers = ApprovalAnswers.pending(model)
  // A wait its tool declares answers for (a question the agent asks) is answered with those, never approved.
  if (model.pending !== null && answers !== undefined)
    return [
      title('⏸ Waiting on you'),
      ...body(model.pending.reason),
      keys(
        focused
          ? [...answers.map(each => `[${each.key}] ${each.answer.label.toLowerCase()}`), '[esc] later'].join('  ')
          : `tab to answer · ${answers.map(each => `${each.key} ${each.answer.label.toLowerCase()}`).join(' · ')}`,
      ),
    ]
  if (model.pending !== null)
    return [title('⏸ Approval needed'), ...body(model.pending.reason), keys(focused ? '[a] approve  [r] reject  [esc] later' : 'tab to answer · a approve')]
  if (model.review !== null)
    return [
      title(`◆ Review: ${model.review.agent} · round ${model.review.round}`),
      ...body(`${model.review.files} files · ${model.review.comments} comments`),
      keys(focused ? '[a] accept  [c] request changes  [x] reject  [esc] later' : 'tab to decide'),
    ]
  return []
}

/** The keys a block answers to besides its own: a live call keeps its `callId` once its message is posted. */
const aliasesOf = (item: Item): ReadonlyArray<string> => (item._tag === 'Tool' && item.key.startsWith('live:') ? [item.callId] : [])

/** The rows the error banner takes above the transcript, at `width` columns. */
const bannerRows = (model: Model, width: number): number => (model.error === '' ? 0 : Text.wrap(`! ${model.error}`, Math.max(1, width - 1)).length)

/** What the timeline reads from a model, which is also what a posted half is valid for. */
const inputOf = (model: Model): TimelineInput => ({
  messages: model.messages,
  live: model.live,
  toolStatus: model.toolStatus,
  me: model.me,
  busy: model.run !== null,
  steers: model.steers,
  lastRun: model.lastRun,
})

/** One item as the frame draws it: the rows it wrapped to, and the block a viewport anchors against. */
interface DrawnItem {
  readonly lines: ReadonlyArray<TimelineRow>
  readonly block: ViewportBlock
}

/** Everything the thread's own messages draw at one width, and what the streaming tail continues from. */
interface Posted {
  /** The exact inputs the rest of this snapshot was built from, compared by identity. */
  readonly input: TimelineInput
  readonly width: number
  readonly theme: Theme
  readonly expanded: Model['timeline']['expanded']
  readonly focus: Model['focus']
  readonly selected: number | null
  readonly results: Results
  readonly items: ReadonlyArray<Item>
  readonly drawn: ReadonlyArray<DrawnItem>
  readonly rows: ReadonlyArray<TimelineRow>
  readonly blocks: ReadonlyArray<ViewportBlock>
  /** The speaker and answer the tail continues from, so the first live row draws its header like the row above it. */
  readonly previous: PreviousRows
}

/**
 * The last posted halves built, most recent first. A model is drawn with two themes (the one on screen and the default
 * the keys measure against) and a frame asks for both, so one entry would miss on every frame.
 */
const postedCache: Array<Posted> = []

const samePosted = (posted: Posted, model: Model, width: number, theme: Theme): boolean =>
  posted.input.messages === model.messages &&
  posted.input.toolStatus === model.toolStatus &&
  posted.input.steers === model.steers &&
  posted.input.me === model.me &&
  posted.input.busy === (model.run !== null) &&
  posted.input.lastRun === model.lastRun &&
  posted.width === width &&
  posted.theme === theme &&
  posted.expanded === model.timeline.expanded &&
  posted.focus === model.focus &&
  posted.selected === model.timeline.selected

/** One item's rows and its block, with the selection and the sentence the next item continues from applied. */
const drawnItem = (item: Item, index: number, model: Model, width: number, theme: Theme, above: boolean, previous: PreviousRows): DrawnItem => {
  const selected = model.focus === 'timeline' && model.timeline.selected === index
  const lines = itemRows(item, width, theme, selected, model.timeline.expanded, above, previous).map(line =>
    // A spacer row belongs to no item: it is never a click target and never takes the selection's style.
    line.spans.length === 0 ? line : { ...line, item: index },
  )
  const aliases = aliasesOf(item)
  return {
    lines,
    block: {
      itemKey: item.key,
      aliases,
      sourceOffset: 0,
      rows: lines.map((_, row) => ({ itemKey: item.key, sourceOffset: row, aliases, selectable: true })),
      selectable: true,
    },
  }
}

/**
 * The posted half of a transcript, built once per (thread, width, theme, selection) and reused while only the streaming
 * tail changes: a frame that drew one more delta used to wrap the whole history again for the rows it shows.
 */
const postedOf = (model: Model, width: number, theme: Theme): Posted => {
  const cached = postedCache.find(posted => samePosted(posted, model, width, theme))
  if (cached !== undefined) {
    // Move it to the front: the entry a frame keeps asking for is the one that stays.
    postedCache.splice(postedCache.indexOf(cached), 1)
    postedCache.unshift(cached)
    return cached
  }
  const input = inputOf(model)
  const results = resultsOf(model.messages)
  const items = postedItemsOf(input, results)
  const previous: PreviousRows = { speaker: '', answer: '' }
  const drawn: Array<DrawnItem> = []
  const rows: Array<TimelineRow> = []
  for (const [index, item] of items.entries()) {
    const built = drawnItem(item, index, model, width, theme, rows.length > 0, previous)
    drawn.push(built)
    rows.push(...built.lines)
  }
  const posted: Posted = {
    input,
    width,
    theme,
    expanded: model.timeline.expanded,
    focus: model.focus,
    selected: model.timeline.selected,
    results,
    items,
    drawn,
    rows,
    blocks: drawn.map(entry => entry.block),
    previous: { ...previous },
  }
  postedCache.unshift(posted)
  // Two entries: the theme the frame draws with and the default one the keys measure against.
  if (postedCache.length > 2) postedCache.length = 2
  return posted
}

/** The transcript last built, and the exact values it was built from, compared by identity. */
interface Drawn {
  readonly posted: Posted
  readonly live: Model['live']
  readonly questionPick: Model['questionPick']
  readonly question: Model['question']
  readonly pending: Model['pending']
  readonly approvalViews: Model['approvalViews']
  readonly review: Model['review']
  readonly error: string
  readonly transcript: Transcript
}

let drawn: Drawn | undefined

/**
 * The transcript at one width: every row, and one block per item carrying its stable key, so a reader's anchor survives
 * appends, folds and a rewrap. Pure and style-only in `theme`: the row count never depends on the colors.
 *
 * The last one is kept: a frame redraws for a keystroke or a mouse move that changed none of this, and rebuilding every
 * row for the ones on screen is what a long thread spent its frame on. `posted` is the cached half, so its identity is the
 * key of everything the thread's own messages decide.
 */
const transcriptOf = (model: Model, width: number, theme: Theme): Transcript => {
  const posted = postedOf(model, width, theme)
  if (
    drawn !== undefined &&
    drawn.posted === posted &&
    drawn.live === model.live &&
    drawn.questionPick === model.questionPick &&
    drawn.question === model.question &&
    drawn.pending === model.pending &&
    drawn.approvalViews === model.approvalViews &&
    drawn.review === model.review &&
    drawn.error === model.error
  )
    return drawn.transcript
  const input = inputOf(model)
  const rows: Array<TimelineRow> = [...posted.rows]
  const blocks: Array<ViewportBlock> = [...posted.blocks]
  const previous: PreviousRows = { ...posted.previous }
  for (const [offset, item] of liveItemsOf({ ...input, live: model.live }, posted.results).entries()) {
    const built = drawnItem(item, posted.items.length + offset, model, width, theme, rows.length > 0, previous)
    rows.push(...built.lines)
    blocks.push(built.block)
  }
  const card = cardRows(model, width, theme)
  if (card.length > 0) {
    // The blank row above the card belongs to the card's block, so the rows and the blocks stay one list.
    const block: ReadonlyArray<TimelineRow> = rows.length > 0 ? [{ spans: [] }, ...card] : card
    rows.push(...block)
    blocks.push({
      itemKey: 'card',
      aliases: [],
      sourceOffset: 0,
      rows: block.map((_, row) => ({ itemKey: 'card', sourceOffset: row, aliases: [], selectable: false })),
      selectable: false,
    })
  }
  const transcript: Transcript = { rows, blocks, banner: bannerRows(model, width) }
  drawn = {
    posted,
    live: model.live,
    questionPick: model.questionPick,
    question: model.question,
    pending: model.pending,
    approvalViews: model.approvalViews,
    review: model.review,
    error: model.error,
    transcript,
  }
  return transcript
}

/** Whether the card (a waiting approval, question or review) falls inside the window. */
const cardDrawn = (window: ReadonlyArray<DrawnRow>): boolean => window.some(row => row.itemKey === 'card')

/** The transcript the view, the keys and the mouse share: one thread's rows and the anchors a reader keeps. */
export class Timeline {
  /** The items of a thread, as a model holds it. */
  static readonly items = (model: Model): ReadonlyArray<Item> =>
    timelineItems({
      messages: model.messages,
      live: model.live,
      toolStatus: model.toolStatus,
      me: model.me,
      busy: model.run !== null,
      steers: model.steers,
      lastRun: model.lastRun,
    })

  /** Every row at one width, with one block per item carrying its stable key. */
  static readonly of = transcriptOf

  /**
   * The transcript a find query reads while it is open: the same rows with every loaded tool card open, so a payload the
   * frame folds is still a match, plus the call id each item's key belongs to — the card a picked match must open. The
   * frame keeps drawing the folds the reader chose: this projection is counted and walked, never drawn. It covers what is
   * loaded, never more history, and it is built only while a query is typed.
   */
  static readonly searchable = (model: Model, width: number, theme: Theme) => {
    const calls = new Map<string, string>()
    const expanded: Array<string> = []
    for (const item of Timeline.items(model))
      if (item._tag === 'Tool') {
        calls.set(item.key, item.callId)
        expanded.push(item.callId)
      }
    const transcript = transcriptOf({ ...model, timeline: { ...model.timeline, expanded } }, width, theme)
    return { rows: transcript.rows, blocks: transcript.blocks, calls }
  }

  /** Whether the card (a waiting approval, question or review) falls inside the window. */
  static readonly drawn = cardDrawn

  /**
   * The rows a query searches, in the order the frame draws them: each drawn line's own text, with the key and offset the
   * viewport anchors on, so a match is a place in the transcript and not a cell on one frame.
   */
  static readonly findable = (rows: ReadonlyArray<TimelineRow>, blocks: ReadonlyArray<ViewportBlock>): ReadonlyArray<FindRow> => {
    const drawn = blocks.flatMap(block => block.rows)
    return rows.map((line, index) => ({
      itemKey: drawn[index]?.itemKey ?? 'card',
      sourceOffset: drawn[index]?.sourceOffset ?? index,
      text: line.spans.map(span => span.text).join(''),
    }))
  }
}
