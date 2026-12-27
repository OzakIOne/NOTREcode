import type { OperationDef } from '@notrecode/kernel/operation'
import { CurrentInvocation, type Invocation, withInvocation } from '@notrecode/kernel/invocation'
import { Kernel, type KernelShape } from '@notrecode/kernel/kernel-service'
import { type MessagesEvent, messagesList, messagesWatch, type ThreadsEvent, threadsList, threadsWatch } from '@notrecode/threads/contracts'
import { layerStaticTokens, serve } from '@notrecode/transport'
import { connect } from '@notrecode/transport/client'
import { Effect, Schedule, Stream, SubscriptionRef } from 'effect'
import { Socket } from 'effect/socket'

/** One person's connection: what a client reads and follows through it, and the switch that takes it away. */
export type Wire = {
  readonly threads: (input: typeof threadsList.input.Type) => Effect.Effect<typeof threadsList.output.Type, unknown>
  readonly messages: (input: typeof messagesList.input.Type) => Effect.Effect<typeof messagesList.output.Type, unknown>
  /** Both watches resume from their last cursor after `down`, and fail when the server refuses them. */
  readonly watchThreads: (input: typeof threadsWatch.input.Type) => Stream.Stream<ThreadsEvent, unknown>
  readonly watchMessages: (input: typeof messagesWatch.input.Type) => Stream.Stream<MessagesEvent, unknown>
  readonly up: Effect.Effect<void>
  readonly down: Effect.Effect<void>
}

/** A connection inside the process: `down` ends the kernel's streams, `up` opens them again where they stopped. */
export const localWire = (kernel: KernelShape, who: Invocation) =>
  Effect.gen(function* () {
    const linked = yield* SubscriptionRef.make(true)
    const until = (state: boolean) =>
      SubscriptionRef.changes(linked).pipe(
        Stream.filter(value => value === state),
        Stream.runHead,
      )
    const follow = <I, A, E>(operation: OperationDef<I, A, E, 'subscription'>, input: I): Stream.Stream<A, unknown> =>
      Stream.suspend(() => {
        let cursor: string | undefined

        return Stream.suspend(() => kernel.stream(operation, cursor === undefined ? input : (operation.resume?.from(input, cursor) ?? input))).pipe(
          Stream.provideService(CurrentInvocation, who),
          Stream.interruptWhen(until(false)),
          Stream.tap(event => Effect.sync(() => void (cursor = operation.resume?.cursor(event) ?? cursor))),
          Stream.concat(Stream.drain(Stream.fromEffect(until(true)))),
          Stream.forever,
        )
      })

    return {
      threads: input => kernel.invoke(threadsList, input).pipe(withInvocation(who)),
      messages: input => kernel.invoke(messagesList, input).pipe(withInvocation(who)),
      watchThreads: input => follow(threadsWatch, input),
      watchMessages: input => follow(messagesWatch, input),
      up: SubscriptionRef.set(linked, true),
      down: SubscriptionRef.set(linked, false),
    } satisfies Wire
  })

/** Nothing listens there: a client that is away dials it and is refused at once. */
const nowhere = 'ws://127.0.0.1:1'

/** The kernel behind a real server, and connections to it over real WebSockets with the real client's own resume. */
export const socketWires = (kernel: KernelShape, people: ReadonlyArray<Invocation>) =>
  Effect.gen(function* () {
    const server = yield* serve({ expose: [threadsList.id, threadsWatch.id, messagesList.id, messagesWatch.id], port: 0 }).pipe(
      Effect.provideService(Kernel, kernel),
      Effect.provide(layerStaticTokens(new Map(people.map(who => [`${who.participant.id}-token`, { participant: who.participant, scope: {} }])))),
    )
    const dial = yield* Socket.WebSocketConstructor

    return (who: Invocation) =>
      Effect.gen(function* () {
        let away = false
        const sockets = new Set<ReturnType<typeof dial>>()
        const client = yield* connect(server.wsUrl, { token: `${who.participant.id}-token`, reconnect: Schedule.spaced('5 millis') }).pipe(
          Effect.provideService(Socket.WebSocketConstructor, (url, options) => {
            const socket = dial(away ? nowhere : url, options)
            sockets.add(socket)
            socket.addEventListener('close', () => sockets.delete(socket))
            return socket
          }),
        )

        return {
          threads: input => client.invoke(threadsList, input),
          messages: input => client.invoke(messagesList, input),
          watchThreads: input => client.stream(threadsWatch, input),
          watchMessages: input => client.stream(messagesWatch, input),
          up: Effect.sync(() => void (away = false)),
          down: Effect.sync(() => {
            away = true
            for (const socket of sockets) socket.close()
          }),
        } satisfies Wire
      })
  })
