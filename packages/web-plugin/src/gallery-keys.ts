import { Mount } from '@effect/ui'
import { Effect, Queue, Stream } from 'effect'

/** How far a viewer's key moves among its pictures: one back or on, or to an end (the thread view stops at the ends). */
const stepOf = (key: string): number | undefined => {
  if (key === 'ArrowLeft') return -1
  if (key === 'ArrowRight') return 1
  if (key === 'Home') return Number.MIN_SAFE_INTEGER
  if (key === 'End') return Number.MAX_SAFE_INTEGER
  return undefined
}

const openGallery = () => globalThis.document.querySelector('[data-part="image-gallery"]')

/** Who takes the steps of each viewer on the page, and the ones asked of a viewer that is drawn but not listening yet. */
const galleries = new WeakMap<Element, (delta: number) => void>()
const held = new WeakMap<Element, ReadonlyArray<number>>()

/**
 * ←, →, Home and End while the viewer is open, read on the window before anything under it: the dialog itself hears a key
 * only while the focus is inside it, and the focus falls to the page when the pressed Next button turns off at the last
 * picture. An open menu keeps its own keys, and a key with a modifier is the browser's.
 */
const onGalleryKey = (event: KeyboardEvent) => {
  const delta = event.ctrlKey || event.metaKey || event.altKey || event.shiftKey ? undefined : stepOf(event.key)
  if (delta === undefined || (event.target instanceof Element && event.target.closest('[role="menu"]') !== null)) return
  const gallery = openGallery()
  if (gallery === null) return
  event.preventDefault()
  event.stopPropagation()
  const stepped = galleries.get(gallery)
  if (stepped === undefined) held.set(gallery, [...(held.get(gallery) ?? []), delta])
  else stepped(delta)
}

// From the load of this module, which comes before any viewer: a mount starts some milliseconds after its picture is on
// screen, and a key pressed in between would be lost.
if (globalThis.window !== undefined) globalThis.window.addEventListener('keydown', onGalleryKey, { capture: true })

/** Hands a viewer the steps its keys ask for, those pressed since it was drawn first. */
export const attachGalleryKeys = (gallery: Element, stepped: (delta: number) => void) => {
  galleries.set(gallery, stepped)
  for (const delta of held.get(gallery) ?? []) stepped(delta)
  held.delete(gallery)
  return () => galleries.delete(gallery)
}

/** The steps those keys ask for, for as long as the viewer is on the page. */
export const GalleryKeys = Mount.makeStream('GalleryKeys', { args: {} }, (gallery: HTMLElement) =>
  Stream.callback<{ readonly delta: number }>(queue =>
    Effect.acquireRelease(
      Effect.sync(() => attachGalleryKeys(gallery, delta => Queue.offerUnsafe(queue, { delta }))),
      detach => Effect.sync(detach),
    ),
  ),
)
