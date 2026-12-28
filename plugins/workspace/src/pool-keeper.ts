import type { WireError } from '@notrecode/kernel/errors'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { Clock, Duration, Effect, Option, type Path, Queue, Schema } from 'effect'
import type { LandingSpare, SpareHeld } from './contracts.ts'
import type { PoolStore } from './pool-store.ts'
import type { Refilled } from './pool.ts'

/** How often the keeper looks when no thread took a folder: free space comes back, a landing check ends, main moves. */
const passEvery = '10 minutes'

/** A failed setup carries its output, and the board has one line for it. */
const maxReasonLength = 200

/**
 * How long a landing check may hold the pool before the board says so: it ends by itself, so a check that a pass of the
 * keeper overruns by minutes is work in progress, not news (owner, 27 Dec: the page stays quiet while all is well).
 */
const landingGrace = Duration.toMillis('10 minutes')

/** What holds the pool back, as the board draws it: two words, and the whole sentence a hover card or a press shows. */
const heldWords = {
  space: {
    reason: 'disk',
    text: 'Less than 8 GB free: free some space, or a new thread makes its own workspace the usual way.',
  },
  landing: { reason: 'landing', text: 'A landing check is running: the next spare workspace is made when it ends.' },
} as const satisfies Record<'space' | 'landing', SpareHeld>

const RunningLanders = Schema.Array(Schema.Struct({ ssh: Schema.String, state: Schema.String }))
const decodeLanders = Schema.decodeUnknownEffect(RunningLanders)
const decodeEntries = Schema.decodeUnknownEffect(Schema.Array(Schema.Unknown))

/** An installation that lands through no fleet queue has no lander to wait for. */
const isWithoutQueue = (error: WireError) => error._tag === 'OperationFailed' && JSON.stringify(error.error).includes('"LandingQueueUnavailable"')

const unreadable = (error: { readonly _tag: string }) => ({ message: `Whether a landing check runs here could not be read (${error._tag}).` })

/**
 * Whether a landing check runs on this machine: a lander of the fleet that is this host, or a landing this server runs
 * itself. Without the landing queue there is none; an answer that cannot be read fails, so nothing is made beside it.
 */
export const landingHere = Effect.gen(function* () {
  const kernel = yield* Kernel
  const has = (operation: string) => Effect.map(Effect.option(kernel.operation(operation)), Option.isSome)
  if (yield* has('landing.landers')) {
    const landers = yield* kernel.invokeEncoded('landing.landers', {}).pipe(
      Effect.catch(error => (isWithoutQueue(error) ? Effect.succeed([]) : Effect.fail(error))),
      Effect.flatMap(decodeLanders),
      Effect.mapError(unreadable),
    )
    if (landers.some(lander => lander.ssh === 'local' && lander.state === 'running')) return true
  }
  if (!(yield* has('integrations.list'))) return false
  const running = yield* kernel.invokeEncoded('integrations.list', { status: ['running'] }).pipe(Effect.flatMap(decodeEntries), Effect.mapError(unreadable))

  return running.length > 0
})

/** Keeps each project's spare workspaces at the size its setting asks for, and says how many wait and why no more do. */
export const makePoolKeeper = Effect.fn('workspace pool keeper make')(function* (deps: {
  readonly path: Path.Path
  readonly store: PoolStore
  /** Spare workspaces per project folder; a project it does not name has none. */
  readonly sizes: Readonly<Record<string, number>>
}) {
  const { path, store } = deps
  const sizes = new Map(Object.entries(deps.sizes).map(([project, size]) => [path.resolve(project), size]))
  const sizeOf = (project: string) => sizes.get(path.resolve(project)) ?? 0
  const used = yield* Queue.sliding<string>(16)
  /** Why one project falls short of its size, and since when: a reason that keeps holding keeps its first moment. */
  const held = new Map<string, { readonly held: SpareHeld; readonly since: number }>()
  /** Projects whose last refill failed. A setup that fails would fail every ten minutes: the next use tries again. */
  const failed = new Set<string>()

  /** The projects to look after: those with a size, and those whose folders are still to be cleared. */
  const projects = store
    .list()
    .pipe(
      Effect.map(folders => [...new Set([...[...sizes].flatMap(([project, size]) => (size > 0 ? [project] : [])), ...folders.map(folder => folder.project)])]),
    )

  /** Records why a project fell short, keeping the first moment its reason held so a lasting one counts from there. */
  const refuse = (project: string, next: SpareHeld, at: number) => {
    const previous = held.get(project)
    held.set(project, { held: next, since: previous?.held.reason === next.reason ? previous.since : at })
  }

  return {
    sizeOf,

    /** A thread took a folder of this project, or found none: the keeper makes the next one. */
    used: (project: string) => Queue.offer(used, project).pipe(Effect.asVoid),

    /** What the board says of a project; null when it keeps no spare workspace. */
    spare: Effect.fn('workspace pool spare')(function* (project: string) {
      const size = sizeOf(project)
      if (size === 0) return null
      const ready = (yield* store.list()).filter(folder => folder.project === path.resolve(project) && folder.state === 'ready').length
      if (ready >= size) return { size, ready, held: null } satisfies LandingSpare
      const reason = held.get(path.resolve(project))
      if (reason === undefined) return { size, ready, held: null } satisfies LandingSpare
      // A landing check passes by itself: one the keeper has not seen outlast a pass of its own says nothing yet.
      const now = yield* Clock.currentTimeMillis
      if (reason.held.reason === 'landing' && now - reason.since < landingGrace) return { size, ready, held: null } satisfies LandingSpare

      return { size, ready, held: reason.held } satisfies LandingSpare
    }),

    /** Runs until no project has a pool or a folder left to clear. `stopped` says that a next server does this now. */
    keep: Effect.fn('workspace pool keeper')(function* <E extends { readonly message: string }, R>(input: {
      readonly refill: (project: string) => Effect.Effect<Refilled, E, R>
      readonly stopped: Effect.Effect<boolean>
    }) {
      const refill = (project: string) =>
        Effect.gen(function* () {
          if (yield* input.stopped) return
          const at = yield* Clock.currentTimeMillis
          const refilled = yield* Effect.result(input.refill(project))
          if (refilled._tag === 'Success') {
            failed.delete(project)
            if (refilled.success.held === null) held.delete(project)
            else refuse(project, heldWords[refilled.success.held], at)
            return
          }
          const { message } = refilled.failure
          failed.add(project)
          refuse(project, { reason: 'setup', text: message.length <= maxReasonLength ? message : `${message.slice(0, maxReasonLength)}…` }, at)
          yield* Effect.logWarning('workspace pool: no spare workspace was made; the next new workspace of the project tries again', {
            project,
            error: message,
          })
        })
      const all = Effect.flatMap(projects, found =>
        Effect.forEach(
          found.filter(project => !failed.has(project)),
          refill,
          { discard: true },
        ),
      )
      yield* all
      while ((yield* projects).length > 0) {
        const next = yield* Queue.take(used).pipe(Effect.timeoutOption(passEvery))
        yield* Option.isSome(next) ? refill(next.value) : all
      }
    }),
  }
})
