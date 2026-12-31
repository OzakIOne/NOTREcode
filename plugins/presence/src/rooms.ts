import { type EventBusShape, EventTopic } from '@notrecode/events-bus'
import { contribute, type EachContribution } from '@notrecode/kernel/contribution'
import { CurrentInvocation } from '@notrecode/kernel/invocation'
import { invoke, type Kernel } from '@notrecode/kernel/kernel-service'
import { whenLoaded } from '@notrecode/kernel/when-loaded'
import { Clock, Duration, Effect, Fiber, PubSub, Schema, Scope, Sink, Stream } from 'effect'
import { type PresenceError, type PresenceDenied, PresenceInputInvalid, presenceIdOf } from './contracts/heartbeat.ts'
import {
  presenceRoomCheck,
  presenceRoomJoin,
  presenceRoomKinds,
  presenceRoomLeave,
  presenceRoomBroadcast,
  presenceRoomSet,
  presenceRoomWatch,
  PresenceValueRefused,
  type Room,
  type RoomPerson,
  type RoomState,
} from './contracts/rooms.ts'

/**
 * Presence rooms (plan 36). The room state sits behind one small `RoomHub` per process. A hub applies its own changes at
 * once and publishes each one on the events bus (`presence.rooms`); every other hub on the same home applies the notices
 * it reads, so a watcher in one process sees a value set in another. Values are not stored: the bus carries them and
 * a hub keeps them in memory only while the connection is in the room.
 *
 * The topic is `onDisk: false` (plan 36 PC3): on a home whose bus writes to disk (`sqlite`), a room value never reaches
 * the table, so room values stay in the process that made them: a watcher in another process does not see them there.
 * Thread membership comes from the same SQLite leases as presence.list.
 *
 * Coalescing (PC4): a connection's value is replaced whole on each send, but a change reaches the watchers at most
 * once per `intervalMillis`. A send that comes too soon leaves one pending flush that carries the newest value, so the
 * last value always goes out. The coalescing runs on the sending hub, so the bus carries at most one notice per send.
 */

type Json = typeof Schema.Json.Type

/** The default of `maxPerSecond` for a room kind that declares none, and for an undeclared kind. */
const defaultMaxPerSecond = 10

/** A room's key: the four fields of `Room`, as one string the hub and its watchers compare. */
const roomKeyOf = (room: Room) => JSON.stringify([room.scope, room.owner, room.kind, room.id])

/**
 * One change of a connection's place in a room, as the bus carries it. `origin` names the hub that made the change, so
 * that hub does not apply its own notice a second time. A `drop` carries no value.
 */
const RoomNotice = Schema.Struct({
  origin: Schema.String,
  kind: Schema.Literals(['put', 'drop', 'event']),
  room: Schema.String,
  participant: Schema.String,
  session: Schema.String,
  value: Schema.NullOr(Schema.Json),
})
const roomsTopic = EventTopic.make({ name: 'presence.rooms', schema: RoomNotice, onDisk: false })

interface Member {
  readonly participant: string
  readonly session: string
  value: Json | null
  lastSentAt: number
  readonly eventTimes: number[]
  flush: Fiber.Fiber<void, never> | undefined
}

type Notice = typeof RoomNotice.Type
type Change = string | Notice

export interface RoomHub {
  readonly dropThread: (input: { thread: string; participant: string; session: string }) => Effect.Effect<boolean>
  /** Whether a connection is in the room. */
  readonly has: (room: string, participant: string, session: string) => Effect.Effect<boolean>
  /** Joins a connection or replaces its value; the change reaches the watchers at most once per `intervalMillis`. */
  readonly put: (input: {
    readonly room: string
    readonly participant: string
    readonly session: string
    readonly value: Json | null
    readonly intervalMillis: number
  }) => Effect.Effect<void>
  /** Removes a connection and its value; `false` when it was not in the room. */
  readonly drop: (input: { readonly room: string; readonly participant: string; readonly session: string }) => Effect.Effect<boolean>
  /** Who is in the room now, with each value. */
  readonly people: (room: string) => Effect.Effect<ReadonlyArray<RoomPerson>>
  readonly broadcast: (notice: Omit<Notice, 'origin' | 'kind'>, maxPerSecond: number, leased: boolean) => Effect.Effect<void, PresenceInputInvalid>
  readonly changes: PubSub.PubSub<Change>
}

/**
 * The rooms of the home, as this process sees them, with their pending flushes forked into `scope` so no send outlives
 * the plugin. The hub publishes each change it makes on `bus` and applies the notices of every other hub on the bus.
 */
export const makeRoomHub = Effect.fn('presence rooms')(function* (bus: EventBusShape) {
  const scope = yield* Effect.scope
  const changes = yield* PubSub.unbounded<Change>()
  const rooms = new Map<string, Map<string, Member>>()
  const keyOf = (participant: string, session: string) => JSON.stringify([participant, session])
  /** Names this hub on the bus: its own notices come back to it and are skipped. */
  const origin = globalThis.crypto.randomUUID()

  /** The member of a connection in a room, joined on first sight. */
  const memberOf = (room: string, participant: string, session: string) => {
    let members = rooms.get(room)
    if (members === undefined) {
      members = new Map()
      rooms.set(room, members)
    }
    const key = keyOf(participant, session)
    let member = members.get(key)
    if (member === undefined) {
      member = { participant, session, value: null, lastSentAt: Number.NEGATIVE_INFINITY, eventTimes: [], flush: undefined }
      members.set(key, member)
    }
    return member
  }

  const send = (room: string, member: Member, now: number) => {
    member.lastSentAt = now
    return Effect.andThen(
      bus.publish(roomsTopic, { origin, kind: 'put', room, participant: member.participant, session: member.session, value: member.value }),
      Effect.asVoid(PubSub.publish(changes, room)),
    )
  }

  const flushLater = (room: string, member: Member, delayMillis: number) =>
    Effect.gen(function* () {
      yield* Effect.sleep(Duration.millis(delayMillis))
      member.flush = undefined
      yield* send(room, member, yield* Clock.currentTimeMillis)
    }).pipe(Effect.forkIn(scope))

  /** Applies a notice another hub published: it changes this hub's rooms and its watchers hear it, with no coalescing. */
  const apply = (notice: typeof RoomNotice.Type) =>
    Effect.gen(function* () {
      if (notice.origin === origin) return
      if (notice.kind === 'event') {
        yield* PubSub.publish(changes, notice)
        return
      }
      if (notice.kind === 'drop') {
        const members = rooms.get(notice.room)
        const key = keyOf(notice.participant, notice.session)
        if (members === undefined || !members.delete(key)) return
        if (members.size === 0) rooms.delete(notice.room)
      } else {
        memberOf(notice.room, notice.participant, notice.session).value = notice.value
      }
      yield* PubSub.publish(changes, notice.room)
    })

  // Subscribed before the hub answers anything, so no notice of another hub that follows a change here is missed.
  const notices = yield* bus.subscribe(roomsTopic)
  yield* notices.pipe(
    Stream.runForEach(delivery => (delivery._tag === 'Event' ? apply(delivery.value) : Effect.void)),
    Effect.forkIn(scope),
  )

  const hub: RoomHub = {
    dropThread: ({ thread, participant, session }) => hub.drop({ room: threadKey(thread), participant, session }),
    broadcast: (input, maxPerSecond, leased) =>
      Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis
        const member = leased ? memberOf(input.room, input.participant, input.session) : rooms.get(input.room)?.get(keyOf(input.participant, input.session))
        if (!member) return yield* new PresenceInputInvalid({ message: 'The connection left the room.', hint: 'Join again with `presence.room.join`.' })

        // Reserve a slot before yielding to the bus. Only timestamps live with the member.
        const times = member.eventTimes
        while (times[0] !== undefined && times[0] <= now - 1_000) times.shift()
        if (times.length >= maxPerSecond)
          return yield* new PresenceInputInvalid({ message: 'Room event rate exceeded.', hint: 'too many events in this room; wait a moment' })
        times.push(now)
        const notice = { ...input, origin, kind: 'event' } as const
        yield* bus.publish(roomsTopic, notice)
        yield* PubSub.publish(changes, notice)
      }),
    has: (room, participant, session) => Effect.sync(() => rooms.get(room)?.has(keyOf(participant, session)) === true),
    put: input =>
      Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis
        const member = memberOf(input.room, input.participant, input.session)
        member.value = input.value
        // A flush already waiting carries this value too: one pending send per connection.
        if (member.flush !== undefined) return
        if (now - member.lastSentAt >= input.intervalMillis) {
          yield* send(input.room, member, now)
          return
        }
        member.flush = yield* flushLater(input.room, member, member.lastSentAt + input.intervalMillis - now)
      }),
    drop: input =>
      Effect.gen(function* () {
        const members = rooms.get(input.room)
        const key = keyOf(input.participant, input.session)
        const member = members?.get(key)
        if (members === undefined || member === undefined) return false
        members.delete(key)
        if (members.size === 0) rooms.delete(input.room)
        if (member.flush !== undefined) yield* Fiber.interrupt(member.flush)
        yield* bus.publish(roomsTopic, {
          origin,
          kind: 'drop',
          room: input.room,
          participant: input.participant,
          session: input.session,
          value: null,
        })
        yield* PubSub.publish(changes, input.room)

        return true
      }),
    people: room =>
      Effect.sync(() =>
        Array.from(rooms.get(room)?.values() ?? [], member => ({ participant: member.participant, session: member.session, value: member.value })),
      ),
    changes,
  }

  return hub
})

/** A room kind's declared rules, as the check answers them. */
interface RoomCheckAnswer {
  readonly accepted: boolean
  readonly expects: string
  readonly maxPerSecond: number
}

/** The undeclared kind: a point `{x, y}` or null, which every program can draw. */
const Point = Schema.Struct({ x: Schema.Number, y: Schema.Number })
const decodePoint = Schema.decodeUnknownOption(Schema.NullOr(Point))

/** Answers a value's fit for an undeclared room kind. */
const genericCheck = (input: { readonly value?: Json | undefined }): RoomCheckAnswer => ({
  accepted: input.value === undefined || decodePoint(input.value)._tag === 'Some',
  expects: 'a point {"x": number, "y": number}, or null',
  maxPerSecond: defaultMaxPerSecond,
})

/**
 * Declares a room kind as data, beside the value Schema it checks with: the kind's plugin, what a value is in words, and
 * how fast it may send (`maxPerSecond`, the default 10). A value its Schema refuses is refused with a typed error that
 * names `expects`. Put what it returns in the plugin's list of contributions; without the presence plugin it does nothing.
 */
export const presenceRoomKind = (options: {
  readonly kind: string
  /** The id of the plugin that declares it. */
  readonly plugin: string
  /** What a value of this kind is, in words: the refusal names it. */
  readonly expects: string
  /** The Schema of one value; `undefined` takes any JSON. */
  readonly event?: Schema.Decoder<unknown>
  readonly value?: Schema.Decoder<unknown>
  readonly maxPerSecond?: number
}): ReadonlyArray<EachContribution> => {
  const maxPerSecond = options.maxPerSecond ?? defaultMaxPerSecond
  const declared = { kind: options.kind, plugin: options.plugin, expects: options.expects, maxPerSecond }
  const check = (input: { readonly event?: Json | undefined; readonly value?: Json | undefined }) =>
    Effect.gen(function* () {
      const schema = input.event === undefined ? options.value : options.event
      const payload = input.event === undefined ? input.value : input.event
      if (payload === undefined || schema === undefined) return { accepted: true, expects: options.expects, maxPerSecond } satisfies RoomCheckAnswer
      const accepted = yield* Schema.decodeUnknownEffect(schema)(payload).pipe(
        Effect.as(true),
        Effect.orElseSucceed(() => false),
      )

      return { accepted, expects: input.event === undefined ? options.expects : 'an event matching the room kind', maxPerSecond } satisfies RoomCheckAnswer
    })

  return [
    whenLoaded(
      contribute(presenceRoomKinds).finalize({
        name: `presence-room-kind-${options.kind}`,
        map: kinds => Effect.succeed([...kinds, declared]),
      }),
    ),
    whenLoaded(contribute(presenceRoomCheck).impl({ name: `presence-room-check-${options.kind}`, match: { keys: [options.kind] }, run: check })),
  ]
}

/** The check every undeclared kind gets: a point or null. */
export const genericCheckImpl = contribute(presenceRoomCheck).impl({
  name: 'generic',
  strength: 'default',
  run: input => Effect.succeed(genericCheck(input)),
})

const threadKey = (thread: string) => roomKeyOf({ scope: 'thread', kind: 'thread', owner: thread, id: thread })
const isThread = (room: Room) => room.scope === 'thread' && room.kind === 'thread' && room.id === room.owner
// A tab can reuse a session after expiry, even in a different process. Bind the
// ephemeral value to the lease that sent it, without persisting the value.
const decodeLeaseValue = Schema.decodeUnknownOption(Schema.Struct({ since: Schema.Number, value: Schema.Json }))
type LeaseError = typeof PresenceError.Type
interface RoomOptions {
  readonly serverMembers: (thread: string) => Stream.Stream<ReadonlyArray<RoomPerson & { readonly lease: number | null }>, LeaseError, Kernel>
  readonly joinThread: (input: { thread: string; session: string }) => Effect.Effect<number | null, LeaseError, Kernel>
  readonly leaseSince: (thread: string, session: string) => Effect.Effect<number | null, LeaseError, Kernel>
  readonly leaveThread: (input: { thread: string; session: string }) => Effect.Effect<unknown, LeaseError, Kernel>
  readonly hub: RoomHub
  /** Whether the caller may read a thread: fails with `PresenceDenied` when it may not. */
  readonly guard: (thread: string) => Effect.Effect<boolean, PresenceDenied, Kernel>
  /** The access-change notices of the members plugin: each one asks the read rights again. */
  readonly accessChanges: Effect.Effect<Stream.Stream<unknown>, never, Scope.Scope>
}

/** Join, set, leave and watch over the hub: the rights and the value checks, then the state. */
export const makeRoomOps = (options: RoomOptions) => {
  const { hub } = options
  const session = (input: { readonly session?: string | undefined }) => input.session ?? 'default'

  const localState = (room: Room) => Effect.map(hub.people(roomKeyOf(room)), (people): RoomState => ({ room, people: [...people] }))
  // The hub contributes only values. A delayed notice can never add a lease back.
  const together = (state: RoomState, members: ReadonlyArray<RoomPerson & { readonly lease: number | null }>): RoomState => ({
    room: state.room,
    people: members.map(({ lease, ...member }) => {
      if (lease === null) return member
      const sent = decodeLeaseValue(state.people.find(p => p.participant === member.participant && p.session === member.session)?.value)
      return { ...member, value: sent._tag === 'Some' && sent.value.since === lease ? sent.value.value : null }
    }),
  })
  const stateOf = (room: Room) =>
    Effect.gen(function* () {
      if (!isThread(room)) return yield* localState(room)
      const members = yield* Stream.runHead(options.serverMembers(room.owner))

      return together(yield* localState(room), members._tag === 'Some' ? members.value : [])
    })

  /** The room kind's answer to a value: its refusal, or the send rate it allows. */
  const admit = (room: Room, value: Json | undefined, field: 'event' | 'value' = 'value') =>
    Effect.gen(function* () {
      const answer = yield* invoke(presenceRoomCheck, value === undefined ? { kind: room.kind } : { kind: room.kind, [field]: value }).pipe(
        Effect.mapError(
          () =>
            new PresenceInputInvalid({
              message: `the room kind "${room.kind}" could not check its ${field}`,
              hint: 'Try again. `presence.room.kinds` names the plugin that declares the kind.',
            }),
        ),
      )
      if (!answer.accepted)
        return yield* new PresenceValueRefused({
          kind: room.kind,
          message: `the ${field} does not fit the "${room.kind}" room kind`,
          hint: `Send ${answer.expects}. \`presence.room.kinds\` names the plugin that declares the kind.`,
        })

      return answer.maxPerSecond
    })

  const join = (input: typeof presenceRoomJoin.input.Type) =>
    Effect.gen(function* () {
      const participant = presenceIdOf((yield* CurrentInvocation).participant)
      yield* options.guard(input.room.owner)
      const maxPerSecond = yield* admit(input.room, input.value)
      const since = isThread(input.room) ? yield* options.joinThread({ thread: input.room.owner, session: session(input) }) : undefined
      if (since === null) return yield* stateOf(input.room)
      if (since !== undefined && input.value == null) {
        yield* hub.dropThread({ thread: input.room.owner, participant, session: session(input) })
        return yield* stateOf(input.room)
      }
      yield* hub.put({
        room: roomKeyOf(input.room),
        participant,
        session: session(input),
        value: since === undefined ? (input.value ?? null) : { since, value: input.value ?? null },
        intervalMillis: 1_000 / maxPerSecond,
      })

      return yield* stateOf(input.room)
    })

  const member = (input: typeof presenceRoomLeave.input.Type) =>
    Effect.gen(function* () {
      const participant = presenceIdOf((yield* CurrentInvocation).participant)
      yield* options.guard(input.room.owner)
      const room = roomKeyOf(input.room)
      const since = isThread(input.room) ? yield* options.leaseSince(input.room.owner, session(input)) : undefined
      if (since === null || (since === undefined && !(yield* hub.has(room, participant, session(input)))))
        return yield* new PresenceInputInvalid({
          message: 'the caller is not in this room',
          hint: 'Join it first with `presence.room.join`; send only from inside the room.',
        })

      return { sender: { room, participant, session: session(input) }, since }
    })

  const broadcast = Effect.fn('presence room event send')(function* (input: typeof presenceRoomBroadcast.input.Type) {
    const { sender, since } = yield* member(input)
    yield* Effect.annotateCurrentSpan('room.id', input.room.id)
    if (JSON.stringify(input.event).length > 4096)
      return yield* new PresenceInputInvalid({ message: 'Room event is too long', hint: 'Send at most 4096 JSON characters.' })
    const maxPerSecond = yield* admit(input.room, input.event, 'event')
    yield* hub.broadcast({ ...sender, value: input.event }, maxPerSecond, since !== undefined)
  })

  const set = (input: typeof presenceRoomSet.input.Type) =>
    Effect.gen(function* () {
      const { sender, since } = yield* member(input)
      const maxPerSecond = yield* admit(input.room, input.value)
      yield* hub.put({
        ...sender,
        value: since === undefined ? input.value : { since, value: input.value },
        intervalMillis: 1_000 / maxPerSecond,
      })

      return yield* stateOf(input.room)
    })

  const leave = (input: typeof presenceRoomLeave.input.Type) =>
    Effect.gen(function* () {
      const participant = presenceIdOf((yield* CurrentInvocation).participant)
      yield* options.guard(input.room.owner)
      if (isThread(input.room)) yield* options.leaveThread({ thread: input.room.owner, session: session(input) })
      else yield* hub.drop({ room: roomKeyOf(input.room), participant, session: session(input) })

      return yield* stateOf(input.room)
    })

  /**
   * The first state is read as the stream starts, then every change of the room follows it. The hub's subscription
   * lives as long as the stream. A right revoked while watching ends the stream with `PresenceDenied`: each access change
   * asks the owner's right again.
   */
  const watch = (input: typeof presenceRoomWatch.input.Type) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const key = roomKeyOf(input.room)
        yield* options.guard(input.room.owner)
        const participant = presenceIdOf((yield* CurrentInvocation).participant)
        const access = yield* options.accessChanges
        // Subscribed before the first state is read, so a change made between the two still reaches this watcher.
        const subscription = yield* PubSub.subscribe(hub.changes)
        const revoked = access.pipe(
          Stream.mapEffect(() => options.guard(input.room.owner)),
          Stream.drain,
        )
        const changes = Stream.fromSubscription(subscription)
        const visible = (change: Change) =>
          typeof change === 'string' ? change === key : change.room === key && (change.participant !== participant || change.session !== session(input))
        const withEvent = (state: RoomState, change: Notice) => ({
          ...state,
          event: { participant: change.participant, session: change.session, payload: change.value },
        })
        if (!isThread(input.room)) {
          const moved = changes.pipe(
            Stream.filter(visible),
            Stream.mapEffect(change => Effect.map(localState(input.room), state => (typeof change === 'string' ? state : withEvent(state, change)))),
          )
          return Stream.concat(Stream.fromEffect(localState(input.room)), Stream.merge(moved, revoked))
        }

        // Only snapshots can be repeated when a lease or run changes. Subscribe to
        // events before reading the initial snapshot and emit each independently.
        const events = yield* PubSub.subscribe(hub.changes)
        const moved = changes.pipe(
          Stream.filter(change => change === key),
          Stream.mapEffect(() => localState(input.room)),
        )
        const states = Stream.concat(Stream.fromEffect(localState(input.room)), Stream.merge(moved, revoked))
        const snapshots = Stream.zipLatestWith(states, options.serverMembers(input.room.owner), together)
        const [first, rest] = yield* Stream.peel(snapshots, Sink.head<RoomState>())
        if (first._tag === 'None') return Stream.empty
        let latest = first.value
        const messages = Stream.fromSubscription(events).pipe(Stream.filter((change): change is Notice => typeof change !== 'string' && visible(change)))
        const updates = Stream.merge(rest, messages).pipe(
          Stream.map(change => {
            if ('people' in change) {
              latest = change
              return change
            }
            return withEvent(latest, change)
          }),
        )

        return Stream.concat(Stream.succeed(first.value), updates)
      }),
    )

  return { broadcast, join, set, leave, watch }
}
