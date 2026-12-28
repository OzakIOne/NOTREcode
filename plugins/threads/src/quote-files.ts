import { type PartLike, type Quote, Quotes } from './quotes.ts'

type FilePart = PartLike & { readonly uri?: string }

/** Match only adjacent references so a separate upload of the same file stays in the message field. */
const split = <T extends FilePart>(parts: ReadonlyArray<T>) => {
  const drafts: Array<{ quote: Quote; files: T[] }> = []
  const remaining: T[] = []
  let adjacent = false
  for (const part of parts) {
    const quote = Quotes.of([part])[0]
    if (quote !== undefined) {
      adjacent = true
      drafts.push({ quote, files: [] })
      continue
    }
    const last = drafts.at(-1)
    if (adjacent && last && part._tag === 'AttachmentRef' && part.uri !== undefined && last.quote.fileUris?.[last.files.length] === part.uri)
      last.files.push(part)
    else {
      adjacent = false
      remaining.push(part)
    }
  }
  return { drafts, remaining }
}

/** Remove discards ordinary uploads. Both actions recover files whose quote never made it back to drafts. */
const queued = <T extends FilePart>(parts: ReadonlyArray<T>, restored: number | undefined, action: 'Edit' | 'Remove') => {
  const { drafts, remaining } = split(parts)
  const recovered = drafts.slice(restored ?? 0).flatMap(draft => draft.files)
  return action === 'Edit' ? [...remaining, ...recovered] : recovered
}

/**
 * The uploaded files that belong to a message's quotes. Apart from `Quotes`, which every page loads at its start: only
 * a change to the queue and the annotations plugin need this.
 */
export const QuoteFiles = { split, queued }
