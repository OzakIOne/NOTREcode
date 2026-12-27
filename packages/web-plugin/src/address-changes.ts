import { Stream } from 'effect'

/**
 * The page put a view's own parameters back in the address bar as the view showed again (`PageUrl.scope`'s stash): a
 * `replaceState`, which fires no `popstate`, so the shell says it with this event and every view reads its URL again.
 */
export const urlRestoredEvent = 'notrecode:url-restored'

/**
 * How the address bar changed under the page: `traversed` for Back or Forward (a `popstate`), `restored` for a view
 * putting a stashed address back as it shows again (a `replaceState`, which fires no `popstate`). A view that must tell
 * "the person went back" from "another view wrote the address" reads this one, not `addressChanges`. Empty outside a
 * browser (a test, a worker).
 */
export type AddressChange = 'traversed' | 'restored'

export const addressMoves: Stream.Stream<AddressChange> = Stream.suspend(() =>
  typeof globalThis.window === 'undefined'
    ? Stream.empty
    : Stream.merge(
        Stream.fromEventListener<PopStateEvent>(globalThis.window, 'popstate').pipe(Stream.map(() => 'traversed' as const)),
        Stream.fromEventListener<Event>(globalThis.window, urlRestoredEvent).pipe(Stream.map(() => 'restored' as const)),
      ),
)

/** The same, as one "read the address again": what a view that acts on any change needs. */
export const addressChanges: Stream.Stream<void> = addressMoves.pipe(Stream.map(() => undefined))
