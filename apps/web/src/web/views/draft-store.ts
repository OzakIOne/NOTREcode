import { Option, Schema } from 'effect'
import { Pending } from './attachments.ts'
import { ImageDraft } from './image-draft.ts'

/**
 * A thread's unsent draft and attached files, kept in this browser (DSH: a draft survives a thread switch and a reload).
 * One entry per thread, `new` for the New thread page; an empty draft removes its entry. A browser that refuses
 * storage, or runs out of it, keeps the draft for this page only; files that do not fit are dropped before the text.
 */

const prefix = 'maocode.draft.'

const Saved = Schema.Struct({ draft: Schema.String, pending: Schema.Array(Pending) })
type Saved = typeof Saved.Type

const decode = Schema.decodeUnknownOption(Schema.fromJsonString(Saved))
const encode = Schema.encodeSync(Schema.fromJsonString(Saved))

const keyOf = (threadId: string) => `${prefix}${threadId === '' ? 'new' : threadId}`

/** The draft a thread left in this browser, or `null`. */
export const readDraft = (threadId: string): Saved | null => {
  try {
    const text = globalThis.localStorage?.getItem(keyOf(threadId)) ?? null
    return text === null ? null : Option.getOrNull(decode(text))
  } catch {
    return null
  }
}

/** Keeps `saved` for `threadId`, or forgets it when it holds nothing. */
const writeDraft = (threadId: string, saved: Saved) => {
  const key = keyOf(threadId)
  try {
    if (saved.draft === '' && saved.pending.length === 0) {
      globalThis.localStorage?.removeItem(key)
      return
    }
    globalThis.localStorage?.setItem(key, encode(saved))
  } catch {
    // Over the browser's quota: the text alone still fits.
    try {
      const draft = saved.pending.reduce((text, file) => ImageDraft.remove({ draft: text, imageRef: file.imageRef }), saved.draft)
      globalThis.localStorage?.setItem(key, encode({ draft, pending: [] }))
    } catch {
      // Storage refused outright: the draft lives as long as this page.
    }
  }
}

/** What each thread last wrote, so a draw that changed nothing writes nothing. */
const written = new Map<string, Saved>()

/**
 * Keeps a thread's draft as a draw shows it: the view calls this on every draw, and only a draft or a file list that
 * changed since the last write reaches storage. The first draw of a thread only remembers what it found.
 */
export const keepDraft = (threadId: string, draft: string, pending: Saved['pending']) => {
  const last = written.get(threadId)
  if (last !== undefined && last.draft === draft && last.pending === pending) return
  written.set(threadId, { draft, pending })
  if (last === undefined) return
  writeDraft(threadId, { draft, pending })
}
