import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { type Invocation, withInvocation } from '@notrecode/kernel/invocation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { whenLoaded } from '@notrecode/kernel/when-loaded'
import { threadsPlugin } from '@notrecode/threads'
import { threadsPersonWaits } from '@notrecode/threads/facts'
import { Effect, PubSub, Stream } from 'effect'
import { membersAdd, orgsCreate, threadsShare, threadsUnshare } from '../src/contracts.ts'
import { makeMembersPlugin } from '../src/plugin.ts'
import { alice, bob, carol, createThread, database, open, root } from './harness.ts'

type Wait = typeof threadsPersonWaits.output.Type

/** A plugin whose questions hold a turn, merged in as `browser-use` does: the threads that wait when it opens, then each change. */
const asking = Effect.gen(function* () {
  const waiting = new Set<string>()
  const changes = yield* PubSub.unbounded<Wait>()
  const plugin = definePlugin({
    id: 'fixture-asks',
    version: '1.0.0',
    setup: Effect.succeed([
      whenLoaded(
        contribute(threadsPersonWaits).around({
          name: 'fixture-waits',
          wrap: next => input =>
            Stream.merge(
              next(input),
              Stream.unwrap(
                Effect.map(PubSub.subscribe(changes), subscription =>
                  Stream.concat(Stream.fromIterable([...waiting].map(threadId => ({ threadId, waits: true }))), Stream.fromSubscription(subscription)),
                ),
              ),
            ),
        }),
      ),
    ]),
  })
  const say = (threadId: string, waits: boolean) =>
    Effect.suspend(() => {
      if (waits) waiting.add(threadId)
      else waiting.delete(threadId)
      return PubSub.publish(changes, { threadId, waits })
    })

  return { plugin, say }
})

/** `acme` with alice a member and bob a viewer; carol is in no organization. One thread everyone in `acme` reads, one only alice does. */
const acme = Effect.gen(function* () {
  const { plugin, say } = yield* asking
  const kernel = yield* makeKernelWithBus([threadsPlugin, makeMembersPlugin({ owners: ['root'] }), plugin])
  yield* kernel.invoke(orgsCreate, { id: 'acme', name: 'Acme' }).pipe(withInvocation(root))
  yield* kernel.invoke(membersAdd, { org: 'acme', participant: 'alice', role: 'member' }).pipe(withInvocation(root))
  yield* kernel.invoke(membersAdd, { org: 'acme', participant: 'bob', role: 'viewer' }).pipe(withInvocation(root))
  const shared = (yield* createThread(kernel, alice, 'Shared')).id
  const hidden = (yield* createThread(kernel, alice, 'Private')).id
  yield* kernel.invoke(threadsUnshare, { thread: hidden }).pipe(withInvocation(alice))
  const follow = (who: Invocation) => open(kernel.stream(threadsPersonWaits, {}), who)

  return { kernel, say, shared, hidden, follow }
})

describe('the threads that wait on a plugin’s question', () => {
  it.effect('names, when it opens, only the waiting threads the caller may read', () =>
    Effect.gen(function* () {
      const { say, shared, hidden, follow } = yield* acme
      yield* say(hidden, true)
      yield* say(shared, true)

      const viewer = yield* follow(bob)
      assert.deepStrictEqual(yield* viewer.take, { threadId: shared, waits: true }, 'the private thread waited first and is not named')
      for (const reader of [alice, root]) {
        const all = yield* follow(reader)
        assert.deepStrictEqual([(yield* all.take).threadId, (yield* all.take).threadId], [hidden, shared], reader.participant.id)
      }
    }).pipe(Effect.scoped, Effect.provide(database)),
  )

  it.effect('names, at each later change, only the threads the caller may read at that moment', () =>
    Effect.gen(function* () {
      const { kernel, say, shared, hidden, follow } = yield* acme
      yield* say(shared, true)
      const viewer = yield* follow(bob)
      assert.deepStrictEqual(yield* viewer.take, { threadId: shared, waits: true })

      yield* say(hidden, true)
      yield* say(hidden, false)
      yield* say(shared, false)
      assert.deepStrictEqual(yield* viewer.take, { threadId: shared, waits: false }, 'nothing of the private thread came between')

      yield* kernel.invoke(threadsUnshare, { thread: shared }).pipe(withInvocation(alice))
      yield* kernel.invoke(threadsShare, { thread: hidden, with: 'bob', rights: ['read'] }).pipe(withInvocation(alice))
      yield* say(shared, true)
      yield* say(hidden, true)
      assert.deepStrictEqual(yield* viewer.take, { threadId: hidden, waits: true }, 'the one taken away is silent, the one shared is named')
    }).pipe(Effect.scoped, Effect.provide(database)),
  )

  it.effect('names none to a person of no organization, until a thread is shared with them', () =>
    Effect.gen(function* () {
      const { kernel, say, shared, hidden, follow } = yield* acme
      yield* say(shared, true)
      yield* say(hidden, true)
      const outsider = yield* follow(carol)
      const granted = (yield* createThread(kernel, alice, 'For carol')).id
      yield* kernel.invoke(threadsShare, { thread: granted, with: 'carol', rights: ['read'] }).pipe(withInvocation(alice))
      yield* say(granted, true)
      assert.deepStrictEqual(yield* outsider.take, { threadId: granted, waits: true })
    }).pipe(Effect.scoped, Effect.provide(database)),
  )
})
