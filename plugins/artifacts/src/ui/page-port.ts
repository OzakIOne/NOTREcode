import { followStopEvent } from '@notrecode/web-plugin/page-focus'
import { KernelClient } from '@notrecode/web-plugin/client'
import { PageActed, PageCompose, PageError, type PageFollowPlace, PagePlace, type PageStatePort } from '@notrecode/web-plugin/sandboxed-page'
import { followedIn, type Looking, openSharedPanel } from '@notrecode/web-plugin/shared-panel'
import { openStatePort } from '@notrecode/web-plugin/state-port'
import { artifactsPageErrorsGet, artifactsPageErrorsReport, type PageErrors } from '../contracts.ts'
import { type Cause, Effect, Fiber, Match, Option, Queue, Schema, type Scope, Stream, SubscriptionRef } from 'effect'

/** What connects `notre.state` in the frames of one page to the shared panel that keeps its values. */
interface PagePort {
  readonly port: PageStatePort
  /** The one line to show under the page, null while there is nothing to tell. */
  readonly notice: Stream.Stream<string | null>
  /** The person may only look at this page's thread, so the notice under it offers Ask to edit. */
  readonly lookOnly: Stream.Stream<boolean>
  /** Whether the notice holds values of the person that gave way: then it offers Use mine and Dismiss. */
  readonly givenWay: Stream.Stream<boolean>
  /** Saves the values that gave way again, as one group. */
  readonly useMine: Effect.Effect<void>
  /** Drops the values that gave way; nothing is saved. */
  readonly dismissGaveWay: Effect.Effect<void>
  /** What the page reported today, as the server counts it; null until it was read, or when it could not be. */
  readonly errors: Stream.Stream<PageErrors | null>
  /** The message the page prepared for the person, cleaned; null when there is none or it was taken. */
  readonly prepared: Stream.Stream<string | null>
  /** The person put it in the composer or dismissed it. */
  readonly takePrepared: Effect.Effect<void>
}

type Extra =
  | { readonly _tag: 'Reported'; readonly error: PageError }
  | { readonly _tag: 'Composed'; readonly text: string | null }
  | { readonly _tag: 'Placed'; readonly place: PagePlace }
  | { readonly _tag: 'Acted' }

const withoutScripts = 'Changes on this page are not saved: its scripts could not run here. Reload the page to try again.'
const notKept = 'Changes on this page are not saved: the thread does not know it as a page that keeps them. Ask the agent to store it again.'

const decodeError = Schema.decodeUnknownOption(PageError)
const decodeCompose = Schema.decodeUnknownOption(PageCompose)
const decodePlace = Schema.decodeUnknownOption(PagePlace)
const decodeActed = Schema.decodeUnknownOption(PageActed)

/**
 * Where the person followed is inside this page, from the people who look at it: the newest of their views that tells a
 * place (`notre.place`), or null while nobody followed is in it or none has told one.
 */
export const followedPlace = (people: ReadonlyArray<Looking>, participant: string): PageFollowPlace | null => {
  const found = people.findLast(each => each.participant === participant && each.at?.offset !== undefined)
  const at = found?.at
  if (at === null || at === undefined || at.offset === undefined) return null
  return at.item === undefined ? { type: 'notre.state-place', offset: at.offset } : { type: 'notre.state-place', item: at.item, offset: at.offset }
}

const samePlace = (one: PageFollowPlace | null, two: PageFollowPlace | null) =>
  one === two || (one !== null && two !== null && one.item === two.item && one.offset === two.offset)

/**
 * The page's text as plain words for the composer: control and direction characters a page could hide words with are
 * dropped (line breaks and tabs stay), and each `@` becomes a full-width one, so the text mentions nobody when sent.
 * The line the card puts before it keeps it from starting with a command.
 */
export const composable = (text: string): string | null => {
  const plain = text
    .replace(/\r\n?/gu, '\n')
    .replace(/[^\P{Cc}\n\t]|\p{Cf}/gu, '')
    .replaceAll('@', '\uFF20')
    .trim()
  return plain === '' ? null : plain
}

/**
 * Opens the shared panel of a stored page for the frames that draw it. The panel is named by the arguments alone: what a
 * frame sends is written by an agent, and can choose a key and a value, never another page.
 */
export const openPagePort = Effect.fnUntraced(function* (at: {
  readonly thread: string
  readonly artifact: string
}): Effect.fn.Return<PagePort, never, KernelClient | Scope.Scope> {
  // Looking is on so that the people who look at the page, and where they are in it, are known to the frames that follow.
  const panel = yield* openSharedPanel({ thread: at.thread, kind: 'page', id: at.artifact, look: true })
  const client = yield* KernelClient
  const errors = yield* SubscriptionRef.make<PageErrors | null>(null)
  // What the page reported before this card opened, today: a page that failed on its last open says so at once.
  yield* client.invoke(artifactsPageErrorsGet, at).pipe(
    Effect.flatMap(read => SubscriptionRef.set(errors, read)),
    Effect.ignore,
    Effect.forkScoped,
  )
  // The newest one replaces an older one: the person sees one message to put, never a queue a page could fill.
  const prepared = yield* SubscriptionRef.make<string | null>(null)
  const extras = yield* Queue.unbounded<Extra, Cause.Done>()
  const handle = (extra: Extra): Effect.Effect<void> =>
    Match.valueTags(extra, {
      // A message with nothing left after cleaning keeps the one shown.
      Composed: ({ text }) => (text === null ? Effect.void : SubscriptionRef.set(prepared, text)),
      // Where the person is in the page, for the others who look at it.
      Placed: ({ place }) => panel.show(place.item === undefined ? { offset: place.offset } : { item: place.item, offset: place.offset }),
      // The person acted inside the frame: a follow of this page stops, as on any other input of theirs (presence hears it).
      Acted: () => Effect.sync(() => globalThis.dispatchEvent(new Event(followStopEvent))),
      // A report the server did not count is dropped: the count is a hint for the person, never a record.
      Reported: ({ error }) =>
        client.invoke(artifactsPageErrorsReport, { ...at, kind: error.kind, text: error.text }).pipe(
          Effect.flatMap(counted => SubscriptionRef.set(errors, counted)),
          Effect.ignore,
        ),
    })
  const handling = yield* Stream.fromQueue(extras).pipe(Stream.runForEach(handle), Effect.forkScoped)
  yield* Effect.addFinalizer(() => Effect.andThen(Queue.end(extras), Fiber.await(handling)))
  // What a page adds to the protocol: its errors and the message it prepared. Called from event listeners.
  const state = yield* openStatePort(panel, {
    receive: data => {
      const composed = decodeCompose(data)
      if (Option.isSome(composed)) {
        Queue.offerUnsafe(extras, { _tag: 'Composed', text: composable(composed.value.text) })
        return true
      }
      const placed = decodePlace(data)
      if (Option.isSome(placed)) {
        Queue.offerUnsafe(extras, { _tag: 'Placed', place: placed.value })
        return true
      }
      if (Option.isSome(decodeActed(data))) {
        Queue.offerUnsafe(extras, { _tag: 'Acted' })
        return true
      }
      const reported = decodeError(data)
      if (Option.isNone(reported)) return false
      Queue.offerUnsafe(extras, { _tag: 'Reported', error: reported.value })
      return true
    },
    // Who follows the page, and where they are in it: the frames of this page scroll to the same place.
    followed: followedIn('page').pipe(
      Stream.zipLatestWith(panel.people, (who, people) => (who === null || who.id !== at.artifact ? null : followedPlace(people, who.participant))),
      Stream.changesWith(samePlace),
    ),
  })

  return {
    port: state.port,
    notice: panel.notice.pipe(
      Stream.zipLatestWith(state.scriptsRun, (notice, run) => {
        if (!run) return withoutScripts
        return notice?.kind === 'not-kept' ? notKept : (notice?.text ?? null)
      }),
      Stream.changesWith((one, two) => one === two),
    ),
    lookOnly: panel.notice.pipe(
      Stream.map(notice => notice?.kind === 'read-only'),
      Stream.changes,
    ),
    givenWay: panel.notice.pipe(
      Stream.map(notice => notice?.kind === 'gave-way'),
      Stream.changes,
    ),
    useMine: panel.useMine,
    dismissGaveWay: panel.dismissGaveWay,
    errors: SubscriptionRef.changes(errors),
    prepared: SubscriptionRef.changes(prepared),
    takePrepared: SubscriptionRef.set(prepared, null),
  }
})
