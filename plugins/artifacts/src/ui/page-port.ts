import { KernelClient } from '@notrecode/web-plugin/client'
import { PageCompose, PageError, type PageStatePort } from '@notrecode/web-plugin/sandboxed-page'
import { openSharedPanel } from '@notrecode/web-plugin/shared-panel'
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

type Extra = { readonly _tag: 'Reported'; readonly error: PageError } | { readonly _tag: 'Composed'; readonly text: string | null }

const withoutScripts = 'Changes on this page are not saved: its scripts could not run here. Reload the page to try again.'
const notKept = 'Changes on this page are not saved: the thread does not know it as a page that keeps them. Ask the agent to store it again.'

const decodeError = Schema.decodeUnknownOption(PageError)
const decodeCompose = Schema.decodeUnknownOption(PageCompose)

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
  const panel = yield* openSharedPanel({ thread: at.thread, kind: 'page', id: at.artifact })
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
      const reported = decodeError(data)
      if (Option.isNone(reported)) return false
      Queue.offerUnsafe(extras, { _tag: 'Reported', error: reported.value })
      return true
    },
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
