// @vitest-environment happy-dom
import { BrowserHost } from '@effect/ui/html'
import { assert, beforeEach, describe, it } from '@effect/vitest'
import { agentEvents } from '@notrecode/agent-loop/contracts'
import { PageTime } from '@notrecode/kernel-test/page-time'
import { uiContextCards, uiContextCardsChanges } from '@notrecode/runtime-contracts/context-cards'
import { Disconnected } from '@notrecode/transport/client'
import { KernelClient } from '@notrecode/web-plugin/client'
import { Effect, PubSub, Schema, Stream, SubscriptionRef } from 'effect'
import { ContextColumn, rememberedCards } from '../src/web/views/context-column-component.ts'

/**
 * A thread's side cards mounted in a page, while the thread keeps working. Each change used to put the next read off by
 * half a second, so under constant work the cards stood still until the 30 s tick; and a read starts work on the server
 * (the Branch map's counts run `jj log`), so following the work must not mean a read for each change.
 */

const card = (threadId: string, change: number, unread: boolean) => ({
  id: 'host-open.where',
  plugin: 'host-open',
  title: 'Where',
  icon: null,
  needs: null,
  summary: unread ? null : `${threadId}-change-${change}.`,
  ...(unread ? { unread } : {}),
  delta: null,
  deltaTip: null,
  deltaShort: null,
  facts: [],
  rows: [],
  actions: [],
  island: null,
  strip: 'always',
})

const toolEnded = { _tag: 'Delivery', cursor: 1, event: { _tag: 'ToolFinished', runId: 'r1', threadId: 't1', step: 1, callId: 'c1', isError: false } }

/** How the server answers a read: after a while, never, or with "no time for this card". */
type Answers = 'soon' | 'never' | 'late'

interface Seen {
  changes: number
  asked: number
  answered: number
  answers: Answers
}

/** A server that takes 300 ms to answer the cards, or answers them with `answer`, and says each change through `by`. */
const serverOf = (by: 'cards' | 'tools', answer?: (input: typeof uiContextCards.input.Type) => Effect.Effect<ReadonlyArray<object>>) =>
  Effect.gen(function* () {
    const changes = yield* PubSub.unbounded<void>()
    const status = yield* SubscriptionRef.make<'connected' | 'reconnecting'>('connected')
    const generations = yield* SubscriptionRef.make({ id: 1, identity: 'g1', plugins: [], changes: { added: [], removed: [], changed: [] }, diagnostics: [] })
    const seen: Seen = { changes: 0, asked: 0, answered: 0, answers: 'soon' }
    const watched = by === 'cards' ? uiContextCardsChanges.id : agentEvents.id
    const sent: Schema.Json = by === 'cards' ? { card: 'host-open.where' } : toolEnded
    const read = Effect.fnUntraced(function* ({ threadId, cards }: typeof uiContextCards.input.Type) {
      const { answers, changes: at } = seen
      // The late cards asked for on their own are the same read going on, not another one.
      if (cards === undefined) seen.asked += 1
      if (answers === 'never') return yield* Effect.never

      return yield* Effect.delay(
        Effect.sync(() => {
          seen.answered += 1
          return [card(threadId, at, answers === 'late')]
        }),
        '300 millis',
      )
    })
    const client = KernelClient.of({
      participant: { id: 'alice', kind: 'human' },
      invoke: (operation, input) =>
        operation.id === uiContextCards.id
          ? Schema.decodeUnknownEffect(uiContextCards.input)(input).pipe(
              Effect.flatMap(input => (answer ?? read)(input)),
              Effect.flatMap(Schema.decodeUnknownEffect(operation.output)),
              Effect.orDie,
            )
          : Effect.fail(new Disconnected({ message: `this server does not serve ${operation.id}` })),
      invokeById: id => Effect.fail(new Disconnected({ message: `this server does not serve ${id}` })),
      stream: operation =>
        operation.id === watched
          ? Stream.fromPubSub(changes).pipe(Stream.mapEffect(() => Schema.decodeUnknownEffect(operation.output)(sent).pipe(Effect.orDie)))
          : Stream.never,
      generations: SubscriptionRef.changes(generations),
      status: SubscriptionRef.changes(status),
      nextAttempt: Stream.empty,
      retryNow: Effect.void,
      protocol: Effect.succeed(2),
      backlog: Effect.succeed({ streams: 0, queued: 0 }),
    })

    return {
      client,
      seen,
      change: Effect.suspend(() => {
        seen.changes += 1
        return PubSub.publish(changes, undefined)
      }),
      /** The connection drops and is back. */
      reconnect: SubscriptionRef.set(status, 'reconnecting').pipe(Effect.andThen(PageTime.pass(100)), Effect.andThen(SubscriptionRef.set(status, 'connected'))),
      /** The server's plugins are replaced (a settings write). */
      reload: SubscriptionRef.update(generations, at => ({ ...at, id: at.id + 1, identity: `g${at.id + 1}` })),
    }
  })

type Server = Effect.Success<ReturnType<typeof serverOf>>

/** One thread's column in a page of that server. */
const columnOf = (server: Server, { panel, threadId }: { readonly panel: string; readonly threadId: string }) =>
  Effect.gen(function* () {
    const element = yield* Effect.acquireRelease(
      Effect.sync(() => document.body.appendChild(document.createElement('div'))),
      created => Effect.sync(() => created.remove()),
    )
    const props = {
      panel,
      part: 'column',
      threadId,
      since: null,
      open: true,
      folds: { 'host-open.where': { open: true, attention: null }, 'x.jobs': { open: true, attention: null } },
      width: 320,
      phone: false,
      answering: false,
      arrangement: { order: [], hidden: [] },
    } as const
    yield* BrowserHost.mountEffect(ContextColumn, props, element, { head: false }).pipe(Effect.provideService(KernelClient, server.client), PageTime.mounted)

    return {
      element,
      drawn: () => /t\d+-change-\d+/u.exec(element.textContent)?.[0] ?? '',
      change: () => Number(/change-(\d+)/u.exec(element.textContent)?.[1] ?? -1),
      part: (name: string) => element.querySelector<HTMLElement>(`[data-part="${name}"]`),
    }
  })

const opened = (by: 'cards' | 'tools') =>
  Effect.gen(function* () {
    const server = yield* serverOf(by)
    const column = yield* columnOf(server, { panel: 'p1', threadId: 't1' })
    yield* PageTime.pass(3_000)
    assert.deepStrictEqual([column.drawn(), server.seen.asked], ['t1-change-0', 1], 'one read as it opens')

    return { ...server, column }
  })

const setVisibility = (state: 'hidden' | 'visible') =>
  Effect.sync(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state })
    document.dispatchEvent(new Event('visibilitychange'))
  })

beforeEach(() => rememberedCards.clear())

describe('the side cards while the thread never stops changing', () => {
  for (const [name, by] of [
    ['what a card watches changes', 'cards'],
    ['tool calls end', 'tools'],
  ] as const) {
    it.effect(`${name}: newer cards show during it, in few reads, and the last state after it`, () =>
      Effect.gen(function* () {
        const { change, seen, column } = yield* opened(by)
        yield* Effect.repeat(Effect.andThen(change, PageTime.pass(200)), { times: 49 })
        const during = `${column.drawn()} after ${seen.changes} changes in 10 s; ${seen.asked} reads asked, ${seen.answered} answered`
        assert.isAtLeast(column.change(), 30, during)
        assert.isAtMost(seen.asked, 7, during)
        assert.isAtLeast(seen.answered, seen.asked - 1, during)
        yield* PageTime.pass(2_300)
        assert.strictEqual(column.change(), 50, during)
      }).pipe(Effect.scoped),
    )
  }

  it.effect('one change alone is on screen within half a second', () =>
    Effect.gen(function* () {
      const { change, column } = yield* opened('cards')
      yield* Effect.andThen(change, PageTime.pass(500))
      assert.strictEqual(column.change(), 1)
    }).pipe(Effect.scoped),
  )

  it.effect('a change during a lost connection is read once the connection is back', () =>
    Effect.gen(function* () {
      const { seen, reconnect, column } = yield* opened('cards')
      seen.changes = 1
      yield* Effect.andThen(reconnect, PageTime.pass(3_000))
      assert.deepStrictEqual([column.change(), seen.asked], [1, 2])
    }).pipe(Effect.scoped),
  )

  it.effect('a change while the plugins were replaced is read once they are', () =>
    Effect.gen(function* () {
      const { seen, reload, column } = yield* opened('cards')
      seen.changes = 1
      yield* Effect.andThen(reload, PageTime.pass(3_000))
      assert.deepStrictEqual([column.change(), seen.asked], [1, 2])
    }).pipe(Effect.scoped),
  )

  it.effect('a change nobody announced is read within 30 s', () =>
    Effect.gen(function* () {
      const { seen, column } = yield* opened('cards')
      seen.changes = 1
      yield* PageTime.pass(30_000, 100)
      assert.deepStrictEqual([column.change(), seen.asked], [1, 2])
    }).pipe(Effect.scoped),
  )

  it.effect('a card the server had no time for is asked again after 10 s, and only while it has not answered', () =>
    Effect.gen(function* () {
      const server = yield* serverOf('cards')
      server.seen.answers = 'late'
      const column = yield* columnOf(server, { panel: 'p1', threadId: 't1' })
      yield* PageTime.pass(3_000)
      assert.deepStrictEqual([column.drawn(), server.seen.asked], ['', 1])
      server.seen.answers = 'soon'
      yield* PageTime.pass(8_000, 100)
      assert.deepStrictEqual([column.drawn(), server.seen.asked], ['t1-change-0', 2])
      yield* PageTime.pass(15_000, 100)
      assert.strictEqual(server.seen.asked, 2)
    }).pipe(Effect.scoped),
  )
})

describe('the side cards when the server does not answer', () => {
  it.effect('say why with Retry after 15 s, and draw once a later read answers', () =>
    Effect.gen(function* () {
      const server = yield* serverOf('cards')
      server.seen.answers = 'never'
      const column = yield* columnOf(server, { panel: 'p1', threadId: 't1' })
      yield* PageTime.pass(14_000, 100)
      assert.isNotNull(column.part('context-loading'))
      yield* PageTime.pass(1_500, 100)
      assert.match(column.part('context-failed')?.textContent ?? '', /did not answer within 15s/u)
      assert.isNull(column.part('context-loading'))
      server.seen.answers = 'soon'
      yield* PageTime.pass(5_000, 100)
      assert.deepStrictEqual([column.drawn(), column.part('context-failed')], ['t1-change-0', null], 'without a press')
    }).pipe(Effect.scoped),
  )

  it.effect('Retry reads at once, and loads instead of repeating the reason', () =>
    Effect.gen(function* () {
      const server = yield* serverOf('cards')
      server.seen.answers = 'never'
      const column = yield* columnOf(server, { panel: 'p1', threadId: 't1' })
      yield* PageTime.pass(20_000, 100)
      server.seen.answers = 'soon'
      const asked = server.seen.asked
      column.part('context-retry')?.click()
      yield* PageTime.pass(100)
      assert.strictEqual(server.seen.asked, asked + 1)
      assert.isNotNull(column.part('context-loading'))
      yield* PageTime.pass(500)
      assert.strictEqual(column.drawn(), 't1-change-0')
    }).pipe(Effect.scoped),
  )

  it.effect('one read without an answer keeps the cards drawn, and the next ones still run', () =>
    Effect.gen(function* () {
      const { change, seen, column } = yield* opened('cards')
      seen.answers = 'never'
      yield* Effect.andThen(change, PageTime.pass(16_000, 100))
      assert.deepStrictEqual([column.drawn(), column.part('context-failed')], ['t1-change-0', null])
      seen.answers = 'soon'
      yield* PageTime.pass(5_000, 100)
      assert.strictEqual(column.change(), 1)
    }).pipe(Effect.scoped),
  )
})

describe('the side cards while an action is at work', () => {
  it.effect('a slow card is drawn when it answers, and the card of the action is read each second meanwhile', () =>
    Effect.gen(function* () {
      let reread = 0
      const row = { label: 'dev', detail: null, value: null, state: null, since: null, new: false, divider: null, avatar: null, open: null, links: [] }
      const stop = { id: 'stop', title: 'Stop', icon: null, busy: 'Stopping…', command: 'page.x.stop', input: {}, primary: false, places: true, quiet: false }
      const jobs = { ...card('t1', 0, false), id: 'x.jobs', title: 'Jobs', summary: null, rows: [{ ...row, actions: [stop] }] }
      const server = yield* serverOf('cards', ({ cards }) => {
        if (cards === undefined) return Effect.delay(Effect.succeed([jobs, card('t1', 0, true)]), '100 millis')
        if (cards.includes(jobs.id)) reread += 1

        return cards.includes(jobs.id) ? Effect.delay(Effect.succeed([jobs]), '100 millis') : Effect.delay(Effect.succeed([card('t1', 0, false)]), '3 seconds')
      })
      const column = yield* columnOf(server, { panel: 'p1', threadId: 't1' })
      yield* PageTime.pass(500)
      const action = column.element.querySelector<HTMLElement>('[data-context-row-action="stop"]')
      assert.isNotNull(action)
      action?.click()
      yield* PageTime.pass(3_300)
      assert.strictEqual(column.element.querySelector('[data-busy]')?.textContent, 'Stopping…')
      assert.deepStrictEqual([column.drawn(), reread], ['t1-change-0', 3])
    }).pipe(Effect.scoped),
  )
})

describe('which side cards are read', () => {
  it.effect('a hidden tab reads nothing, and once when it is shown again', () =>
    Effect.gen(function* () {
      const { change, seen, column } = yield* opened('tools')
      yield* setVisibility('hidden')
      yield* Effect.repeat(Effect.andThen(change, PageTime.pass(2_000, 100)), { times: 19 })
      assert.deepStrictEqual([column.change(), seen.asked], [0, 1])
      yield* setVisibility('visible')
      yield* PageTime.pass(4_000, 100)
      assert.deepStrictEqual([column.change(), seen.asked], [20, 2])
    }).pipe(Effect.ensuring(setVisibility('visible')), Effect.scoped),
  )

  it.effect('a hidden tab leaves a lost connection and a change to its return, which reads once for both', () =>
    Effect.gen(function* () {
      const { change, seen, reconnect, column } = yield* opened('cards')
      yield* setVisibility('hidden')
      yield* Effect.andThen(change, Effect.andThen(reconnect, PageTime.pass(5_000, 100)))
      assert.deepStrictEqual([column.change(), seen.asked], [0, 1])
      yield* setVisibility('visible')
      yield* PageTime.pass(5_000, 100)
      assert.deepStrictEqual([column.change(), seen.asked], [1, 2])
    }).pipe(Effect.ensuring(setVisibility('visible')), Effect.scoped),
  )

  it.effect('a column opened in a hidden tab reads as soon as the tab is shown', () =>
    Effect.gen(function* () {
      yield* setVisibility('hidden')
      const server = yield* serverOf('cards')
      const column = yield* columnOf(server, { panel: 'p1', threadId: 't1' })
      yield* PageTime.pass(40_000, 100)
      assert.deepStrictEqual([server.seen.asked, column.part('context-failed')], [0, null])
      yield* setVisibility('visible')
      yield* PageTime.pass(500)
      assert.deepStrictEqual([column.drawn(), server.seen.asked], ['t1-change-0', 1])
    }).pipe(Effect.ensuring(setVisibility('visible')), Effect.scoped),
  )

  it.effect('two columns side by side each show their own thread', () =>
    Effect.gen(function* () {
      const { change, column, ...server } = yield* opened('cards')
      const other = yield* columnOf({ ...server, change }, { panel: 'p2', threadId: 't2' })
      yield* PageTime.pass(3_000)
      assert.deepStrictEqual([column.drawn(), other.drawn()], ['t1-change-0', 't2-change-0'])
      yield* Effect.andThen(change, PageTime.pass(3_000))
      assert.deepStrictEqual([column.drawn(), other.drawn()], ['t1-change-1', 't2-change-1'])
    }).pipe(Effect.scoped),
  )

  it.effect('a column mounted again draws what it had and waits for the next change', () =>
    Effect.gen(function* () {
      const server = yield* serverOf('cards')
      yield* Effect.scoped(Effect.andThen(columnOf(server, { panel: 'p1', threadId: 't1' }), PageTime.pass(1_000)))
      const again = yield* columnOf(server, { panel: 'p1', threadId: 't1' })
      yield* PageTime.pass(3_000)
      assert.deepStrictEqual([again.drawn(), server.seen.asked], ['t1-change-0', 1])
      yield* Effect.andThen(server.change, PageTime.pass(1_000))
      assert.deepStrictEqual([again.change(), server.seen.asked], [1, 2])
    }).pipe(Effect.scoped),
  )
})
