// @vitest-environment happy-dom
import * as NodeSocket from '@effect/platform-node/NodeSocket'
import { describe, it } from '@effect/vitest'
import { BrowserHost } from '@effect/ui/html'
import { contribute } from '@notrecode/kernel/contribution'
import { makeKernel } from '@notrecode/kernel/kernel'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { inboxChanges, inboxCounts, inboxList } from '@notrecode/inbox/contracts'
import { InboxBell } from '@notrecode/inbox/ui/bell'
import { NotificationInbox } from '@notrecode/inbox/ui/notifications'
import { layerStaticTokens, serve } from '@notrecode/transport'
import { connect } from '@notrecode/transport/client'
import { IslandParams } from '@notrecode/web-plugin'
import { KernelClient } from '@notrecode/web-plugin/client'
import { Effect, Queue, Ref, Schedule, Stream } from 'effect'

/**
 * A counts read held for a few seconds must not outlive the inbox change that made it old: the bell and the Notifications
 * panel both read the new count as soon as the change arrives.
 */

const owner = { participant: { id: 'alice', kind: 'human' as const }, scope: {}, owner: true }

const waitFor = (check: () => boolean) =>
  Effect.suspend(() => (check() ? Effect.void : Effect.fail('not yet' as const))).pipe(Effect.retry(Schedule.spaced('10 millis')), Effect.timeout('3 seconds'))

describe('inbox counts after a change', () => {
  it.layer(NodeSocket.layerWebSocketConstructor, { excludeTestServices: true })(it => {
    it.effect('the bell and the panel both show the new count right after the first read', () =>
      Effect.scoped(
        Effect.gen(function* () {
          globalThis.localStorage.clear()
          const count = yield* Ref.make(1)
          const changes = yield* Queue.unbounded<{ readonly kind?: string }>()
          const plugin = definePlugin({
            id: 'inbox-counts-fresh',
            version: '1.0.0',
            operations: [inboxCounts, inboxList, inboxChanges],
            setup: Effect.succeed([
              contribute(inboxCounts).impl({
                name: 'impl',
                run: () =>
                  Effect.map(Ref.get(count), unread => ({
                    unread,
                    needsYou: unread,
                    forYou: unread,
                    needsAction: 0,
                    agents: 0,
                    badge: unread,
                    badgeTabs: ['for-you' as const],
                    byKind: [],
                  })),
              }),
              contribute(inboxList).impl({ name: 'impl', run: () => Effect.succeed({ items: [] }) }),
              contribute(inboxChanges).impl({ name: 'impl', run: () => Stream.fromQueue(changes) }),
            ]),
          })
          const kernel = yield* makeKernel([plugin])
          const server = yield* serve({ expose: [inboxCounts.id, inboxList.id, inboxChanges.id], port: 0 }).pipe(
            Effect.provideService(Kernel, kernel),
            Effect.provide(layerStaticTokens(new Map([['alice-token', owner]]))),
          )
          const connected = yield* connect(server.wsUrl, { token: 'alice-token' })
          const client = KernelClient.of(connected)
          const element = (id: string) =>
            Effect.acquireRelease(
              Effect.sync(() => {
                const created = document.body.appendChild(document.createElement('div'))
                created.id = id
                return created
              }),
              created => Effect.sync(() => created.remove()),
            )
          const bell = yield* element('fresh-bell')
          const panel = yield* element('fresh-panel')
          yield* BrowserHost.mountEffect(InboxBell, {}, bell, { head: false }).pipe(
            Effect.provideService(KernelClient, client),
            Effect.provideService(IslandParams, IslandParams.of({ compact: 'true' })),
          )
          yield* BrowserHost.mountEffect(NotificationInbox, {}, panel, { head: false }).pipe(Effect.provideService(KernelClient, client))
          const pill = () => bell.querySelector('[data-badge="open-notifications"]')?.textContent ?? ''
          const tab = () => panel.querySelector('[data-inbox-view="for-you"] span')?.textContent ?? ''

          yield* waitFor(() => pill() === '1' && tab() === '1')
          yield* Ref.set(count, 2)
          yield* Queue.offer(changes, {})
          yield* waitFor(() => pill() === '2' && tab() === '2')
        }),
      ),
    )
  })
})
