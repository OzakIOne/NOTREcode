import { HtmlFiles } from '@effect/ui/html'
import { artifactsGet, artifactsPut } from '@maocode/artifacts/contracts'
import type { MessagePart } from '@maocode/threads/contracts'
import { fsReadImage } from '@maocode/tools-core/contracts'
import { Effect } from 'effect'
import { KernelClient } from '../../kernel-client.ts'
import { maxBytes, type Pending } from '../../views/attachments.ts'

/**
 * Loaded on first use (reading a picked, dropped or pasted file, or a thumbnail to draw), so the shell's chunk carries
 * neither the file reader nor this operation's schema. Picking itself is `HtmlFiles.pick`, a Command of the thread view.
 */

const nameOf = (file: globalThis.File) => (file.name === '' ? 'pasted' : file.name)

/**
 * Reads files into pending attachments; files over the limit are reported by name instead, and so is each one whose read
 * fails: a dropped folder arrives as a `File` with no bytes behind it, and the files dropped with it still attach.
 */
export const readFiles = (files: ReadonlyArray<globalThis.File>) =>
  Effect.gen(function* () {
    const fitting = files.filter(file => file.size <= maxBytes)
    const tooLarge = files.filter(file => file.size > maxBytes).map(file => file.name)
    const read = yield* Effect.forEach(fitting, file =>
      HtmlFiles.readAsDataUrl(file).pipe(
        Effect.match({
          onFailure: () => ({ _tag: 'Unreadable' as const, name: nameOf(file) }),
          onSuccess: dataUrl => ({
            _tag: 'Read' as const,
            item: { name: nameOf(file), mediaType: file.type === '' ? 'application/octet-stream' : file.type, size: file.size, dataUrl },
          }),
        }),
      ),
    )
    return {
      items: read.flatMap(entry => (entry._tag === 'Read' ? [entry.item] : [])),
      tooLarge,
      unreadable: read.flatMap(entry => (entry._tag === 'Unreadable' ? [entry.name] : [])),
    }
  })

/**
 * One image as a data URL, through the same operations agents and the CLI use: an `artifact:` uri (a sent attachment, or
 * one a message names) through `artifacts.get`, as the server's small thumbnail or whole, a path a message names through
 * `fs.readImage` in the thread's workspace, which refuses one outside it.
 */
export const loadImage = Effect.fn('image load')(function* (
  client: KernelClient['Service'],
  input: { readonly uri: string; readonly threadId: string; readonly size: 'thumbnail' | 'full' },
) {
  if (input.uri.startsWith('artifact:')) {
    const found = yield* client.invoke(artifactsGet, { id: input.uri.slice('artifact:'.length), include: input.size === 'thumbnail' ? 'thumbnail' : 'base64' })
    return found.base64 === null ? '' : `data:${found.thumbnail?.mediaType ?? found.artifact.mediaType};base64,${found.base64}`
  }
  const image = yield* client.invoke(fsReadImage, input.threadId === '' ? { path: input.uri } : { path: input.uri, thread: input.threadId })
  return `data:${image.mediaType};base64,${image.base64}`
})

/**
 * Stores each pending file in its own request, pinned to the thread like `messages.send` attachments, and returns the
 * parts that reference them: thirty screenshots then never travel in one frame, whatever their total size.
 */
export const uploadAttachments = Effect.fn('attachments upload')(function* (
  client: KernelClient['Service'],
  input: { readonly threadId: string; readonly files: ReadonlyArray<Pending>; readonly correlationId: string },
) {
  return yield* Effect.forEach(input.files, file =>
    client
      .invoke(
        artifactsPut,
        { base64: file.dataUrl, name: file.name, thread: input.threadId, pinned: true },
        input.correlationId === '' ? undefined : { correlationId: input.correlationId },
      )
      .pipe(
        Effect.map((artifact): MessagePart => {
          const ref = { _tag: 'AttachmentRef' as const, uri: artifact.uri, mediaType: artifact.mediaType, size: artifact.size }
          const named = artifact.name === null ? ref : { ...ref, name: artifact.name }
          return file.imageRef === undefined ? named : { ...named, imageRef: file.imageRef }
        }),
      ),
  )
})
