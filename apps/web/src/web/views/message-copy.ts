import type { Quote } from '@maocode/threads/contracts'
import type { FileRef } from '../timeline.ts'

/**
 * What a message's Copy puts on the clipboard: its text, then the passages it quotes with the person's comments
 * (annotations), then its files as Markdown references. Copied as Markdown so a paste elsewhere keeps the structure --
 * the quotes as blockquotes, an image as `![name](uri)` and any other file as a link. The first image is also offered to
 * the clipboard as a picture (`copyRich`, where the browser allows it).
 */

export interface MessageCopyPayload {
  /** The Markdown the clipboard holds as its text. */
  readonly text: string
  /** The first image file's uri (an `artifact:` one), or `''` when the message has no image: what copyRich may put on the clipboard as a picture. */
  readonly imageUri: string
}

/** A quote's lines as one blockquote, its comment in the same block: what a chat app's Copy writes for a quoted reply. */
const quoteBlock = (quote: Quote): string =>
  [...quote.text.split('\n').map(line => `> ${line}`), ...(quote.comment === '' ? [] : ['>', `> Comment: ${quote.comment}`])].join('\n')

/** A file as a Markdown reference: an image is an image, anything else a link, both named by the file's own name. */
const fileRef = (file: FileRef): string => `${file.mediaType.startsWith('image/') ? '!' : ''}[${file.name === '' ? file.uri : file.name}](${file.uri})`

/** The Markdown and the image a message's Copy carries; empty `text` for a message with nothing to copy. */
export const messageCopyPayload = (input: {
  readonly text: string
  readonly files: ReadonlyArray<FileRef>
  readonly quotes: ReadonlyArray<Quote>
}): MessageCopyPayload => {
  const sections = [input.text.trimEnd(), ...input.quotes.map(quoteBlock), ...input.files.map(fileRef)].filter(section => section.trim() !== '')
  const image = input.files.find(file => file.mediaType.startsWith('image/'))
  return { text: sections.join('\n\n'), imageUri: image?.uri ?? '' }
}
