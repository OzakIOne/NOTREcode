import { Effect, Schema } from 'effect'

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
    // oxlint-disable-next-line maocode/no-secure-context-api -- guarded: a page without a secure context takes the textarea fallback below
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

/**
 * A message on the clipboard as rich content: its Markdown as the text (`text/plain`, and `text/markdown` where the
 * browser keeps it) plus its first image as a picture, where `ClipboardItem` allows one. A browser without a rich
 * clipboard, or one that refuses the image, still gets the Markdown through `copyText`; `false` when neither path works.
 */
export const copyRich = (input: { readonly text: string; readonly image: string }): Effect.Effect<boolean> =>
  Effect.suspend((): Effect.Effect<boolean> => {
    // SAFETY: `navigator.clipboard` is missing outside a secure context, which the guarded branch below handles.
    // oxlint-disable-next-line maocode/no-secure-context-api -- guarded: a page without a secure context copies the text
    const clipboard = navigator.clipboard as Clipboard | undefined
    if (clipboard === undefined || typeof ClipboardItem !== 'function' || typeof clipboard.write !== 'function') return copyText(input.text)
    const attempt = async (): Promise<boolean> => {
      const png = input.image === '' ? undefined : await pngOf(input.image).catch(() => undefined)
      const variants: ReadonlyArray<Readonly<Record<string, Blob>>> = [
        ...(png === undefined
          ? []
          : [
              {
                'text/plain': new Blob([input.text], { type: 'text/plain' }),
                'text/markdown': new Blob([input.text], { type: 'text/markdown' }),
                'image/png': png,
              },
            ]),
        ...(png === undefined ? [] : [{ 'text/plain': new Blob([input.text], { type: 'text/plain' }), 'image/png': png }]),
        { 'text/plain': new Blob([input.text], { type: 'text/plain' }) },
      ]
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
