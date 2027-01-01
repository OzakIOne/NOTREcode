import { type Cause, Effect, Equal, Fiber, Match, Option, Queue, Schema, type Scope, Stream, SubscriptionRef } from 'effect'
import { type PageFollowPlace, PageStateLabels, PageStateOn, type PageStatePort, PageStateSet, type PageStateValues } from './sandboxed-page.ts'
import type { SharedPanel } from './shared-panel.ts'

/**
 * What connects `notre.state` in sandboxed frames to one shared panel: an agent's page in a thread and a plugin's
 * sandboxed panel speak the same protocol (`page-state-script.ts`), so both are answered here.
 */
export interface StatePort {
  readonly port: PageStatePort
  /** False once a frame was drawn without its scripts, so nothing on it can be saved; true again when one attaches. */
  readonly scriptsRun: Stream.Stream<boolean>
}

interface Frame {
  readonly post: (message: PageStateValues | PageFollowPlace) => void
  /** False once it is detached: then nothing is posted to it any more. */
  live: boolean
  /** It got its first values. */
  answered: boolean
  /** The last set of this frame that was handled. */
  seen: number
  /** What the frame was last sent, by key. Keys are written by a page or a plugin, so never a plain object. */
  known: Map<string, Schema.Json | undefined>
  /** Per key, the post that first showed a change the frame did not make itself. */
  changed: Map<string, number>
  /** The number of the last values message posted to this frame. */
  posts: number
}

type Job =
  | { readonly _tag: 'Asked'; readonly frame: Frame }
  | { readonly _tag: 'Set'; readonly frame: Frame; readonly set: PageStateSet }
  | { readonly _tag: 'Labels'; readonly labels: Readonly<Record<string, string>> }
  | { readonly _tag: 'Changed' }
  | { readonly _tag: 'Scripts'; readonly run: boolean }

const decodeOn = Schema.decodeUnknownOption(PageStateOn)
const decodeSet = Schema.decodeUnknownOption(PageStateSet)
const decodeLabels = Schema.decodeUnknownOption(PageStateLabels)

const differences = (known: Map<string, Schema.Json | undefined>, values: Readonly<Record<string, Schema.Json>>) => {
  const keys = new Set([...known.keys(), ...Object.keys(values)])
  const changed: Array<string> = []
  for (const key of keys) if (!Equal.equals(known.get(key), values[key])) changed.push(key)
  return changed
}

/**
 * Answers the frames of one shared panel. The panel is named by whoever opened it, never by what a frame sends: a frame
 * chooses a key and a value, never another panel. `receive` takes a message first, for what a view adds to the
 * protocol (a page's errors and prepared messages); it answers whether it took it.
 */
export const openStatePort = Effect.fnUntraced(function* (
  panel: SharedPanel,
  options: {
    // oxlint-disable-next-line antislop/no-unknown-parameters -- the decoder entry: a frame may post anything, and `receive` decodes it
    readonly receive?: (data: unknown) => boolean
    /** Where the person followed is inside the page, or null while nobody is followed here: the frames scroll there. */
    readonly followed?: Stream.Stream<PageFollowPlace | null>
  } = {},
): Effect.fn.Return<StatePort, never, Scope.Scope> {
  // One queue for all frames, so what the inline frame set is in the panel before the full screen frame is answered.
  const jobs = yield* Queue.unbounded<Job, Cause.Done>()
  const scriptsRun = yield* SubscriptionRef.make(true)
  const asked = new Set<Frame>()
  // The frames that are attached now, and the place followed now: a frame that attaches later is told it at once.
  const attached = new Set<Frame>()
  let followed: PageFollowPlace | null = null

  // The values are read at every post: an element of the stream may be older than a set just handled, and sent beside
  // the count of that set it would make a tick jump back.
  const post = (frames: Iterable<Frame>) =>
    Effect.map(Stream.runHead(panel.values), now => {
      // Before that there is nothing to answer with, and the change to `loaded` posts to everybody who asked.
      if (Option.isNone(now) || !now.value.loaded) return
      const values = now.value.values
      for (const frame of frames) {
        if (!frame.live) continue
        frame.answered = true
        const number = frame.posts + 1
        for (const key of differences(frame.known, values)) frame.changed.set(key, number)
        frame.posts = number
        frame.known = new Map(Object.entries(values))
        frame.post({ type: 'notre.state-values', post: number, seen: frame.seen, values })
      }
    })

  const handle = (job: Job): Effect.Effect<void> =>
    Match.valueTags(job, {
      Asked: ({ frame }) => {
        if (frame.live) asked.add(frame)
        return post([frame])
      },
      Set: ({ frame, set }) => {
        if (set.n <= frame.seen) return Effect.void
        return Effect.gen(function* () {
          const now = yield* Stream.runHead(panel.values)
          if (Option.isSome(now) && now.value.loaded) {
            const next = frame.posts + 1
            for (const key of differences(frame.known, now.value.values)) frame.changed.set(key, next)
          }
          const changedAt = frame.changed.get(set.key)
          const stale = !set.pressed && changedAt !== undefined && changedAt > set.at
          if (!stale) {
            yield* panel.set(set.key, set.value, { pressed: set.pressed })
            frame.known.set(set.key, set.value)
            frame.changed.delete(set.key)
          }
          frame.seen = set.n
          yield* post([frame])
        })
      },
      Labels: ({ labels }) => panel.setLabels(labels),
      Changed: () => post(asked),
      Scripts: ({ run }) => SubscriptionRef.set(scriptsRun, run),
    })

  yield* panel.values.pipe(
    Stream.runForEach(() => Queue.offer(jobs, { _tag: 'Changed' })),
    Effect.forkScoped,
  )
  const handling = yield* Stream.fromQueue(jobs).pipe(Stream.runForEach(handle), Effect.forkScoped)
  if (options.followed !== undefined) {
    // Called from the followed stream only: it posts to the frames attached now, and a frame attached later gets it in `attach`.
    yield* options.followed.pipe(
      Stream.runForEach(next =>
        Effect.sync(() => {
          followed = next
          if (next !== null) for (const frame of attached) if (frame.live) frame.post(next)
        }),
      ),
      Effect.forkScoped,
    )
  }
  // Added after the panel was opened, so it runs first: what the frames sent is given to the panel before this view of
  // it closes, and the panel saves it afterwards.
  yield* Effect.addFinalizer(() => Effect.andThen(Queue.end(jobs), Fiber.await(handling)))

  return {
    // Called from event listeners, so these only put something into the queue.
    port: {
      attach: send => {
        const frame: Frame = { post: send, live: true, answered: false, seen: 0, known: new Map(), changed: new Map(), posts: 0 }
        Queue.offerUnsafe(jobs, { _tag: 'Scripts', run: true })
        attached.add(frame)
        if (followed !== null) send(followed)
        return {
          receive: data => {
            if (options.receive?.(data) === true) return
            if (Option.isSome(decodeOn(data))) {
              Queue.offerUnsafe(jobs, { _tag: 'Asked', frame })
              return
            }
            const labels = decodeLabels(data)
            if (Option.isSome(labels)) {
              Queue.offerUnsafe(jobs, { _tag: 'Labels', labels: labels.value.labels })
              return
            }
            const set = decodeSet(data)
            // A frame that has no values yet cannot know what it changes.
            if (Option.isSome(set) && frame.answered) Queue.offerUnsafe(jobs, { _tag: 'Set', frame, set: set.value })
          },
          detach: () => {
            frame.live = false
            asked.delete(frame)
            attached.delete(frame)
          },
        }
      },
      withoutScripts: () => {
        Queue.offerUnsafe(jobs, { _tag: 'Scripts', run: false })
      },
    },
    scriptsRun: SubscriptionRef.changes(scriptsRun),
  }
})
