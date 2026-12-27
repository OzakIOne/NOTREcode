import { IslandEvents } from '@notrecode/web-plugin'
import { Story } from '@effect/ui/testing'
import { Cause, Effect, Option, Ref, Schema, Stream, SubscriptionRef } from 'effect'
import type { Message, MessagesEvent, Thread, ThreadsEvent, threadsWatch } from '../src/contracts.ts'
import { LoadThreadsPage, ReadClock, ThreadListMessage, ThreadListNoDeps, WaitSlowMore } from '../src/ui/thread-list.ts'
import type { Wire } from './wires.ts'

/**
 * Clients of the two live reads, each comparing what it shows with a fresh read of the same caller: a plain follower of
 * `threads.watch`, the browser's own list, and a reader of `messages.watch`. The random-writer checks in `members` and
 * `paired-servers` drive them. The browser's list needs a DOM: the test file sets the `happy-dom` environment.
 */

/** What a client shows, as text a failure can print: one line per thread or message. */
export type View = ReadonlyArray<string>
export const viewOf = (threads: Iterable<Thread>): View =>
  Array.from(
    threads,
    thread => `${thread.id} ${thread.title} ${thread.project ?? '-'} ${thread.archivedAt === null ? 'live' : 'archived'} ${thread.updatedAt}`,
  ).toSorted()
const same = (left: View, right: View) => left.length === right.length && left.every((line, index) => line === right[index])

type Scope = Pick<typeof threadsWatch.input.Type, 'project' | 'includeArchived' | 'limit'>
export type Client = {
  readonly name: string
  readonly wire: Wire
  readonly view: SubscriptionRef.SubscriptionRef<View>
  /** Follows until the server refuses the client; anything else that ends it is a defect. */
  readonly follow: Effect.Effect<void>
  /** What a fresh read of the same caller shows, given how far back the client's own view reaches. */
  readonly truth: Effect.Effect<(shown: View) => View>
  /** Waits for the reads the client still has open. */
  readonly settled: Effect.Effect<void>
  /** The last events applied, for the failure. */
  readonly log: Array<string>
}

const listTruth = (wire: Wire, scope: Scope) => {
  const { limit: _limit, ...asked } = scope

  return wire.threads({ ...asked, limit: 200 }).pipe(
    Effect.map(page => () => viewOf(page.threads)),
    Effect.orDie,
  )
}

/** Follows a list to the end of the test: nothing refuses it, so an end is a defect the failure prints. */
const followList = (wire: Wire, scope: Scope, log: Array<string>, receive: (event: ThreadsEvent) => Effect.Effect<void>) =>
  wire.watchThreads(scope).pipe(
    Stream.runForEach(event => {
      log.push(event._tag === 'Upserted' ? `+${event.thread.id} ${event.thread.title}` : event._tag === 'Removed' ? `-${event.thread}` : event._tag)
      return receive(event)
    }),
    Effect.andThen(Effect.die('the watch ended')),
    Effect.catchCause(cause => Effect.sync(() => void log.push(`broke: ${Cause.pretty(cause)}`))),
  )

/** A client that holds the whole scope and does exactly what `threads.watch` says: apply in order. */
export const follower = (name: string, wire: Wire, scope: Scope) =>
  Effect.gen(function* () {
    const view = yield* SubscriptionRef.make<View>([])
    const rows = new Map<string, Thread>()
    const log: Array<string> = []
    const receive = (event: ThreadsEvent) => {
      if (event._tag === 'Snapshot') {
        rows.clear()
        for (const thread of event.threads) rows.set(thread.id, thread)
      }
      if (event._tag === 'Upserted') rows.set(event.thread.id, event.thread)
      if (event._tag === 'Removed') rows.delete(event.thread)

      return SubscriptionRef.set(view, viewOf(rows.values()))
    }

    return { name, wire, view, follow: followList(wire, scope, log, receive), truth: listTruth(wire, scope), settled: Effect.void, log } satisfies Client
  })

const refused: View = ['refused']
const wordsOf = (message: Message) => `${message.seq} ${message.parts.map(part => (part._tag === 'Text' ? part.text : part._tag)).join(' ')}`
export const messageView = (messages: ReadonlyArray<Message>, older: boolean): View => [
  older ? 'older messages exist' : 'from the first',
  ...messages.map(wordsOf),
]

type ReaderOptions = {
  /** Opens on the last messages alone. */
  readonly newest?: number
  readonly view?: 'page'
  /** Where the thread itself is read, when it lives on another server; else through the reader's own connection. */
  readonly held?: Effect.Effect<ReadonlyArray<Message>, unknown>
}

/** A reader of one thread doing exactly what `messages.watch` says. */
export const reader = (name: string, wire: Wire, thread: string, options: ReaderOptions = {}) =>
  Effect.gen(function* () {
    const { newest } = options
    const view = yield* SubscriptionRef.make<View>([])
    const log: Array<string> = []
    let held: ReadonlyArray<Message> = []
    let older = false
    const receive = (event: MessagesEvent) => {
      const arrived = event._tag === 'Snapshot' ? event.messages : [event.message]
      if (event._tag === 'Snapshot' && event.earlier !== undefined) {
        const { earlier } = event
        // The page starts past what is held, or at the thread's first message: either way it stands alone.
        if (earlier === null || !held.some(message => message.seq >= earlier - 1)) {
          held = []
          older = earlier !== null
        }
      }
      held = [...held, ...arrived]
      log.push(`${event._tag} ${arrived.map(message => message.seq).join(',')} earlier ${event._tag === 'Snapshot' ? event.earlier : '-'}`)

      return SubscriptionRef.set(view, messageView(held, older))
    }
    const follow = Effect.suspend(() => {
      held = []
      older = false

      return wire
        .watchMessages({ thread, ...(newest === undefined ? {} : { tail: newest }), ...(options.view === undefined ? {} : { view: options.view }) })
        .pipe(Stream.runForEach(receive), Effect.andThen(Effect.die('the watch ended')))
    }).pipe(
      Effect.catch(error => {
        log.push(`refused: ${String(error)}`)
        return SubscriptionRef.set(view, refused)
      }),
      Effect.catchCause(cause => Effect.sync(() => void log.push(`broke: ${Cause.pretty(cause)}`))),
    )
    const read = options.held ?? Effect.map(wire.messages({ thread, limit: 500 }), page => page.messages)
    const truth = read.pipe(
      Effect.map(messages => (shown: View) => {
        const from = newest === undefined ? 0 : Math.max(0, messages.length - Math.max(newest, shown.length - 1))
        return messageView(messages.slice(from), from > 0)
      }),
      Effect.catch(() => Effect.succeed(() => refused)),
    )

    return { name, wire, view, follow, truth, settled: Effect.void, log } satisfies Client
  })

const pageName = 'thread-list-island/LoadThreadsPage'
const clockName = 'thread-list-island/ReadClock'
const slowName = 'thread-list-island/WaitSlowMore'
const askedOf = Schema.decodeUnknownSync(Schema.Struct({ asked: Schema.optionalKey(Schema.Number) }))
const slowArgs = Schema.decodeUnknownSync(Schema.Struct({ cursor: Schema.String }))

/** The browser's thread list itself: it follows with `limit: 0` and reads its rows as a page, which answers late. */
export const browserList = (name: string, wire: Wire, delays: Ref.Ref<ReadonlyArray<number>>) =>
  Effect.gen(function* () {
    const view = yield* SubscriptionRef.make<View>([])
    const scope = yield* Effect.scope
    const list = (yield* Story.make(ThreadListNoDeps, {})).emitted(IslandEvents.TitleChanged({ title: '' }))
    const reading = new WeakSet<object>()
    const log: Array<string> = []
    const sideWork = () => list.pending.find(entry => entry.command.name === clockName || entry.command.name === slowName)
    const settle = () => {
      for (let entry = sideWork(); entry !== undefined; entry = sideWork())
        if (entry.command.name === clockName) list.resolve(ReadClock, ThreadListMessage.Ticked({ now: 10_000 }))
        else list.resolve(WaitSlowMore, ThreadListMessage.SlowMore(slowArgs(entry.command.args)))
    }
    const pages = () => list.pending.filter(entry => entry.command.name === pageName).map(entry => entry.command)
    // Rows a page asked for is about to replace are not the list's answer yet.
    const show = Effect.suspend(() => (pages().length > 0 ? Effect.void : SubscriptionRef.set(view, viewOf(list.model.threads))))
    const settled = Effect.suspend(() => Effect.repeat(Effect.yieldNow, { while: () => pages().length > 0 }))
    /** Reads each page asked for once, in the background; a page the list asked anew for meanwhile is dropped. */
    const readPages: Effect.Effect<void> = Effect.suspend(() =>
      Effect.forEach(
        pages().filter(command => !reading.has(command)),
        command => {
          reading.add(command)
          return Effect.gen(function* () {
            const page = yield* wire.threads({ limit: 30, roots: true }).pipe(Effect.orDie)
            const delay = (yield* Ref.get(delays))[pages().length % 8] ?? 0
            yield* Effect.replicateEffect(Effect.yieldNow, delay, { discard: true })
            if (!pages().includes(command)) return void log.push('page superseded')
            list.resolve(
              LoadThreadsPage,
              ThreadListMessage.ReceivedPage({
                threads: page.threads,
                next: page.next,
                append: false,
                empty: page.empty,
                refresh: false,
                ...(page.since === undefined ? {} : { since: page.since }),
                ...askedOf(command.args),
              }),
            )
            log.push(`page of ${page.threads.length} at ${page.since}`)
            settle()
            yield* show
            yield* readPages
          }).pipe(
            Effect.catchCause(cause => Effect.sync(() => log.push(`page failed: ${Cause.pretty(cause)}`))),
            Effect.forkIn(scope),
          )
        },
        { discard: true },
      ),
    )
    const receive = (event: ThreadsEvent) =>
      Effect.gen(function* () {
        settle()
        list.subscription('threads', ThreadListMessage.Watched({ event }))
        settle()
        yield* show
        yield* readPages
      })
    settle()
    yield* readPages

    const scoped = { limit: 0 }

    return { name, wire, view, follow: followList(wire, scoped, log, receive), truth: listTruth(wire, scoped), settled, log } satisfies Client
  })

/**
 * What is wrong with a client's view that did not reach the truth in 8 s; nothing when it did. A right view is seen at
 * once, so only a wrong one waits: long enough for a page read over a socket on a loaded host, and for a paired server's
 * link to be dialed again.
 */
export const converged = Effect.fn('converged')(function* (client: Client, reopen: Effect.Effect<void>) {
  const truth = yield* client.truth
  // Refused earlier in the round and allowed again since: the person opens the thread once more.
  if (same(yield* SubscriptionRef.get(client.view), refused) && !same(truth([]), refused)) yield* reopen
  const reached = yield* SubscriptionRef.changes(client.view).pipe(
    Stream.filter(view => same(view, truth(view))),
    Stream.runHead,
    Effect.timeoutOption('8 seconds'),
  )
  if (Option.isSome(reached)) return []
  const shown = yield* SubscriptionRef.get(client.view)
  const expected = truth(shown)
  const missing = expected.filter(line => !shown.includes(line))
  const wrong = shown.filter(line => !expected.includes(line))

  return [
    `${client.name} shows a wrong view`,
    `  missing: ${missing.join(' | ') || 'none'}`,
    `  wrong: ${wrong.join(' | ') || 'none'}`,
    `  last events: ${client.log.slice(-8).join(' | ')}`,
  ]
})
