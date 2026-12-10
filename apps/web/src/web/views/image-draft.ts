import { Schema } from 'effect'
import { Attachments, maxPending, type Pending } from './attachments.ts'

export const DraftSelection = Schema.Struct({ value: Schema.String, start: Schema.Number, end: Schema.Number })
export const DraftCaret = Schema.Struct({ value: Schema.String, offset: Schema.Number })

const pattern = /(?<![\p{L}\p{N}_@])@Image[1-9]\d*(?![\p{L}\p{N}_])/gu
const tokens = (draft: string) => new Set([...draft.matchAll(pattern)].map(match => match[0]))
const withTrailingSpace = new RegExp(`${pattern.source} ?`, 'gu')

/** Keep labels stable when a lower-numbered image is removed. Only accepted files take a label. */
const add = (input: {
  readonly draft: string
  readonly pending: ReadonlyArray<Pending>
  readonly items: ReadonlyArray<Pending>
  readonly selection?: typeof DraftSelection.Type
}) => {
  const used = tokens(input.draft)
  for (const file of input.pending) if (file.imageRef !== undefined) used.add(file.imageRef)
  const refs: Array<string> = []
  let number = 1
  const items = input.items.slice(0, maxPending - input.pending.length).map(file => {
    if (!Attachments.isImage(file.mediaType)) return file
    while (used.has(`@Image${number}`)) number++
    const imageRef = `@Image${number++}`
    refs.push(imageRef)
    return { ...file, imageRef }
  })
  const pending = [...input.pending, ...items]
  if (refs.length === 0) return { pending, draft: input.draft, draftCaret: null }
  const selection = input.selection?.value === input.draft ? input.selection : undefined
  const before = input.draft.slice(0, selection?.start ?? input.draft.length)
  const after = input.draft.slice(selection?.end ?? input.draft.length)
  const spaceBefore = before !== '' && !/\s$/u.test(before) ? ' ' : ''
  const spaceAfter = after.startsWith(' ') ? '' : ' '
  const inserted = `${before}${spaceBefore}${refs.join(' ')}${spaceAfter}`
  const draft = inserted + after
  const offset = inserted.length + (spaceAfter === '' ? 1 : 0)
  return { pending: retain({ pending, draft }), draft, draftCaret: { value: draft, offset } }
}

const retain = (input: { readonly pending: ReadonlyArray<Pending>; readonly draft: string }) => {
  if (!input.pending.some(file => file.imageRef !== undefined)) return input.pending
  const kept = tokens(input.draft)
  return input.pending.every(file => file.imageRef === undefined || kept.has(file.imageRef))
    ? input.pending
    : input.pending.filter(file => file.imageRef === undefined || kept.has(file.imageRef))
}

const remove = (input: { readonly draft: string; readonly imageRef: string | undefined }) =>
  input.imageRef === undefined ? input.draft : input.draft.replace(withTrailingSpace, match => (match.trimEnd() === input.imageRef ? '' : match))

export const ImageDraft = { add, retain, remove, pattern }
