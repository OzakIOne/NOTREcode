import { Effect, Schema } from 'effect'
import { attachmentReads } from '@notrecode/web-plugin/attachment-reads'
import type { KernelClient } from '@notrecode/web-plugin/client'
import { saveData } from '@notrecode/web-plugin/download'

/**
 * What an image's right-click menu runs (DSH's Copy image / Download / Show in Finder, owner round 12): loaded with the
 * first pick, so the page's entry carries neither the canvas conversion nor the reveal operation's schema.
 */

class ImageActionFailed extends Schema.TaggedError<ImageActionFailed>()('ImageActionFailed', {
  message: Schema.String,
  hint: Schema.String,
}) {}

const attempt = <A>(what: string, run: () => Promise<A>) =>
  Effect.tryPromise({
    try: run,
    catch: cause =>
      new ImageActionFailed({
        message: `${what}: ${cause instanceof Error ? cause.message : String(cause)}`,
        hint: 'download the image instead: it saves the picture either way',
      }),
  })

/**
 * A `data:` URL as the bytes it spells, read here rather than fetched: the page holds those bytes already, and asking
 * the network for them is a connection to the page's own data, which its policy refuses (`connect-src 'self'`, so
 * `fetch` rejects with "Failed to fetch"). That is the refusal a Copy used to show for a picture Download saves anyway.
 */
const blobOfDataUrl = (url: string): Blob => {
  const comma = url.indexOf(',')
  const header = url.slice('data:'.length, comma)
  const spelled = header.split(';')[0] ?? ''
  const type = spelled === '' ? 'application/octet-stream' : spelled
  const payload = url.slice(comma + 1)
  if (!header.endsWith(';base64')) return new Blob([decodeURIComponent(payload)], { type })
  return new Blob([Uint8Array.from(atob(payload), character => character.charCodeAt(0))], { type })
}

/** The picture's own bytes: a `data:` URL holds them, and any other address is asked for, its answer checked first. */
const bytesOf = async (src: string): Promise<Blob> => {
  if (src.startsWith('data:')) return blobOfDataUrl(src)
  const response = await fetch(src)
  if (!response.ok) throw new Error(`the server answered ${response.status}`)
  const blob = await response.blob()
  if (!blob.type.startsWith('image/')) throw new Error('that address holds no picture')
  return blob
}

/** The clipboard takes PNG only (Chrome, Safari): any other image is drawn once onto a canvas and encoded as PNG. */
const pngOf = async (blob: Blob): Promise<Blob> => {
  if (blob.type === 'image/png') return blob
  const bitmap = await createImageBitmap(blob)
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
  canvas.getContext('2d')?.drawImage(bitmap, 0, 0)
  bitmap.close()
  return canvas.convertToBlob({ type: 'image/png' })
}

export class ImageActions {
  /** Writes the image itself onto the clipboard, so a paste into a chat or an editor gets the picture, not its address. */
  static readonly copy = Effect.fn('image copy')(function* (src: string) {
    // SAFETY: `navigator.clipboard` is missing outside a secure context, which the `undefined` branch below refuses.
    // oxlint-disable-next-line notrecode/no-secure-context-api -- guarded: a page over plain HTTP gets the refusal with its recovery
    const clipboard = navigator.clipboard as Clipboard | undefined
    if (clipboard === undefined)
      return yield* new ImageActionFailed({
        message: 'Copy image needs this page over https or on localhost',
        hint: 'download the image instead, or open the page from the machine NOTREcode runs on',
      })
    // The item takes the pending PNG at once: Safari keeps the click's permission only for a write started inside it.
    const png = bytesOf(src).then(pngOf)
    const written = clipboard.write([new ClipboardItem({ 'image/png': png })])
    // A browser may settle the write without the picture, keeping the clipboard it had and saying nothing: the bytes'
    // own refusal settles here too, so a Copy that did nothing still leaves one line with the way out.
    yield* attempt('the image could not be copied', () => Promise.all([written, png.then(() => undefined)]))
  })

  /** Saves the image under its own name, through the browser's download (a data URL or a same-origin address). */
  static readonly download = saveData

  /** Shows a stored image in the file manager of the machine notrecode runs on (`artifacts.reveal`). */
  static readonly reveal = Effect.fn('image reveal')(function* (client: KernelClient['Service'], uri: string) {
    yield* attachmentReads.of().reveal(client, uri.slice('artifact:'.length))
  })
}
