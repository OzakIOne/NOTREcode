import { contribute } from '@notrecode/kernel/contribution'
import { definePlugin } from '@notrecode/kernel/plugin'
import { Effect } from 'effect'
import { type NotificationEvent, notifyPublish } from './notifications.ts'
import { personGateFullAccess } from './person-only.ts'

/**
 * For tests of a plugin behind the person gate: every agent is the owner's own in full access (or none is), and each
 * notice the gate sends the owner is handed to `keep`; it outranks the installation's own answers. Load it with `personOnlyPlugin` and the plugin under test.
 */
export const personGateStandIn = (fullAccess: boolean, keep: (event: NotificationEvent) => Effect.Effect<unknown>) =>
  definePlugin({
    id: 'person-gate-stand-in',
    version: '1.0.0',
    operations: [personGateFullAccess, notifyPublish],
    setup: Effect.succeed([
      contribute(personGateFullAccess).impl({ name: 'fixed', strength: 'normal', run: () => Effect.succeed(fullAccess) }),
      contribute(notifyPublish).impl({ name: 'keep', strength: 'normal', run: event => Effect.as(keep(event), { _tag: 'Accepted' as const }) }),
    ]),
  })
