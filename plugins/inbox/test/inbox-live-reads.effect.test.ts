// @vitest-environment happy-dom
import { Component } from '@effect/ui'
import { BrowserHost } from '@effect/ui/html'
import { assert, describe, it } from '@effect/vitest'
import { PageTime } from '@notrecode/kernel-test/page-time'
import type { ConnectionStatus } from '@notrecode/transport/client'
import { IslandParams } from '@notrecode/web-plugin'
import { KernelClient } from '@notrecode/web-plugin/client'
import { Effect, Layer, Queue, Schema, Stream, SubscriptionRef } from 'effect'
import { inboxCounts, type InboxItem, inboxList } from '../src/contracts.ts'
import { InboxBell } from '../src/ui/bell.ts'
import { NotificationInbox } from '../src/ui/notifications.ts'

/**
 * The bell and the Notifications panel mounted in a page, against an inbox that keeps changing. Each change used to
 * restart the read in flight: with a change every 200 ms and a count that takes 300 ms, the server got 51 reads in 10 s,
 * answered one, and the pill never came. A page cut off meanwhile kept the count it drew before, as `inbox.changes`
 * replays nothing.
 */

const row = (title: string): InboxItem => ({
  id: title,
  participant: { id: 'alice', kind: 'human', installation: null },
  thread: null,
  runId: null,
  kind: 'finished',
  needsYou: false,
  title,
  body: '',
  url: null,
  source: null,
  status: 'unread',
  createdAt: 0,
  updatedAt: 0,
  seenAt: null,
  archivedAt: null,
  snooze: null,
  expiresAt: null,
  resolvedAt: null,
  resolution: null,
  notification: null,
})

const ViewInput = Schema.Struct({ view: Schema.String })

/** A server whose inbox has as many unread rows as it had changes; a read takes `takes` milliseconds, by its number. */
const inbox = (takes: (read: number, view: string) => number) =>
  Effect.gen(function* () {
    const events = yield* Queue.unbounded<object>()
    const status = yield* SubscriptionRef.make<ConnectionStatus>('connected')
    const streams: Array<string> = []
    const seen = { changes: 0, asked: 0, answered: 0, streams }
    const client = KernelClient.of({
      participant: { id: 'alice', kind: 'human' },
      invoke: (operation, input) =>
        Effect.gen(function* () {
          const badge = seen.changes
          const view = Schema.is(ViewInput)(input) ? input.view : ''
          if (operation.id === inboxCounts.id) seen.asked += 1
          yield* Effect.delay(
            Effect.sync(() => {
              if (operation.id === inboxCounts.id) seen.answered += 1
            }),
            takes(seen.asked, view),
          )
          const answer =
            operation.id === inboxList.id
              ? { items: [row(`${view} ${badge}`)] }
              : { unread: badge, needsYou: 0, forYou: badge, needsAction: 0, agents: 0, badge, byKind: [], badgeTabs: ['for-you'] }

          return yield* Schema.decodeUnknownEffect(operation.output)(answer).pipe(Effect.orDie)
        }),
      invokeById: () => Effect.succeed({}),
      stream: operation => {
        streams.push(operation.id)

        return Stream.fromQueue(events).pipe(Stream.mapEffect(event => Schema.decodeUnknownEffect(operation.output)(event).pipe(Effect.orDie)))
      },
      generations: Stream.empty,
      status: SubscriptionRef.changes(status),
      nextAttempt: Stream.empty,
      retryNow: Effect.void,
      protocol: Effect.succeed(2),
      backlog: Effect.succeed({ streams: 0, queued: 0 }),
    })
    const element = yield* Effect.acquireRelease(
      Effect.sync(() => document.body.appendChild(document.createElement('div'))),
      created => Effect.sync(() => created.remove()),
    )

    return {
      seen,
      status,
      client,
      element,
      pill: () => element.querySelector('[data-badge="open-notifications"]')?.textContent ?? 'no pill',
      change: Effect.suspend(() => {
        seen.changes += 1
        return Queue.offer(events, {})
      }),
    }
  })

const bell = InboxBell.pipe(Component.provide(Layer.succeed(IslandParams, IslandParams.of({ compact: 'true' }))))

const freshBell = (takes: (read: number) => number) =>
  Effect.gen(function* () {
    globalThis.localStorage.clear()
    const page = yield* inbox(takes)
    yield* BrowserHost.mountEffect(bell, {}, page.element, { head: false }).pipe(Effect.provideService(KernelClient, page.client), PageTime.mounted)
    yield* PageTime.pass(1_000)

    return page
  })

describe('the bell in a page', () => {
  it.effect('shows newer counts while the inbox never stops changing, with fewer than half the reads, then the last one', () =>
    Effect.gen(function* () {
      const page = yield* freshBell(() => 300)
      yield* Effect.repeat(Effect.andThen(page.change, PageTime.pass(200)), { times: 49 })
      const during = `${page.pill()} after ${page.seen.changes} changes in 10 s; ${page.seen.asked} reads asked, ${page.seen.answered} answered`
      assert.isAtLeast(Number(page.pill()), 45, during)
      // One read of 300 ms and its 150 ms of quiet at a time: 10 s hold 22 of them, after the first.
      assert.isAtMost(page.seen.asked, 24, during)
      assert.isAtLeast(page.seen.answered, page.seen.asked - 1, during)
      yield* PageTime.pass(2300)
      assert.strictEqual(page.pill(), '50', during)
      assert.deepStrictEqual(page.seen.streams, ['inbox.changes'], 'the slim signal, never the inbox.watch snapshot')
    }).pipe(Effect.scoped),
  )

  it.effect('reads once per burst of changes', () =>
    Effect.gen(function* () {
      const page = yield* freshBell(() => 10)
      yield* page.change
      yield* page.change
      yield* PageTime.pass(50)
      yield* page.change
      yield* PageTime.pass(1_000)
      assert.deepStrictEqual([page.seen.asked, page.pill()], [2, '3'], 'the first read, then one for the three changes')
    }).pipe(Effect.scoped),
  )

  it.effect('reads once when a dropped connection is back, also when the cut left a read without an answer', () =>
    Effect.gen(function* () {
      const page = yield* freshBell(read => (read === 2 ? 3_600_000 : 10))
      yield* SubscriptionRef.set(page.status, 'reconnecting')
      yield* PageTime.pass(1_000)
      assert.strictEqual(page.seen.asked, 1, 'nothing to read while no server answers')
      yield* SubscriptionRef.set(page.status, 'connected')
      yield* PageTime.pass(1_000)
      assert.strictEqual(page.seen.asked, 2, 'one read once the server is back')
      // The connection drops under that read, which never answers; what changed meanwhile sent no event.
      page.seen.changes = 7
      yield* SubscriptionRef.set(page.status, 'reconnecting')
      yield* PageTime.pass(1_000)
      yield* SubscriptionRef.set(page.status, 'connected')
      // The lost read is given up after 15 s and tried again 2 s later.
      yield* PageTime.pass(18_000)
      assert.deepStrictEqual([page.seen.asked, page.pill()], [3, '7'])
    }).pipe(Effect.scoped),
  )
})

describe('the Notifications panel in a page', () => {
  it.effect('never shows the late answer of a tab the person left', () =>
    Effect.gen(function* () {
      const page = yield* inbox((_, view) => (view === 'for-you' ? 3000 : 500))
      const text = () => page.element.textContent ?? ''
      yield* BrowserHost.mountEffect(NotificationInbox, {}, page.element, { head: false }).pipe(
        Effect.provideService(KernelClient, page.client),
        PageTime.mounted,
      )
      yield* PageTime.pass(1_000)
      const tab = page.element.querySelector<HTMLElement>('[data-inbox-view="agents"]')
      assert.isNotNull(tab)
      tab?.click()
      yield* PageTime.pass(1_000)
      assert.include(text(), 'agents 0')
      yield* PageTime.pass(10_000)
      assert.include(text(), 'agents 0')
      assert.notInclude(text(), 'for-you 0')
    }).pipe(Effect.scoped),
  )
})
