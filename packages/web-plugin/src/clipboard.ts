import { Effect, Schema } from 'effect'
import { copiedMessageMime, copiedMessageWebMime } from './copied-message.ts'

/**
 * Putting text the page shows onto the clipboard. `navigator.clipboard` exists only in a secure context (https,
 * localhost or a tailnet HTTPS origin): a phone opening the app over plain HTTP on a LAN address gets the textarea
 * fallback instead, so a copy button still works there.
 */

/** Copying is unavailable and the line has to be selected by hand. */
export class CopyUnavailable extends Schema.TaggedError<CopyUnavailable>()('CopyUnavailable', {
  message: Schema.String,
  hint: Schema.String,
}) {}

/** The pre-clipboard path, which is all a page served over plain HTTP from a phone or LAN address has. */
const legacyCopy = (text: string): boolean => {
  const area = document.createElement('textarea')
  area.value = text
  area.setAttribute('readonly', '')
  area.style.position = 'fixed'
  area.style.opacity = '0'
  document.body.append(area)
  area.select()
  const copied = document.execCommand('copy')
  area.remove()
  return copied
}

/** The exact text a view shows, onto the clipboard; `false` when neither path works. */
export const copyText = (text: string): Effect.Effect<boolean> =>
  Effect.suspend((): Effect.Effect<boolean> => {
    // SAFETY: `navigator.clipboard` is missing outside a secure context, which the `undefined` branch below handles.
    // oxlint-disable-next-line notrecode/no-secure-context-api -- guarded: a page without a secure context takes the textarea fallback below
    const clipboard = navigator.clipboard as Clipboard | undefined
    if (clipboard === undefined) return Effect.sync(() => legacyCopy(text))
    return Effect.tryPromise({
      try: () => clipboard.writeText(text).then(() => true),
      catch: cause =>
        new CopyUnavailable({
          message: cause instanceof Error ? cause.message : 'the clipboard write failed',
          hint: 'Select the line and copy it by hand.',
        }),
    }).pipe(Effect.catch(() => Effect.succeed(legacyCopy(text))))
  })

/** The image a message's Copy offers the clipboard as a picture: its data URL turned into a PNG blob. */
const pngOf = async (dataUrl: string): Promise<Blob | undefined> => {
  const image = await (await fetch(dataUrl)).blob()
  if (image.type === 'image/png') return image
  if (typeof createImageBitmap !== 'function') return undefined
  const bitmap = await createImageBitmap(image)
  const canvas = document.createElement('canvas')
  canvas.width = bitmap.width
  canvas.height = bitmap.height
  canvas.getContext('2d')?.drawImage(bitmap, 0, 0)
  bitmap.close()
  return await new Promise<Blob | undefined>(resolve => canvas.toBlob(blob => resolve(blob ?? undefined), 'image/png'))
}

const plainOf = (text: string) => new Blob([text], { type: 'text/plain' })

/**
 * The shapes `copyRich` offers the clipboard, most faithful first: the browser keeps the first it accepts, and a shape
 * carrying a type it refuses is refused whole, so each one is also offered without the message format and without the
 * picture. The plain text is in every shape, so a paste anywhere stays readable.
 */
const richShapes = (input: {
  readonly text: string
  readonly image: Blob | undefined
  readonly message: string
}): ReadonlyArray<Readonly<Record<string, Blob>>> => {
  const message = input.message === '' ? {} : { [copiedMessageWebMime]: new Blob([input.message], { type: copiedMessageMime }) }
  const text = { 'text/plain': plainOf(input.text), 'text/markdown': new Blob([input.text], { type: 'text/markdown' }) }
  const picture = input.image === undefined ? {} : { 'image/png': input.image }
  return [
    ...(Object.keys(message).length === 0
      ? []
      : [
          { ...message, ...text, ...picture },
          { ...message, ...text },
          { ...message, 'text/plain': plainOf(input.text) },
        ]),
    ...(input.image === undefined
      ? []
      : [
          { ...text, ...picture },
          { 'text/plain': plainOf(input.text), ...picture },
        ]),
    { 'text/plain': plainOf(input.text) },
  ]
}

/** The shapes a rich copy offers, as a test reads them. */
export class CopyShapes {
  static readonly of = richShapes
}

/**
 * The clipboard when a copy may carry a picture: `ClipboardItem` and `clipboard.write` exist in a secure context only,
 * so a page served over plain HTTP from a phone or LAN address has the text path and nothing here.
 */
const richClipboard = (): Clipboard | undefined => {
  // SAFETY: `navigator.clipboard` is missing outside a secure context, which the `undefined` check below handles.
  // oxlint-disable-next-line notrecode/no-secure-context-api -- guarded: a page without a secure context gets the text path
  const clipboard = navigator.clipboard as Clipboard | undefined
  return clipboard !== undefined && 'ClipboardItem' in globalThis && typeof clipboard.write === 'function' ? clipboard : undefined
}

/** Whether a copy here can carry a picture: what a view asks before it offers one, `copyRich` writing the text when not. */
export class RichCopy {
  static readonly available = (): boolean => richClipboard() !== undefined
}

/**
 * A message on the clipboard as rich content: its Markdown as the text (`text/plain`, and `text/markdown` where the
 * browser keeps it), its machine-readable copy where the browser keeps one, plus its first image as a picture, where
 * `ClipboardItem` allows one. A browser without a rich clipboard, or one that refuses the image, still gets the Markdown
 * through `copyText`; `false` when neither path works.
 */
export const copyRich = (input: { readonly text: string; readonly image: string; readonly message?: string }): Effect.Effect<boolean> =>
  Effect.suspend((): Effect.Effect<boolean> => {
    const clipboard = richClipboard()
    if (clipboard === undefined) return copyText(input.text)
    const attempt = async (): Promise<boolean> => {
      const png = input.image === '' ? undefined : await pngOf(input.image).catch(() => undefined)
      const variants = richShapes({ text: input.text, image: png, message: input.message ?? '' })
      for (const data of variants) {
        try {
          await clipboard.write([new ClipboardItem(data)])
          return true
        } catch {
          // A type this browser will not keep: try the next shape, then the plain text path.
        }
      }
      return false
    }
    return Effect.tryPromise({
      try: attempt,
      catch: cause =>
        new CopyUnavailable({
          message: cause instanceof Error ? cause.message : 'the rich clipboard write failed',
          hint: 'Copy again without the picture: the Markdown still goes on the clipboard.',
        }),
    }).pipe(
      Effect.catch(() => copyText(input.text)),
      Effect.flatMap(copied => (copied ? Effect.succeed(true) : copyText(input.text))),
    )
  })
