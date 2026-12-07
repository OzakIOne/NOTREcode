import { Result, Schema } from 'effect'

/**
 * A work file in the repository (plans/work/work-hierarchy.md §3): front matter with `work: workstream | phase | plan`,
 * an `id`, the one `workstream` every phase and plan belongs to, a plan's optional `phases` (zero, one or many) and an
 * optional `audience`, then a body whose checklist lines are its items, each ending with ` ^<id>` (Obsidian's block-id
 * syntax). Any file may hold items: a checklist needs no plan. A file without `work:` in its front matter is not a work
 * file; one with `work:` decodes through `FrontMatter` and `ChecklistLine` or is reported malformed, never guessed.
 */

/** 8 characters of lower-case Crockford base32 (no i, l, o, u): short enough to type, long enough not to collide. */
export const WorkId = Schema.String.check(Schema.isPattern(/^[0-9a-hjkmnp-tv-z]{8}$/u, { message: 'a work id is 8 characters of Crockford base32' }))
export type WorkId = typeof WorkId.Type

export const WorkKind = Schema.Literals(['workstream', 'phase', 'plan'])
type WorkKind = typeof WorkKind.Type

export const Audience = Schema.Literals(['user', 'internal'])
export type Audience = typeof Audience.Type

const Phases = Schema.Array(WorkId).check(Schema.isMaxLength(20))

/** Each kind's own keys: only a plan names phases, and only a workstream names no workstream. Unknown keys are refused. */
const FrontMatter = Schema.Union([
  Schema.Struct({ work: Schema.Literal('workstream'), id: WorkId, audience: Schema.optionalKey(Audience) }),
  Schema.Struct({ work: Schema.Literal('phase'), id: WorkId, workstream: WorkId, audience: Schema.optionalKey(Audience) }),
  Schema.Struct({ work: Schema.Literal('plan'), id: WorkId, workstream: WorkId, phases: Schema.optionalKey(Phases), audience: Schema.optionalKey(Audience) }),
])

/** The seven ask states (WH30): a machine writes up to `landed`; only a person writes the last two. */
export const AskState = Schema.Literals(['open', 'answered', 'decided', 'built', 'landed', 'closed-by-owner', 'declined'])
export type AskState = typeof AskState.Type

/** Who acts next: `stakeholder` means the clock is the person's, not the fleet's. */
export const AskOwner = Schema.Literals(['agent', 'person', 'stakeholder'])
export type AskOwner = typeof AskOwner.Type

/** A short commit id; `rev:` takes one or more, comma-separated and space-free. */
const RevId = Schema.String.check(Schema.isPattern(/^[0-9a-f]{7,40}$/u, { message: 'a revision is a short commit id' }))
const Seen = Schema.String.check(Schema.isPattern(/^#\d+$/u, { message: 'seen: is `#<message or annotation sequence>`' }))
const Answer = Schema.String.check(Schema.isPattern(/^(#\d+|a:[0-9a-z]+)$/u, { message: 'answer: is `#<message>` or `a:<annotation>`' }))

/**
 * One ask (WH30), beside the checklist item: the same line, carrying `state:` plus `seen:`, `answer:`, `rev:`,
 * `owner:`, `dupe:` and `reason:`. `claimed` is derived, not written: the state's evidence is missing, exactly like a
 * ticked box with no `Work-Done`.
 */
const AskLine = Schema.Struct({
  id: WorkId,
  text: Schema.Trimmed.check(Schema.isNonEmpty(), Schema.isMaxLength(500)),
  checked: Schema.Boolean,
  state: AskState,
  seen: Schema.NullOr(Seen),
  answer: Schema.NullOr(Answer),
  revs: Schema.Array(RevId),
  owner: Schema.NullOr(AskOwner),
  dupe: Schema.NullOr(WorkId),
  reason: Schema.NullOr(Schema.Trimmed.check(Schema.isNonEmpty(), Schema.isMaxLength(300))),
  /** 1-based line in the file. */
  line: Schema.Int,
  claimed: Schema.Boolean,
})
export type AskLine = typeof AskLine.Type

/** A state whose evidence is missing reads claimed, never as done (WH8's rule applied to asks). */
export const claimedOf = (ask: {
  readonly state: AskState
  readonly answer: string | null
  readonly revs: ReadonlyArray<string>
  readonly reason: string | null
}) => {
  if (ask.state === 'closed-by-owner') return ask.answer === null && ask.reason === null
  if (ask.state === 'answered' || ask.state === 'decided') return ask.answer === null
  if (ask.state === 'built' || ask.state === 'landed') return ask.revs.length === 0
  if (ask.state === 'declined') return ask.reason === null
  return false
}

/** One checklist line once its marks are split off: the text, the box, at most one ` ^id` and one ` #user`/` #internal`. */
const ChecklistLine = Schema.Struct({
  text: Schema.Trimmed.check(Schema.isNonEmpty(), Schema.isMaxLength(500)),
  checked: Schema.Boolean,
  ids: Schema.Array(WorkId).check(Schema.isMaxLength(1, { message: 'a checklist line carries at most one ^id' })),
  audiences: Schema.Array(Audience).check(Schema.isMaxLength(1, { message: 'a checklist line carries at most one #user or #internal' })),
})

export const WorkItem = Schema.Struct({
  /** Null until `workstream.ids` assigns one; an item without an id cannot be linked. */
  id: Schema.NullOr(WorkId),
  text: Schema.String,
  checked: Schema.Boolean,
  /** ` #user` / ` #internal` on the line; null inherits the file's audience. */
  audience: Schema.NullOr(Audience),
  /** 1-based line in the file. */
  line: Schema.Int,
})
export type WorkItem = typeof WorkItem.Type

export const WorkFile = Schema.Struct({
  path: Schema.String,
  kind: WorkKind,
  id: WorkId,
  /** The workstream it belongs to: its own id for a workstream file. */
  workstream: WorkId,
  /** The phases a plan sits in, sorted; empty for a plan in none and for other kinds. */
  phases: Schema.Array(WorkId),
  audience: Schema.NullOr(Audience),
  title: Schema.String,
  items: Schema.Array(WorkItem),
  /** The ask lines of the file; an ask is never counted as a checklist item. */
  asks: Schema.Array(AskLine),
})
export type WorkFile = typeof WorkFile.Type

interface MarkdownIssue {
  readonly line: number
  readonly message: string
}

type MarkdownRead =
  | { readonly _tag: 'NotWork' }
  | { readonly _tag: 'Work'; readonly file: WorkFile }
  | { readonly _tag: 'Malformed'; readonly path: string; readonly issues: ReadonlyArray<MarkdownIssue> }

const decodeOptions = { onExcessProperty: 'error', errors: 'all' } as const
const decodeFrontMatter = Schema.decodeUnknownResult(FrontMatter)
const decodeLine = Schema.decodeUnknownResult(ChecklistLine)
const decodeAsk = Schema.decodeUnknownResult(AskLine)

/** `phases: [a, b]`, `phases: a, b` or `phases: a`. */
const listOf = (value: string): ReadonlyArray<string> =>
  value
    .replace(/^\[|\]$/gu, '')
    .split(/[\s,]+/u)
    .filter(each => each.length > 0)

const frontMatterOf = (
  lines: ReadonlyArray<string>,
): { readonly fields: Record<string, string | ReadonlyArray<string>>; readonly bodyStart: number } | undefined => {
  if (lines[0]?.trim() !== '---') return undefined
  const end = lines.findIndex((line, index) => index > 0 && line.trim() === '---')
  if (end === -1) return undefined
  const fields: Record<string, string | ReadonlyArray<string>> = {}
  for (const line of lines.slice(1, end)) {
    const match = /^([A-Za-z][\w-]*):\s*(.*?)\s*(?:#.*)?$/u.exec(line)
    const key = match?.[1]
    const value = match?.[2] ?? ''
    if (key !== undefined) fields[key] = key === 'phases' ? listOf(value) : value
  }
  return { fields, bodyStart: end + 1 }
}

const checklistMark = /^\s*[-*+]\s+\[([ xX])\]\s+(.*)$/u

/** A token that is a known mark: `^id`, `#user`/`#internal`, or `key:value`. Only trailing ones are split off. */
const idMark = /^\^([0-9a-hjkmnp-tv-z]{8})$/u
const audienceMark = /^#(user|internal)$/u
const markToken = /^(state|seen|answer|rev|owner|dupe|reason):(.*)$/u

/** The line's trailing marks, from the end, in any order; `reason:"…"` keeps its spaces as one token. */
const splitTrailing = (
  raw: string,
  checked: boolean,
): Result.Result<{ readonly text: string; readonly popped: ReadonlyArray<string> }, MarkdownIssue> | undefined => {
  const words = (raw.match(/(?:reason:"[^"]*"|\S+)/gu) ?? []).filter(word => word.length > 0)
  const kept = [...words]
  const popped: Array<string> = []
  while (kept.length > 1) {
    const token = kept.at(-1) ?? ''
    if (token.startsWith('^') || audienceMark.test(token) || markToken.test(token)) {
      popped.unshift(token)
      kept.pop()
      continue
    }
    break
  }
  void checked
  return Result.succeed({ text: kept.join(' '), popped })
}

const failure = (line: number, message: string) => Result.fail({ line, message })

/** An ask line: the same checklist row carrying `state:`, decoded field by field so a bad value names its mark. */
const askOf = (input: {
  readonly line: number
  readonly text: string
  readonly checked: boolean
  readonly popped: ReadonlyArray<string>
}): Result.Result<AskLine, MarkdownIssue> => {
  const marks = new Map<string, Array<string>>()
  const ids: Array<string> = []
  for (const token of input.popped) {
    const match = markToken.exec(token)
    if (match === null) continue
    const key = match[1] ?? ''
    marks.set(key, [...(marks.get(key) ?? []), match[2] ?? ''])
  }
  for (const token of input.popped) {
    const id = idMark.exec(token)
    if (id !== null) ids.push(id[1] ?? '')
  }
  if (ids.length !== 1) return failure(input.line, `an ask carries exactly one ^id, found ${String(ids.length)}`)
  for (const [key, values] of marks) if (values.length > 1) return failure(input.line, `an ask carries one ${key}: mark, found ${String(values.length)}`)
  const state = marks.get('state')?.[0]
  if (state === undefined) return failure(input.line, 'an ask carries a state:')
  const reason = marks.get('reason')?.[0]
  if (reason !== undefined && !(reason.startsWith('"') && reason.endsWith('"') && reason.length >= 2))
    return failure(input.line, 'reason: is a quoted line, like reason:"folds into the Review redesign"')
  const dupe = marks.get('dupe')?.[0]
  const decoded = decodeAsk(
    {
      id: ids[0],
      text: input.text,
      checked: input.checked,
      state,
      seen: marks.get('seen')?.[0] ?? null,
      answer: marks.get('answer')?.[0] ?? null,
      revs: (marks.get('rev')?.[0] ?? '').split(',').filter(each => each.length > 0),
      owner: marks.get('owner')?.[0] ?? null,
      dupe: dupe === undefined || dupe.length === 0 ? null : dupe.replace(/^\^/u, '') === '' ? null : dupe.replace(/^\^/u, ''),
      reason: reason === undefined ? null : reason.slice(1, -1),
      line: input.line,
      claimed: false,
    },
    decodeOptions,
  )
  if (Result.isFailure(decoded)) return Result.fail({ line: input.line, message: decoded.failure.message })
  const ask = decoded.success
  return Result.succeed({ ...ask, claimed: claimedOf(ask) })
}

/** An item line once its marks are split off, or an ask line when one of them is `state:`. */
const lineOf = (
  raw: string,
  line: number,
): Result.Result<{ readonly _tag: 'Item'; readonly item: WorkItem } | { readonly _tag: 'Ask'; readonly ask: AskLine }, MarkdownIssue> | undefined => {
  const match = checklistMark.exec(raw)
  if (match === null) return undefined
  const body = match[2] ?? ''
  if (body.trim().length === 0 || body.split(/\s+/u).length === 1) {
    const single = decodeLine({ text: body.trim(), checked: match[1] !== ' ', ids: [], audiences: [] }, decodeOptions)
    if (Result.isFailure(single)) return Result.fail({ line, message: single.failure.message })
    return Result.succeed({ _tag: 'Item', item: { id: null, text: single.success.text, checked: single.success.checked, audience: null, line } })
  }
  const split = splitTrailing(body, match[1] !== ' ')
  if (split === undefined) return undefined
  if (Result.isFailure(split)) return Result.fail(split.failure)
  const { text, popped } = split.success
  const state = popped.some(token => markToken.exec(token)?.[1] === 'state')
  if (state) {
    const ask = askOf({ line, text, checked: match[1] !== ' ', popped })
    return Result.isFailure(ask) ? Result.fail(ask.failure) : Result.succeed({ _tag: 'Ask' as const, ask: ask.success })
  }
  const words = [...text.split(/\s+/u).filter(word => word.length > 0), ...popped.filter(token => token.startsWith('^') || audienceMark.test(token))]
  const ids = words.flatMap(word => (word.startsWith('^') ? [word.slice(1)] : []))
  const audiences = words.flatMap(word => {
    const audience = audienceMark.exec(word)
    return audience === null ? [] : [audience[1] ?? '']
  })
  const itemText = words.filter(word => !word.startsWith('^') && !audienceMark.test(word)).join(' ')
  const decoded = decodeLine({ text: itemText, checked: match[1] !== ' ', ids, audiences }, decodeOptions)
  if (Result.isFailure(decoded)) return Result.fail({ line, message: decoded.failure.message })
  return Result.succeed({
    _tag: 'Item',
    item: {
      id: decoded.success.ids[0] ?? null,
      text: decoded.success.text,
      checked: decoded.success.checked,
      audience: decoded.success.audiences[0] ?? null,
      line,
    },
  })
}

const read = (input: { readonly path: string; readonly text: string }): MarkdownRead => {
  const lines = input.text.split(/\r?\n/u)
  const front = frontMatterOf(lines)
  if (front === undefined || !('work' in front.fields)) return { _tag: 'NotWork' }
  const decoded = decodeFrontMatter(front.fields, decodeOptions)
  if (Result.isFailure(decoded)) return { _tag: 'Malformed', path: input.path, issues: [{ line: 1, message: decoded.failure.message }] }
  const meta = decoded.success
  const body = lines.slice(front.bodyStart)
  const issues: Array<MarkdownIssue> = []
  const items: Array<WorkItem> = []
  const asks: Array<AskLine> = []
  body.forEach((raw, index) => {
    const read = lineOf(raw, front.bodyStart + index + 1)
    if (read === undefined) return
    if (Result.isFailure(read)) issues.push(read.failure)
    else if (read.success._tag === 'Item') items.push(read.success.item)
    else asks.push(read.success.ask)
  })
  if (issues.length > 0) return { _tag: 'Malformed', path: input.path, issues }
  const heading = body.find(line => /^#\s+/u.test(line))
  return {
    _tag: 'Work',
    file: {
      path: input.path,
      kind: meta.work,
      id: meta.id,
      workstream: meta.work === 'workstream' ? meta.id : meta.workstream,
      phases: meta.work === 'plan' ? [...new Set(meta.phases ?? [])].sort() : [],
      audience: meta.audience ?? null,
      title: heading === undefined ? input.path : heading.replace(/^#\s+/u, '').trim(),
      items,
      asks,
    },
  }
}

/** The work file in `text`, or undefined when it is not one or is malformed (`read` says which). */
const parse = (input: { readonly path: string; readonly text: string }): WorkFile | undefined => {
  const result = read(input)
  return result._tag === 'Work' ? result.file : undefined
}

/** The ask's one markdown line, in the grammar's order; capture, close and merge write through it. */
const renderAsk = (ask: Pick<AskLine, 'id' | 'text' | 'checked' | 'state' | 'seen' | 'answer' | 'revs' | 'owner' | 'dupe' | 'reason'>): string => {
  const marks = [`^${ask.id}`, `state:${ask.state}`]
  if (ask.seen !== null) marks.push(`seen:${ask.seen}`)
  if (ask.answer !== null) marks.push(`answer:${ask.answer}`)
  if (ask.revs.length > 0) marks.push(`rev:${ask.revs.join(',')}`)
  if (ask.owner !== null) marks.push(`owner:${ask.owner}`)
  if (ask.dupe !== null) marks.push(`dupe:^${ask.dupe}`)
  if (ask.reason !== null) marks.push(`reason:"${ask.reason}"`)
  return `- [${ask.checked ? 'x' : ' '}] ${ask.text} ${marks.join(' ')}`
}

export const WorkstreamMarkdown = { read, parse, renderAsk }
