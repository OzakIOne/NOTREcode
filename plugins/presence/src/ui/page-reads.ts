import { followingAttribute } from '@notrecode/web-plugin/page-focus'
import { Effect, Queue, Stream } from 'effect'

/**
 * What the watching chip reads from the page it is drawn in: who the page follows (the shell writes it on `<html>`),
 * where this tab is in the thread it draws, whether the tab is shown, and how a message is named by its place. Outside a
 * page (a scene, a server render) every read answers "nothing" and every change never comes.
 */

const page = () => (typeof globalThis.document === 'undefined' ? undefined : globalThis.document)

/** Who the page follows now: a participant id or `run:<id>`, `''` for nobody. */
const followingNow = (): string => page()?.documentElement.getAttribute(followingAttribute) ?? ''

/** Each later change of who the page follows; the observer is on before the first read, so no change is lost. */
const followingChanges = Stream.callback<string>(queue =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const read = () => Queue.offerUnsafe(queue, followingNow())
      const observer = new MutationObserver(read)
      const root = page()?.documentElement
      if (root !== undefined) observer.observe(root, { attributes: true, attributeFilter: [followingAttribute] })
      read()
      return observer
    }),
    observer => Effect.sync(() => observer.disconnect()),
  ),
).pipe(Stream.changes, Stream.drop(1))

/**
 * Where this tab is: the topmost message whose bottom passed the scroller's top, or the replay's playhead. Read once per
 * heartbeat rather than per scroll: a heartbeat is what carries it. A hidden tab publishes nothing.
 */
const focusNow = () => {
  const document = page()
  if (document === undefined || document.visibilityState !== 'visible') return { panel: 'thread', anchor: null }
  const scroller = [...document.querySelectorAll('[id^="thread-scroll"]')].find(element => element.getClientRects().length > 0)
  if (scroller === undefined) return { panel: 'thread', anchor: null }
  const playhead = scroller.closest('[data-thread-panel]')?.querySelector('[data-replay-at]')?.getAttribute('data-replay-at') ?? ''
  if (playhead !== '') return { panel: 'replay', anchor: playhead }
  const top = scroller.getBoundingClientRect().top
  const row = [...scroller.querySelectorAll('[data-message-id]')].find(element => element.getBoundingClientRect().bottom > top + 1)
  const anchor = row?.getAttribute('data-message-id') ?? ''
  return { panel: 'thread', anchor: anchor === '' ? null : anchor }
}

/**
 * A message as a reader names it (Google Docs and Figma name a place, never a key): its position among the messages
 * this page draws, `an earlier message` for one scrolled out of the loaded history.
 */
const messagePlace = (anchor: string): string => {
  const document = page()
  const ids =
    document === undefined
      ? []
      : [...new Set([...document.querySelectorAll('[id^="thread-scroll"] [data-message-id]')].map(row => row.getAttribute('data-message-id')))]
  const index = ids.indexOf(anchor)
  return index === -1 ? 'an earlier message' : `message ${String(index + 1)}`
}

/** The tab hiding (or the page unloading) and showing again, as `hidden: true | false` each time it flips. */
const tabVisibility = Stream.callback<boolean>(queue =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const document = page()
      const onVisibility = () => Queue.offerUnsafe(queue, document?.visibilityState === 'hidden')
      const onPageHide = () => Queue.offerUnsafe(queue, true)
      document?.addEventListener('visibilitychange', onVisibility)
      globalThis.addEventListener?.('pagehide', onPageHide)
      return { onVisibility, onPageHide }
    }),
    listeners =>
      Effect.sync(() => {
        page()?.removeEventListener('visibilitychange', listeners.onVisibility)
        globalThis.removeEventListener?.('pagehide', listeners.onPageHide)
      }),
  ),
)

/** A tab's own lease name: two tabs of one person are two sessions of one watcher. */
const newSession = (): string => {
  const bytes = new Uint8Array(8)
  globalThis.crypto.getRandomValues(bytes)
  return `web-${Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')}`
}

export const PageReads = { followingNow, followingChanges, focusNow, messagePlace, tabVisibility, newSession }
