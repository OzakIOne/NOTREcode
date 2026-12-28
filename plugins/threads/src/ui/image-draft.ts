import { Schema } from 'effect'
import { Attachments, maxPending, Pending } from '@notrecode/threads/web/attachments'

export const DraftSelection = Schema.Struct({ value: Schema.String, start: Schema.Number, end: Schema.Number })
export const DraftCaret = Schema.Struct({ value: Schema.String, offset: Schema.Number })
/**
 * A change the page made to the draft for the person (the tray's ×, a picture's name): the field takes it as one Undo step
 * while it holds `from`. `at` names the one stretch of `from` that changed, and where a caret standing in it goes.
 */
export const DraftEdit = Schema.Struct({
  from: Schema.String,
  value: Schema.String,
  at: Schema.optionalKey(Schema.Struct({ start: Schema.Number, end: Schema.Number, caret: Schema.Number })),
})
type DraftEdit = typeof DraftEdit.Type
/** One draft written while files are read: the stretch of the draft before it that it replaced, and whether a picture's name did. */
export const DraftStep = Schema.Struct({ value: Schema.String, start: Schema.Number, end: Schema.Number, named: Schema.Boolean })
type DraftStep = typeof DraftStep.Type
/** A stretch of the draft, empty where only a caret stood. */
interface Place {
  readonly start: number
  readonly end: number
}
/** A picture taken out of the draft, and its place among the files. */
export const RemovedImage = Schema.Struct({ file: Pending, index: Schema.Number })
type RemovedImage = typeof RemovedImage.Type

const pattern = /(?<![\p{L}\p{N}_@])@Image[1-9]\d*(?![\p{L}\p{N}_])/gu
const tokens = (draft: string) => new Set([...draft.matchAll(pattern)].map(match => match[0]))
const withTrailingSpace = new RegExp(`${pattern.source} ?`, 'gu')

/** Keep labels stable when a lower-numbered image is removed. Only accepted files take a label. */
const add = (input: {
  readonly draft: string
  readonly pending: ReadonlyArray<Pending>
  readonly items: ReadonlyArray<Pending>
  /** Where the names go, in place of what stands there; the draft's end when absent. */
  readonly place?: Place | undefined
}) => {
  const used = tokens(input.draft)
  for (const file of input.pending) if (file.imageRef !== undefined) used.add(file.imageRef)
  const refs: Array<string> = []
  let number = 1
  const items = input.items.slice(0, maxPending - input.pending.length).map(file => {
    if (!Attachments.isImage(file.mediaType)) return file
    // A picture that came back with the words that name it (a pasted message's `@Image1`) keeps that name: nothing
    // renumbers it, and no second token is written beside the one already in the draft.
    if (file.imageRef !== undefined && used.has(file.imageRef)) return file
    while (used.has(`@Image${number}`)) number++
    const imageRef = `@Image${number++}`
    refs.push(imageRef)
    return { ...file, imageRef }
  })
  const pending = [...input.pending, ...items]
  if (refs.length === 0) return { pending, draft: input.draft, edit: null }
  const { start, end } = input.place ?? { start: input.draft.length, end: input.draft.length }
  const before = input.draft.slice(0, start)
  const after = input.draft.slice(end)
  const spaceBefore = before !== '' && !/\s$/u.test(before) ? ' ' : ''
  const spaceAfter = after.startsWith(' ') ? '' : ' '
  const inserted = `${before}${spaceBefore}${refs.join(' ')}${spaceAfter}`
  const draft = inserted + after
  const caret = inserted.length + (spaceAfter === '' ? 1 : 0)
  return { pending: retain({ pending, draft }), draft, edit: { from: input.draft, value: draft, at: { start, end, caret } } }
}

/** The stretch of `from` that `to` replaced. Between equal letters it is a guess: `boook` may have gained any of its three. */
const changed = (from: string, to: string): Place => {
  const most = Math.min(from.length, to.length)
  let start = 0
  while (start < most && from[start] === to[start]) start++
  let kept = 0
  while (kept < most - start && from[from.length - 1 - kept] === to[to.length - 1 - kept]) kept++
  return { start, end: from.length - kept }
}

/** The drafts written since a read of files began, now that the draft reads `draft`. */
const trace = (trail: ReadonlyArray<DraftStep>, draft: string, named?: Place): ReadonlyArray<DraftStep> => {
  const last = trail.at(-1)
  if (last === undefined) return [{ value: draft, start: 0, end: 0, named: false }]
  return last.value === draft ? trail : [...trail, { value: draft, ...(named ?? changed(last.value, draft)), named: named !== undefined }]
}

/** Where `place` stands after one step; undefined once the words around it were deleted together. */
const carried = (place: Place, step: DraftStep, by: number): Place | undefined => {
  const caret = place.start === place.end
  // Words typed at the caret come after the picture pasted there; an earlier picture's name stays before it.
  if (caret && step.start === place.start && !step.named) return place
  if (step.end <= place.start) return { start: place.start + by, end: place.end + by }
  if (step.start >= place.end) return place
  // Selected words typed over are gone: the picture goes where they began.
  return !caret && step.start >= place.start ? { start: place.start, end: place.start } : undefined
}

/**
 * Where a place read from the field stands in the draft of now. A picture is read after its paste, and a person types on
 * meanwhile (2026-12-24: its name went to the end of what they typed).
 */
const placeNow = (trail: ReadonlyArray<DraftStep>, seen: typeof DraftSelection.Type | undefined): Place | undefined => {
  const from = seen === undefined ? -1 : trail.findLastIndex(step => step.value === seen.value)
  if (seen === undefined || from < 0) return undefined
  let place: Place | undefined = { start: seen.start, end: seen.end }
  for (let at = from + 1; at < trail.length && place !== undefined; at++) {
    const step = trail[at]
    const before = trail[at - 1]
    if (step !== undefined && before !== undefined) place = carried(place, step, step.value.length - before.value.length)
  }
  return place
}

/** The page's edits the field may not have drawn yet, `edit` the latest: each starts from the draft the one before it left. */
const chain = (edits: ReadonlyArray<DraftEdit> | null | undefined, edit: DraftEdit | null): ReadonlyArray<DraftEdit> | null =>
  edit === null ? null : edits?.at(-1)?.value === edit.from ? [...edits, edit] : [edit]

const retain = (input: { readonly pending: ReadonlyArray<Pending>; readonly draft: string }) => {
  if (!input.pending.some(file => file.imageRef !== undefined)) return input.pending
  const kept = tokens(input.draft)
  return input.pending.every(file => file.imageRef === undefined || kept.has(file.imageRef))
    ? input.pending
    : input.pending.filter(file => file.imageRef === undefined || kept.has(file.imageRef))
}

/** The pictures taken out so far, the latest last: no more than a draft can hold, since each keeps its bytes. */
const keepRemoved = (removed: ReadonlyArray<RemovedImage>, more: ReadonlyArray<RemovedImage>) =>
  more.length === 0 ? removed : [...removed, ...more].slice(-maxPending)

/**
 * The files after the draft became `draft`: a picture whose name left goes to `removed`, and one whose name came back
 * (Undo) returns from there to its place (owner 2026-12-19: a picture removed by mistake was gone for good).
 */
const follow = (input: { readonly pending: ReadonlyArray<Pending>; readonly removed: ReadonlyArray<RemovedImage>; readonly draft: string }) => {
  const kept = retain(input)
  const gone = kept === input.pending ? [] : input.pending.flatMap((file, index) => (kept.includes(file) ? [] : [{ file, index }]))
  if (input.removed.length === 0) return { pending: kept, removed: keepRemoved(input.removed, gone) }
  const held = new Set(kept.map(file => file.imageRef))
  const named = [...tokens(input.draft)].filter(token => !held.has(token))
  const back = named
    .flatMap(token => input.removed.findLast(entry => entry.file.imageRef === token) ?? [])
    .sort((a, b) => a.index - b.index)
    .slice(0, Math.max(0, maxPending - kept.length))
  if (back.length === 0) return { pending: kept, removed: keepRemoved(input.removed, gone) }
  const pending = [...kept]
  for (const entry of back) pending.splice(entry.index, 0, entry.file)
  return {
    pending,
    removed: keepRemoved(
      input.removed.filter(entry => !back.includes(entry)),
      gone,
    ),
  }
}

const remove = (input: { readonly draft: string; readonly imageRef: string | undefined }) =>
  input.imageRef === undefined ? input.draft : input.draft.replace(withTrailingSpace, match => (match.trimEnd() === input.imageRef ? '' : match))

/** The tray's ×: the file leaves with every mention of it, and a picture waits in `removed` for Undo. */
const drop = (input: {
  readonly draft: string
  readonly pending: ReadonlyArray<Pending>
  readonly removed: ReadonlyArray<RemovedImage>
  readonly index: number
}) => {
  const file = input.pending[input.index]
  const draft = remove({ draft: input.draft, imageRef: file?.imageRef })
  return {
    draft,
    pending: input.pending.filter((_, at) => at !== input.index),
    removed: keepRemoved(input.removed, file?.imageRef === undefined ? [] : [{ file, index: input.index }]),
    edit: draft === input.draft ? null : { from: input.draft, value: draft },
  }
}

/** Gives each picture whose `@ImageN` is in `used` the next free number, in its words too, and adds its names to `used`. */
const renumbered = (used: Set<string>, text: string, files: ReadonlyArray<Pending>) => {
  const renames = new Map<string, string>()
  let number = 1
  const items = files.map(file => {
    if (file.imageRef === undefined || !used.has(file.imageRef)) {
      if (file.imageRef !== undefined) used.add(file.imageRef)
      return file
    }
    while (used.has(`@Image${number}`)) number++
    const imageRef = `@Image${number++}`
    used.add(imageRef)
    renames.set(file.imageRef, imageRef)
    return { ...file, imageRef }
  })
  return { items, text: renames.size === 0 ? text : text.replace(pattern, token => renames.get(token) ?? token) }
}

/** Several drafts as one, in order, each picture still named by its own words. None is left out, whatever their number. */
const join = (parts: ReadonlyArray<{ readonly text: string; readonly items: ReadonlyArray<Pending> }>) => {
  const used = new Set<string>()
  const joined = parts.map(part => renumbered(used, part.text, part.items))
  return {
    draft: joined
      .map(part => part.text)
      .filter(text => text.trim() !== '')
      .join('\n'),
    pending: joined.flatMap(part => part.items),
  }
}

/**
 * A queued message taken back to edit (owner 2026-12-12: an edited queued message came back as plain words, its picture
 * gone): its words join the draft and its files the pending ones. A picture whose `@ImageN` the draft already uses takes
 * the next free number, renamed in its words too, so each name still points at one picture.
 */
const restore = (input: {
  readonly draft: string
  readonly pending: ReadonlyArray<Pending>
  readonly text: string
  readonly items: ReadonlyArray<Pending>
}) => {
  const used = tokens(input.draft)
  for (const file of input.pending) if (file.imageRef !== undefined) used.add(file.imageRef)
  const { items, text } = renumbered(used, input.text, input.items.slice(0, maxPending - input.pending.length))
  const draft = text === '' ? input.draft : input.draft.trim() === '' ? text : `${input.draft.trimEnd()}\n\n${text}`
  return { draft, pending: [...input.pending, ...items] }
}

export const ImageDraft = { add, trace, placeNow, chain, retain, follow, remove, drop, restore, join, pattern }
