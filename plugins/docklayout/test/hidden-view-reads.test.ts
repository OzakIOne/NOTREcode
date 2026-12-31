// @vitest-environment happy-dom
import { UiSchema } from '@effect/ui'
import { BrowserHost, Html } from '@effect/ui/html'
import { describe, expect, it } from '@effect/vitest'
import { documentVersion, emptyLayout, Layouts } from '@notrecode/runtime-contracts/layout'
import type { ConnectionStatus } from '@notrecode/transport/client'
import { IslandEvents, IslandInstance, type IslandParams } from '@notrecode/web-plugin'
import { changeSignals } from '@notrecode/web-plugin/change-signals'
import { pageSignalTiming } from '@notrecode/web-plugin/page-signal-timing'
import { signalTiming } from '@notrecode/web-plugin/signal-timing'
import { KernelClient } from '@notrecode/web-plugin/client'
import { Subscription } from '@effect/ui'
import { Effect, Layer, Queue, Schema, Stream, SubscriptionRef } from 'effect'
import { createRegistry } from '../src/ui/body.ts'
import { LayoutMessage, LayoutModel } from '../src/ui/model.ts'
import { layoutCommands, makeLayoutPart } from '../src/ui/update.ts'
import { makeLayoutView } from '../src/ui/view.ts'
import { appeared } from '@notrecode/web-testing/appeared'
import { memoryStore } from './ui-host.ts'

const ReadsMessage = UiSchema.TaggedEnum({ Changed: {} })

/** The panels whose view the shared feed told to read again, in order: a hidden view's drawing says nothing about it. */
const told: Array<string> = []

/** A view that counts how often the shared feed told it to read again. */
const Reads = Html.component({ name: 'Reads', model: Schema.Number, message: ReadsMessage, events: IslandEvents }).make({
  init: () => 0,
  update: { Changed: $ => $.set($.model + 1) },
  subscriptions: () => [
    Subscription.make(
      'changes',
      changeSignals({ settings: () => true }).pipe(
        Stream.tap(() => Effect.map(IslandInstance, ({ id }) => told.push(id))),
        Stream.map(() => ReadsMessage.Changed()),
      ),
    ),
  ],
  view: (h, reads) => h.p.attr('data-reads', String(reads)).children(String(reads)),
})

/** Two drawn frames: a body is marked as on screen just after it is drawn, and no person switches tabs before that. */
const drawn = Effect.callback<void>(resume => {
  requestAnimationFrame(() => requestAnimationFrame(() => resume(Effect.void)))
})

describe('a view behind another tab after a reconnect', () => {
  it.live('reads nothing until it is shown, then once', () =>
    Effect.gen(function* () {
      const status = yield* SubscriptionRef.make<ConnectionStatus>('connected')
      const heard = yield* Queue.unbounded<ConnectionStatus>()
      const client = KernelClient.of({
        participant: { id: 'alice', kind: 'human' },
        invoke: () => Effect.die('nothing is read here'),
        invokeById: () => Effect.die('nothing is read here'),
        stream: () => Stream.never,
        generations: Stream.empty,
        status: Stream.tap(SubscriptionRef.changes(status), now => Queue.offer(heard, now)),
        nextAttempt: Stream.empty,
        retryNow: Effect.void,
        protocol: Effect.succeed(2),
        backlog: Effect.succeed({ streams: 0, queued: 0 }),
      })
      const layout = Layouts.openPanel(Layouts.openPanel(emptyLayout, { kind: 'reads' }), { kind: 'reads' })
      const [first, second] = Object.keys(layout.panels)
      if (first === undefined || second === undefined) return expect.fail('two panels')
      const registry = createRegistry<IslandParams | IslandInstance | KernelClient>()
      registry.registerKind({ id: 'reads', title: 'Reads', body: () => Promise.resolve({ component: Reads, events: IslandEvents }) })
      const part = makeLayoutPart({ registry, defaultDocument: () => ({ version: documentVersion, layout, states: {} }) })
      const view = makeLayoutView(registry)
      const Host = Html.component({ name: 'HiddenReadsHost', model: LayoutModel, message: LayoutMessage }).make({
        init: $ => {
          const started = part.layoutInit()
          return $.set(started.model).run(...started.commands)
        },
        update: ($, message) => {
          const next = part.layoutUpdate($.model, message)
          return $.set(next.model).run(...next.commands)
        },
        subscriptions: $ => part.layoutSubscriptions($.model, message => message),
        view: (h, model) =>
          h.div.children(
            [first, second].map(panel => h.button.attr('data-show', panel).on('click', LayoutMessage.ActivatedTab({ panel })).children(panel)),
            view(h, model, { wrap: message => message }),
          ),
      })
      const element = yield* Effect.acquireRelease(
        Effect.sync(() => document.body.appendChild(document.createElement('div'))),
        created => Effect.sync(() => created.remove()),
      )
      yield* BrowserHost.mountEffect(Host, {}, element, { head: false }).pipe(
        Effect.provide(layoutCommands.pipe(Layer.provide(memoryStore))),
        Effect.provideService(KernelClient, client),
      )
      const show = (panel: string) => element.querySelector<HTMLButtonElement>(`[data-show="${panel}"]`)?.click()
      const reads = (panel: string, count: number) => appeared(element, `[data-wb-body="${panel}"] [data-reads="${count}"]`)
      show(first)
      yield* reads(first, 0)
      yield* drawn
      show(second)
      yield* reads(second, 0)
      yield* drawn
      pageSignalTiming.now = signalTiming
      // Both views follow the connection, the hidden one too, before it drops.
      yield* Queue.takeN(heard, 2)
      for (const drop of [1, 2]) {
        yield* SubscriptionRef.set(status, 'reconnecting')
        yield* Queue.takeN(heard, 2)
        yield* SubscriptionRef.set(status, 'connected')
        yield* Queue.takeN(heard, 2)
        yield* reads(second, drop)
      }
      // A read the hidden view did for the first drop would have come long before the second drop's.
      expect(told).toEqual([second, second])
      show(first)
      yield* reads(first, 1)
      show(second)
      yield* reads(second, 2)
      expect(told).toEqual([second, second, first])
    }).pipe(Effect.scoped),
  )
})
