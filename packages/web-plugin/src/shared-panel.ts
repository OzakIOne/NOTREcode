import { Command } from '@effect/ui'
import type { Html } from '@effect/ui/html'
import {
  type PanelPlace as PlaceInPanel,
  type PanelWatcher,
  sharedPanelsLook,
  sharedPanelsSet,
  sharedPanelsUndo,
  SharedPanelRefused,
  sharedPanelsShow,
  sharedPanelsWatch,
} from '@notrecode/runtime-contracts/shared-panel-feed'
import { Disconnected, type TransportClient } from '@notrecode/transport/client'
import { Clock, Effect, Equal, Option, Queue, Schema, Semaphore, type Scope, Stream, SubscriptionRef } from 'effect'
import { Connection, Intent, KernelClient } from './client.ts'
import { describeError } from './errors.ts'
import { Notice } from './notice.ts'
import { claimPatience, KeptChanges, keptFor, keptPanels, type KeptPanel, scopeOf, signedOut } from './shared-panel-kept.ts'
import { followingAttribute, followingSharedAttribute } from './page-focus.ts'
import {
  answered,
  type Call,
  changed,
  changedTogether,
  connection,
  dismissGaveWay,
  emptyPanel,
  inherited,
  isIdle,
  isPending,
  isLive,
  isReady,
  isUnsaved,
  keptOf,
  type Merge,
  type Labels,
  labelled,
  ballotOf,
  noticeOf,
  type PanelError,
  type PanelNotice,
  type PanelState,
  received,
  refused,
  restored,
  rights,
  shownValues,
  sinceOf,
  take,
  useMine as useMineState,
  unfollowed,
  waitedLong,
  wireChanges,
} from './shared-panel-state.ts'

/** `thread` or `project` names whose panel it is; with neither it is the installation's. */
interface PanelPlace {
  readonly thread?: string
  readonly project?: string
  readonly kind: string
  readonly id: string
}

interface PanelOptions extends PanelPlace {
  readonly captureTimeout?: number
  /** The kind's `startsFrom`: its keys are changed from the revision they were made on, and give way otherwise. */
  readonly startsFrom?: string
  /** For those keys: puts this person's change on top of the value that was kept instead, three times at most. */
  readonly merge?: Merge
  /** This view shows who else looks and where (`people`, `show`). Off by default: a view that draws nobody pays nothing. */
  readonly look?: boolean
  /** The words a person reads for a key in a notice, such as the label of its field: `{ towels: 'Towels' }`. A key with no label reads as itself. A page can also name them (`notre.state.labels`). */
  readonly labels?: Labels
}

/** Somebody who looks at the panel; `mine` is a view of the person of this one, on another tab or device. */
export interface Looking extends PanelWatcher {
  readonly mine: boolean
}

export interface SharedPanel {
  readonly history: Pick<ReturnType<typeof makeHistory>, 'command' | 'run' | 'status'>
  /** What to draw: the latest at once, then each change. `loaded` is false until the first values came or are known to be missing. */
  readonly values: Stream.Stream<{ readonly loaded: boolean; readonly values: Readonly<Record<string, Schema.Json>> }>
  /** Shows the value at once and saves it. Returns when it is shown, not when it is saved. `pressed: false`: no person pressed for it. */
  readonly set: (key: string, value: Schema.Json, options?: { readonly pressed?: boolean }) => Effect.Effect<void>
  readonly remove: (key: string, options?: { readonly pressed?: boolean }) => Effect.Effect<void>
  /** Shows the values at once and saves them all together, or none of them (a box and its label). */
  readonly setTogether: (values: ReadonlyArray<readonly [string, Schema.Json]>, options?: { readonly pressed?: boolean }) => Effect.Effect<void>
  /** Names the keys in the words a person reads in a notice (`labels`), from now on; a key with none reads as itself. */
  readonly setLabels: (labels: Labels) => Effect.Effect<void>
  /** Saves again, as one group, the values of the notice that gave way: over the newer ones, from their revisions now. */
  readonly useMine: Effect.Effect<void>
  /** Drops the values that gave way: nothing is saved. */
  readonly dismissGaveWay: Effect.Effect<void>
  /** The one thing to tell the person about their changes, null while there is nothing to tell. */
  readonly notice: Stream.Stream<PanelNotice | null>
  /** The line that says how votes are seen (`shared` values), null while the kind keeps them private or has none. */
  readonly ballot: Stream.Stream<string | null>
  /** The other views that look at the panel and where each is, with `look`; always empty without it. */
  readonly people: Stream.Stream<ReadonlyArray<Looking>>
  /** Where this view is now, for the others; sent ten times a second at most, the latest always. Nothing without `look`. */
  readonly show: (at: PlaceInPanel | null) => Effect.Effect<void>
}

type State = SubscriptionRef.SubscriptionRef<PanelState>

/** One per connection and panel, so two views of a tab show a change at once and their calls keep one order. */
const sessions = new WeakMap<TransportClient, Map<string, State>>()

/** How long the first values may take before nothing is drawn as nothing. */
const patience = '3 seconds'
/** How long after a failure the same is tried again when nothing else says that it may work now. */
const retryAfter = '30 seconds'
/** Without an answer the server decides, at the first change. */
const rightsPatience = '5 seconds'

const until = (state: State, test: (state: PanelState) => boolean) => SubscriptionRef.changes(state).pipe(Stream.filter(test), Stream.runHead, Effect.asVoid)

/** The panels whose changes closing the tab would lose now: this browser keeps no copy of them. */
const unsaved = new Set<State>()
let warning = false

/** Asks the browser to confirm leaving while a panel has changes that a closed tab would lose (Figma, Google Docs). */
const warnBeforeLeaving = () => {
  if (warning || typeof globalThis.window === 'undefined') return
  warning = true
  globalThis.window.addEventListener('beforeunload', event => {
    if (unsaved.size > 0) event.preventDefault()
  })
}

/** The Web Lock a page holds while it sends as this writer. */
const lockOf = (scope: string, name: string, writer: string) => `notrecode.shared-panels/${scope}/${name}/${writer}`
/**
 * The entry a panel's changes are kept under, per writer: two tabs of one panel never overwrite each other's, and the
 * page that kept them is known from the id.
 */
const keptId = (name: string, writer: string) => `${name} ${writer}`

/** Web Locks, undefined where the page has none: a page served over plain http has no `navigator.locks`, and some hosts give `null`. */
const navigatorLocks = (): LockManager | undefined => {
  const locks: LockManager | null | undefined = typeof globalThis.navigator === 'undefined' ? undefined : globalThis.navigator.locks
  return locks ?? undefined
}

/** Waits as long as it takes until no page holds the lock, and lets it go at once. Without Web Locks, nobody holds it. */
const freed = (lock: string): Effect.Effect<void> => {
  const locks = navigatorLocks()
  if (locks === undefined) return Effect.void
  return Effect.callback<void>((resume, signal) => {
    locks.request(lock, { signal }, () => resume(Effect.void)).catch(() => undefined)
  })
}

/**
 * Holds an entry for its writer as long as the scope is open. The lock tells a live page from one that is gone: another
 * tab of this person finds it held, and leaves that page's changes to it. Without Web Locks, nothing is held.
 */
const claimed = (lock: string): Effect.Effect<boolean, never, Scope.Scope> => {
  const locks = navigatorLocks()
  if (locks === undefined) return Effect.succeed(true)
  return Effect.acquireRelease(
    Effect.callback<{ readonly held: boolean; readonly release: () => void }>(resume => {
      let release = () => {}
      const done = new Promise<void>(resolve => {
        release = resolve
      })
      locks
        .request(lock, { signal: AbortSignal.timeout(claimPatience) }, () => {
          resume(Effect.succeed({ held: true, release }))
          return done
        })
        .catch(() => resume(Effect.succeed({ held: false, release })))
    }),
    ({ release }) => Effect.sync(release),
  ).pipe(Effect.map(({ held }) => held))
}

// Here and not beside the mark: only a page that shows a shared panel reads it, and the mark's own module loads with the page.
const marked = (scope: string) => {
  try {
    return globalThis.localStorage.getItem(KeptChanges.markKey(scope)) !== null
  } catch {
    return false
  }
}
/** Whether this page keeps nothing more for the person `scope` names: it was told, or the browser's mark says so. */
const signedOutFor = (scope: string) => signedOut.has(scope) || marked(scope)
/**
 * Each sign-out another page of this browser writes down, as the browser tells this page: the person's scope, or `''` when
 * the whole storage went. Outside a page nothing happens.
 */
const signOuts: Stream.Stream<string> =
  typeof globalThis.window === 'undefined'
    ? Stream.empty
    : Stream.merge(
        Stream.callback<string>(queue =>
          Stream.fromEventListener<StorageEvent>(globalThis.window, 'storage').pipe(
            Stream.filter(event => event.key === null || event.key.startsWith(KeptChanges.markPrefix)),
            Stream.runForEach(event => Queue.offer(queue, event.key === null ? '' : event.key.slice(KeptChanges.markPrefix.length))),
          ),
        ),
        Stream.callback<string>(queue =>
          Effect.suspend(() => {
            const channel = KeptChanges.toldChannel()
            if (channel === undefined) return Effect.void
            const heard = (message: MessageEvent) => Queue.offerUnsafe(queue, String(message.data))
            return Effect.acquireRelease(
              Effect.sync(() => channel.addEventListener('message', heard)),
              () => Effect.sync(() => channel.removeEventListener('message', heard)),
            )
          }),
        ),
      )

/**
 * Brings back what this browser kept of this panel, and keeps every unsent change from then on. Returns the writer: the
 * kept one when its entry came back, else a new one. An entry whose page still holds its writer (another tab of this
 * person, or the page before a reload that lets go late) waits aside, and this session sends it once that page is gone.
 */
const keepChanges = Effect.fnUntraced(function* (client: TransportClient, name: string, state: State) {
  const scope = scopeOf(client.participant)
  const now = yield* Clock.currentTimeMillis
  /** This panel's entries, one per writer that kept changes there; one the version before this kept sits under the bare name. */
  const entries = keptPanels.read(scope).filter(each => each.id === name || each.id.startsWith(keptId(name, '')))
  /** The entries this session holds, the first of them the one it sends as its own writer. */
  const taken: Array<{ readonly id: string; readonly body: KeptPanel }> = []
  /** The entries a live page still holds, each with the writer whose lock it still takes. */
  const waiting: Array<{ readonly id: string; readonly writer: string }> = []
  // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop -- the first entry to give up its writer lock is this session's writer: the claims are ordered, one lock at a time
  for (const entry of entries) {
    const id = keptId(name, entry.body.writer)
    // A change kept over a month ago is not the newest one: it goes, rather than over a value kept since.
    if (now - entry.at > keptFor || signedOutFor(scope)) {
      keptPanels.drop(scope, entry.id)
      continue
    }
    // Only a page that is gone lets its writer lock go: a live tab's changes are never taken while it lives.
    if (!(yield* claimed(lockOf(scope, name, entry.body.writer)))) {
      waiting.push({ id: entry.id, writer: entry.body.writer })
      continue
    }
    if (entry.id !== id) {
      // Kept under its panel's bare name by the version before this one: kept under its writer's now, so it counts once.
      if (!keptPanels.put(scope, { ...entry, id })) continue
      keptPanels.drop(scope, entry.id)
    }
    taken.push({ id, body: entry.body })
  }
  const [first] = taken
  let writer = Intent.fresh()
  if (first === undefined) {
    yield* claimed(lockOf(scope, name, writer))
  } else {
    writer = first.body.writer
    yield* SubscriptionRef.update(state, current => restored(current, first.body))
  }
  const save = Effect.gen(function* () {
    const current = SubscriptionRef.getUnsafe(state)
    const body = signedOutFor(scope) ? undefined : keptOf(current, writer)
    if (body === undefined) keptPanels.drop(scope, keptId(name, writer))
    const at = yield* Clock.currentTimeMillis
    const kept = body !== undefined && keptPanels.put(scope, { id: keptId(name, writer), person: client.participant.id, at, body })
    yield* SubscriptionRef.update(state, next => (next.kept === kept ? next : { ...next, kept }))
  })
  warnBeforeLeaving()
  yield* Effect.addFinalizer(() => Effect.sync(() => unsaved.delete(state)))
  yield* SubscriptionRef.changes(state).pipe(
    Stream.tap(current => Effect.sync(() => (isUnsaved(current) ? unsaved.add(state) : unsaved.delete(state)))),
    Stream.map(current => keptOf(current, writer)),
    Stream.changesWith((one, two) => Equal.equals(one, two)),
    Stream.runForEach(() => save),
    Effect.forkScoped,
  )
  // Another page of this browser signs the person out: this one keeps nothing more for them, from then on.
  yield* signOuts.pipe(
    Stream.filter(signed => signed === '' || signed === scope),
    Stream.runForEach(() => save),
    Effect.forkScoped,
  )
  // Taken over only once kept under this writer, so that no moment holds them nowhere.
  const takeOver = Effect.fnUntraced(function* (id: string) {
    const left = keptPanels.read(scope).find(each => each.id === id)
    const at = yield* Clock.currentTimeMillis
    if (left !== undefined && !signedOutFor(scope) && at - left.at <= keptFor) {
      yield* SubscriptionRef.update(state, current => inherited(current, left.body))
      yield* save
    }
    keptPanels.drop(scope, id)
  })
  // The changes of a page that is gone though this one did not have to wait for it: they come in as this writer's.
  for (const other of taken.slice(1)) yield* takeOver(other.id)
  for (const left of waiting) {
    yield* Effect.forkScoped(Effect.andThen(freed(lockOf(scope, name, left.writer)), takeOver(left.id)))
  }

  return { writer, save }
})

const isConnected = (client: TransportClient) => Effect.map(Stream.runHead(client.status), Option.contains('connected'))

/** Follows the panel while there is a connection, and again when the plugins changed or after a while when it failed. */
const follow = Effect.fnUntraced(function* (client: TransportClient, at: PanelPlace, state: State) {
  const generation = yield* SubscriptionRef.make<string | undefined>(undefined)
  yield* client.generations.pipe(
    Stream.runForEach(({ id }) => SubscriptionRef.set(generation, String(id))),
    Effect.forkScoped,
  )
  const watch = Effect.gen(function* () {
    while (true) {
      // Before the watch starts, so plugins that change while it fails are not missed.
      const seen = SubscriptionRef.getUnsafe(generation)
      // What this tab already applied: the feed then answers with what came after it, and a full list only when it cannot.
      const since = sinceOf(SubscriptionRef.getUnsafe(state))
      const error: PanelError | undefined = yield* client.stream(sharedPanelsWatch, since === undefined ? at : { ...at, since }).pipe(
        Stream.runForEach(element => SubscriptionRef.update(state, now => received(now, element))),
        Effect.match({ onFailure: failure => failure, onSuccess: () => undefined }),
      )
      yield* SubscriptionRef.update(state, now => unfollowed(now, error))
      const otherPlugins = SubscriptionRef.changes(generation).pipe(
        Stream.filter(id => id !== seen),
        Stream.runHead,
      )
      yield* Effect.raceFirst(otherPlugins, Effect.sleep(retryAfter))
    }
  })
  // The client asks again by itself after a drop. The watch is still started anew here, so that its first element is
  // always read after this state knows of the new connection, and never counts for the one before.
  yield* client.status.pipe(
    Stream.map(status => status === 'connected'),
    Stream.changes,
    Stream.tap(connected => SubscriptionRef.update(state, now => connection(now, connected))),
    Stream.switchMap(connected => (connected ? Stream.fromEffectDrain(watch) : Stream.empty)),
    Stream.runDrain,
  )
})

const isAccess = Schema.is(Schema.Struct({ enforced: Schema.Boolean, rights: Schema.Array(Schema.String) }))

/** Asks once whether the person may write in the thread. Only a clear "no" counts; for another owner the server decides. */
const askRights = Effect.fnUntraced(function* (client: TransportClient, thread: string | undefined, state: State) {
  if (thread === undefined) return yield* SubscriptionRef.update(state, now => rights(now, true))
  yield* until(state, now => now.fresh)
  const access = yield* client
    .invokeById('threads.access', { thread }, { readOnly: true, maxAge: 10_000 })
    .pipe(Effect.timeoutOption(rightsPatience), Effect.orElseSucceed(Option.none))
  const mayWrite = !(Option.isSome(access) && isAccess(access.value) && access.value.enforced && !access.value.rights.includes('edit'))
  yield* SubscriptionRef.update(state, now => rights(now, mayWrite))
})

const HistoryAction = Schema.Literals(['undo', 'redo', 'pause', 'resume'])
type Conflict = NonNullable<SharedPanelRefused['conflict']>

// One stack pair per session. A step contains only acknowledgements from this connection.
// Reversing the appended revisions in turn gives redo its order, including repeated keys.
const makeHistory = (client: TransportClient, at: PanelPlace, state: State, captureTimeout = 500) => {
  const undo: number[][] = []
  const redo: number[][] = []
  const lock = Semaphore.makeUnsafe(1)
  let panel: string | undefined
  let paused = false
  let last: number | undefined
  const record = (saved: typeof sharedPanelsSet.output.Type, now: number) => {
    if (!saved.revisions?.length) return
    if (panel !== saved.panel) {
      panel = saved.panel
      undo.length = 0
      last = undefined
    }
    redo.length = 0
    const step = undo.at(-1)
    if (step && last !== undefined && (paused || now - last < captureTimeout)) step.push(...saved.revisions)
    else undo.push([...saved.revisions])
    last = now
  }

  const run = (action: typeof HistoryAction.Type) =>
    until(state, now => !isPending(now) || !now.connected || now.paused || now.ended).pipe(
      Effect.andThen(
        lock.withPermits(1)(
          Effect.gen(function* () {
            const conflicts: Conflict[] = []
            const current = SubscriptionRef.getUnsafe(state)
            if (isPending(current)) return yield* Effect.fail('Wait for panel changes to save and try again.')
            last = undefined
            if (action === 'pause' || action === 'resume') {
              paused = action === 'pause'
              return conflicts
            }
            const [source, destination] = action === 'undo' ? ([undo, redo] as const) : ([redo, undo] as const)
            const step = source.at(-1)
            if (!step || !panel || current.panel !== panel) return conflicts
            const reverse: number[] = []
            while (step.length) {
              const revision = step.at(-1)
              if (revision === undefined) break
              const result = yield* client.invoke(sharedPanelsUndo, { ...at, panel, revision }).pipe(
                Effect.catch(error => {
                  if (error instanceof SharedPanelRefused && error.conflict) {
                    conflicts.push(error.conflict)
                    return Effect.succeed(undefined)
                  }
                  return Effect.fail(describeError(error))
                }),
              )
              if (result?.saved) {
                if (!reverse.length) destination.push(reverse)
                reverse.push(result.revision)
              }
              step.pop()
            }
            source.pop()

            return conflicts
          }),
        ),
      ),
    )
  const command = Command.make('SharedPanelHistory', { args: { action: HistoryAction } }, ({ action }) =>
    run(action).pipe(
      Effect.match({
        onSuccess: conflicts => ({ _tag: 'HistoryApplied' as const, conflicts }),
        onFailure: message => ({ _tag: 'HistoryFailed' as const, message }),
      }),
    ),
  )
  return { lock, record, run, command, status: Effect.sync(() => ({ canUndo: undo.length > 0, canRedo: redo.length > 0, paused })) }
}
const histories = new WeakMap<State, ReturnType<typeof makeHistory>>()

const sendCall = Effect.fn('shared-panel send')(function* (
  client: TransportClient,
  at: PanelPlace,
  writer: string,
  state: State,
  call: Call,
  merge: Merge | undefined,
) {
  yield* Effect.annotateCurrentSpan({ kind: at.kind, count: call.count, changes: call.changes.size })
  const { startsFrom } = SubscriptionRef.getUnsafe(state)
  const input = {
    ...at,
    history: true,
    changes: wireChanges(call, startsFrom),
    ...(call.together ? { together: true } : {}),
    write: { client: writer, count: call.count },
  }
  const answer = client.invoke(sharedPanelsSet, input).pipe(
    Effect.tap(saved => Effect.map(Clock.currentTimeMillis, now => histories.get(state)?.record(saved, now))),
    Effect.match({
      onSuccess: saved => (now: PanelState) => answered(now, call, saved, merge),
      onFailure: error => (now: PanelState) => refused(now, call, error),
    }),
  )
  // The client keeps a change that is asked for without a connection and sends it later as if it was new, and then it
  // would win over a newer one. So the call ends here when the connection goes, and is sent again as a lost one.
  const dropped = client.status.pipe(
    Stream.filter(status => status !== 'connected'),
    Stream.runHead,
    Effect.as((now: PanelState) => refused(now, call, new Disconnected({ message: 'the connection dropped' }))),
  )
  const history = histories.get(state)
  const send = Effect.raceFirst(dropped, answer)
  yield* SubscriptionRef.update(state, yield* history ? history.lock.withPermits(1)(send) : send)
})

/** Sends what waits, one call at a time. Each call is kept before it goes, so a reload sends it again with its count. */
const sendAll = Effect.fnUntraced(function* (
  client: TransportClient,
  at: PanelPlace,
  state: State,
  merge: Merge | undefined,
  kept: { readonly writer: string; readonly save: Effect.Effect<void> },
) {
  const { writer, save } = kept
  while (true) {
    yield* until(state, now => isReady(now) || now.paused)
    const { paused, fulls } = SubscriptionRef.getUnsafe(state)
    if (paused) {
      yield* Effect.raceFirst(
        until(state, now => !now.paused),
        Effect.sleep(retryAfter),
      )
      yield* SubscriptionRef.update(state, now => ({ ...now, paused: false }))
    } else if (yield* isConnected(client)) {
      const call = yield* SubscriptionRef.modify(state, take)
      if (call !== undefined) yield* save
      if (call !== undefined) yield* sendCall(client, at, writer, state, call, merge)
    } else {
      // The connection went and this state does not know it yet.
      yield* until(state, now => !now.connected || now.fulls > fulls)
    }
  }
})

/** Runs until no view is open and nothing waits, longer than the view that started it: closing one loses no change. */
const runSession = (client: TransportClient, at: PanelPlace, name: string, state: State, merge: Merge | undefined, end: Effect.Effect<void>) =>
  Effect.gen(function* () {
    yield* Effect.forkScoped(follow(client, at, state))
    yield* Effect.forkScoped(askRights(client, at.thread, state))
    yield* Effect.forkScoped(Effect.andThen(Effect.sleep(patience), SubscriptionRef.update(state, waitedLong)))
    // Nothing is sent before the kept changes are back: they were made first. A tab that cannot keep them still sends.
    const kept = yield* keepChanges(client, name, state).pipe(
      Effect.catchDefect(defect =>
        Effect.as(Effect.logWarning('shared panel changes are not kept in this browser; they are sent as usual', defect), {
          writer: Intent.fresh(),
          save: Effect.void,
        }),
      ),
    )
    yield* Effect.forkScoped(sendAll(client, at, state, merge, kept))
    let ended = false
    while (!ended) {
      yield* until(state, isIdle)
      // A view may have opened since, and then the session goes on.
      ended = yield* SubscriptionRef.modify(state, now => (isIdle(now) ? [true, { ...now, ended: true }] : [false, now]))
    }
    yield* end
  }).pipe(Effect.scoped)

/** Counts one more view of the panel, and starts its session when there is none. */
const join = Effect.fnUntraced(function* (client: TransportClient, options: PanelOptions) {
  const at: PanelPlace = {
    ...(options.thread === undefined ? {} : { thread: options.thread }),
    ...(options.project === undefined ? {} : { project: options.project }),
    kind: options.kind,
    id: options.id,
  }
  const mine = sessions.get(client) ?? new Map<string, State>()
  sessions.set(client, mine)
  const name = JSON.stringify([at.thread ?? null, at.project ?? null, at.kind, at.id])
  while (true) {
    const made = yield* SubscriptionRef.make({ ...emptyPanel, startsFrom: options.startsFrom ?? null })
    const state = mine.get(name) ?? made
    mine.set(name, state)
    const joined = yield* SubscriptionRef.modify(state, now => (now.ended ? [false, now] : [true, { ...now, views: now.views + 1 }]))
    const forget = Effect.sync(() => {
      if (mine.get(name) === state) mine.delete(name)
    })
    // The first view's merge serves the session: every view of one kind shares its code.
    if (joined) {
      const history = histories.get(state) ?? makeHistory(client, at, state, options.captureTimeout)
      histories.set(state, history)
      if (state === made) yield* Effect.forkDetach(runSession(client, at, name, state, options.merge, forget))

      return { state, history }
    }
    yield* forget
  }
})

/** How often this view tells where it is, at most: the server holds a view to the same. */
const showEvery = '100 millis'

/** Where this view is, and how many times it was asked to tell it: the count tells a new place from the same one. */
interface Wanted {
  readonly at: PlaceInPanel | null
  readonly count: number
}

interface Room {
  readonly session: string | null
  readonly people: ReadonlyArray<PanelWatcher>
}

const lookedAt = (room: Room, element: typeof sharedPanelsLook.output.Type): Room =>
  element._tag === 'People'
    ? { ...room, people: element.people }
    : { ...room, people: room.people.map(each => (each.session === element.session ? { ...each, at: element.at } : each)) }

/**
 * Looks at the panel while there is a connection, as a new session each time, and tells where this view is: again after
 * each join, since a new session starts with no place.
 */
const lookAt = Effect.fnUntraced(function* (
  client: TransportClient,
  at: PanelPlace,
  room: SubscriptionRef.SubscriptionRef<Room>,
  wanted: SubscriptionRef.SubscriptionRef<Wanted>,
) {
  const look = Effect.gen(function* () {
    while (true) {
      const session = Intent.fresh()
      yield* SubscriptionRef.set(room, { session, people: [] })
      yield* client.stream(sharedPanelsLook, { ...at, session }).pipe(
        Stream.runForEach(element => SubscriptionRef.update(room, now => lookedAt(now, element))),
        Effect.ignore,
      )
      yield* SubscriptionRef.set(room, { session: null, people: [] })
      yield* Effect.sleep(retryAfter)
    }
  })
  const tell = Effect.gen(function* () {
    let toldSession: string | null = null
    let toldCount = -1
    while (true) {
      const next = yield* Stream.runHead(
        Stream.zipLatest(SubscriptionRef.changes(room), SubscriptionRef.changes(wanted)).pipe(
          Stream.filter(([now, place]) => now.session !== null && now.people.length > 0 && (now.session !== toldSession || place.count !== toldCount)),
        ),
      )
      if (Option.isNone(next)) return
      const [now, place] = next.value
      if (now.session === null) continue
      toldSession = now.session
      toldCount = place.count
      if (place.count > 0) yield* client.invoke(sharedPanelsShow, { ...at, session: now.session, at: place.at }).pipe(Effect.ignore)
      yield* Effect.sleep(showEvery)
    }
  })
  yield* Effect.forkScoped(tell)
  yield* client.status.pipe(
    Stream.map(status => status === 'connected'),
    Stream.changes,
    Stream.switchMap(connected =>
      connected ? Stream.fromEffectDrain(look) : Stream.fromEffectDrain(SubscriptionRef.set(room, { session: null, people: [] })),
    ),
    Stream.runDrain,
  )
})

/**
 * The one step a look-only panel offers (ask council, 30 Dec, ^pgask9dr): its words, the same on a board, a card and a
 * page, and the ask itself.
 */
export class AskToEdit {
  static readonly label = 'Ask to edit'
  /** The button's words while the ask is sent. */
  static readonly busy = 'Asking…'
  /** The line that replaces the notice once the ask was sent. */
  static readonly asked = 'Asked to edit. Those who may share this thread are told.'
  /**
   * The one notice a look-only board, card or page draws: its text and Ask to edit on one short row in the quiet
   * warning tone, wrapping below only when the text cannot fit (orchestrator, 30 Dec: "one shared piece for this notice
   * everywhere"). Once asked it says so and offers nothing; `onAsk: null` (nothing owns the panel) offers nothing either.
   */
  static readonly notice = <M>(
    h: Html.H<M>,
    options: { readonly marker: string; readonly text: string; readonly status: 'idle' | 'asking' | 'asked' | 'failed'; readonly onAsk: M | null },
  ) =>
    Notice.view(h, {
      tone: 'warning',
      marker: options.marker,
      layout: 'line',
      text: options.status === 'asked' ? AskToEdit.asked : options.text,
      actions:
        options.onAsk === null || options.status === 'asked'
          ? []
          : [{ label: AskToEdit.label, onPress: options.onAsk, primary: true, busyLabel: AskToEdit.busy }],
      busy: options.status === 'asking',
    })
  /**
   * Asks those who may share `thread` to let this person edit it: the view passes members' request operation
   * (`threads.request`), called by id with kind `write` so a view does not import members. Fails with the refusal in
   * the page's words and its next step (when to ask again, or that members is off).
   */
  static readonly request = Effect.fn('edit ask send')(function* (operation: string, thread: string) {
    const client = yield* KernelClient
    yield* client.invokeById(operation, { thread, kind: 'write' }).pipe(Effect.mapError(describeError))
  })
  /**
   * Tells the page an ask to edit `thread` was sent, so whatever pointed at Ask to edit on its cards stops (orchestrator,
   * 30 Dec: once asked, a hint naming the button points at nothing). In-page only, like members' audience signal.
   */
  static readonly sent = (thread: string) =>
    Effect.sync(() => {
      for (const listener of askListeners) listener(thread)
    })
  /** One signal each time this page sends an ask to edit `thread`. */
  static readonly sentOn = (thread: string): Stream.Stream<void> =>
    Stream.callback<string>(queue =>
      Effect.acquireRelease(
        Effect.sync(() => {
          const listener = (asked: string) => Queue.offerUnsafe(queue, asked)
          askListeners.add(listener)
          return listener
        }),
        listener => Effect.sync(() => askListeners.delete(listener)),
      ),
    ).pipe(
      Stream.filter(asked => thread !== '' && asked === thread),
      Stream.as(undefined),
    )
}

const askListeners = new Set<(thread: string) => void>()

/**
 * Opens a panel whose values everybody who looks at it shares (`sharePanel` declares its kind on the server). A change
 * is shown at once; saving it, sending it again after a lost connection and giving way to a newer one happen here.
 */
export const openSharedPanel = Effect.fnUntraced(function* (at: PanelOptions): Effect.fn.Return<SharedPanel, never, KernelClient | Scope.Scope> {
  // The page's one connection: two islands that show the same panel share its session.
  const client = Connection.of(yield* KernelClient)
  const { state, history } = yield* Effect.acquireRelease(join(client, at), joined =>
    SubscriptionRef.update(joined.state, now => ({ ...now, views: now.views - 1 })),
  )
  if (at.labels !== undefined) {
    const named = at.labels
    yield* SubscriptionRef.update(state, now => labelled(now, named))
  }

  const change = Effect.fnUntraced(function* (key: string, value: Schema.Json | undefined, pressed: boolean) {
    const connected = yield* isConnected(client)
    yield* SubscriptionRef.update(state, now =>
      changed(now, key, { ...(value === undefined ? {} : { value }), held: !pressed || !connected || !isLive(now) }, pressed),
    )
  })
  const room = yield* SubscriptionRef.make<Room>({ session: null, people: [] })
  const wanted = yield* SubscriptionRef.make<Wanted>({ at: null, count: 0 })
  if (at.look === true) {
    const place: PanelPlace = {
      ...(at.thread === undefined ? {} : { thread: at.thread }),
      ...(at.project === undefined ? {} : { project: at.project }),
      kind: at.kind,
      id: at.id,
    }
    yield* Effect.forkScoped(lookAt(client, place, room, wanted))
  }

  return {
    history,
    people: SubscriptionRef.changes(room).pipe(
      Stream.map(now => {
        const self = now.people.find(each => each.session === now.session)?.person
        return now.people.flatMap(each => (each.session === now.session ? [] : [{ ...each, mine: each.person === self }]))
      }),
      Stream.changesWith((one, two) => Equal.equals(one, two)),
    ),
    show: place => (at.look === true ? SubscriptionRef.update(wanted, now => ({ at: place, count: now.count + 1 })) : Effect.void),
    values: SubscriptionRef.changes(state).pipe(
      Stream.map(shownValues),
      Stream.changesWith((one, two) => Equal.equals(one, two)),
    ),
    set: (key, value, options) => change(key, value, options?.pressed ?? true),
    remove: (key, options) => change(key, undefined, options?.pressed ?? true),
    setTogether: Effect.fnUntraced(function* (values, options) {
      const pressed = options?.pressed ?? true
      const connected = yield* isConnected(client)
      yield* SubscriptionRef.update(state, now =>
        changedTogether(
          now,
          values.map(([key, value]) => [key, { value, held: !pressed || !connected || !isLive(now) }] as const),
          pressed,
          true,
        ),
      )
    }),
    useMine: Effect.gen(function* () {
      const connected = yield* isConnected(client)
      yield* SubscriptionRef.update(state, now => useMineState(now, connected))
    }),
    setLabels: labels => SubscriptionRef.update(state, now => labelled(now, labels)),
    dismissGaveWay: SubscriptionRef.update(state, dismissGaveWay),
    notice: SubscriptionRef.changes(state).pipe(
      Stream.map(noticeOf),
      Stream.changesWith((one, two) => Equal.equals(one, two)),
    ),
    ballot: SubscriptionRef.changes(state).pipe(
      Stream.map(ballotOf),
      Stream.changesWith((one, two) => Equal.equals(one, two)),
    ),
  }
})

/** Who the page follows and, when they are in a panel of the kind asked for, which one; `id: null` while they are elsewhere. */
export interface FollowedIn {
  readonly participant: string
  readonly id: string | null
}

/**
 * What the page's two follow attributes say to a view of `kind`: nobody (`null`), somebody outside a panel of this kind,
 * or somebody in the panel `id`.
 */
export const followedOf = (participant: string, shared: string, kind: string): FollowedIn | null => {
  if (participant === '') return null
  const space = shared.indexOf(' ')
  const id = space > 0 && shared.slice(0, space) === kind ? shared.slice(space + 1) : ''
  return { participant, id: id === '' ? null : id }
}

/**
 * Who the page follows, read from `<html>` once and at each change, for an open view of a shared panel of `kind`: it
 * shows what the followed one looks at, and never opens itself (D2). Outside a page it is nobody, and nothing changes.
 */
export const followedIn = (kind: string): Stream.Stream<FollowedIn | null> =>
  Stream.callback<FollowedIn | null>(queue =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const root = typeof globalThis.document === 'undefined' ? undefined : globalThis.document.documentElement
        const read = () =>
          Queue.offerUnsafe(queue, followedOf(root?.getAttribute(followingAttribute) ?? '', root?.getAttribute(followingSharedAttribute) ?? '', kind))
        const observer = typeof MutationObserver === 'undefined' ? undefined : new MutationObserver(read)
        if (root !== undefined) observer?.observe(root, { attributes: true, attributeFilter: [followingAttribute, followingSharedAttribute] })
        read()
        return observer
      }),
      observer => Effect.sync(() => observer?.disconnect()),
    ),
  ).pipe(Stream.changesWith((one, two) => one?.participant === two?.participant && one?.id === two?.id))
