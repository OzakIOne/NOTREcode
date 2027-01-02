import { CallerGrant, type Participant, withInvocation } from '@notrecode/kernel/invocation'
import { type Kernel } from '@notrecode/kernel/kernel-service'
import type { PluginEvent, ReloadOutcome } from '@notrecode/plugin-host/contracts'
import { NotificationKinds, type ProducedNotificationKind, type PublishReceipt } from '@notrecode/runtime-contracts/notifications'
import { Clock, Effect, Schema } from 'effect'

/** The one outcome that is announced: a version taken back out of service. */
export type RevertedOutcome = Extract<ReloadOutcome, { readonly _tag: 'Reverted' }>

/** The producer identity a plugin revert is published under; the center accepts the kind from this owner only. */
const pluginManagerProducer: Participant = { id: 'plugin-manager', kind: 'service' }

/**
 * A plugin version taken out of service: the host reverted it on its own after too many defects during probation, or a
 * person asked for an earlier version (`plugins.revert`). Either way the version that served is gone, and someone has to
 * fix the plugin file or serve another version.
 */
const pluginsRevertedKind = NotificationKinds.define({
  id: 'plugins.reverted',
  title: 'A plugin went back to an earlier version',
  version: 1,
  producer: 'plugin-manager',
  severity: 'failed',
  payload: Schema.Struct({
    from: Schema.NullOr(Schema.Int),
    entry: Schema.Int,
    plugins: Schema.Array(Schema.String),
  }),
})

/** The kind the center accepts from this producer, registered by whoever composes it with the center. */
export const pluginManagerNotificationKinds: ReadonlyArray<ProducedNotificationKind> = [
  { kind: pluginsRevertedKind, owner: { ...pluginManagerProducer, installation: null } },
]

/**
 * One revert is one row, keyed by the history entry it now serves: the host replays its recent outcomes to every new
 * subscriber (and a new generation subscribes again), so the same revert has to land on its own row, not a second one.
 */
const pluginsRevertedDedupeKey = (entry: number): string => `plugins.reverted:${entry}`.slice(0, 400)

/** What a revert took out of service: the plugins whose version changed, or the version itself when it changed none. */
const namesOf = (reverted: RevertedOutcome): string => (reverted.plugins.length === 0 ? `version ${reverted.entry}` : reverted.plugins.join(', '))

/** Why it happened in the host's own words, then both ways back. */
const bodyOf = (reverted: RevertedOutcome): string =>
  [
    reverted.reason.slice(0, 1_200),
    'Fix the plugin file so it loads again, or serve another version with `notre plugins revert`; `notre plugins history` lists every version it served.',
  ].join('\n\n')

/**
 * One neutral event, published as the plugin manager's producer: a center stores it if one is loaded, and nothing happens
 * when it is not, so a revert never depends on the inbox. `plugins.history` stays the record either way.
 */
const publishPluginReverted = Effect.fn('plugin revert publish')(function* (reverted: RevertedOutcome): Effect.fn.Return<PublishReceipt, never, Kernel> {
  const dedupeKey = pluginsRevertedDedupeKey(reverted.entry)

  return yield* NotificationKinds.publish({
    kind: pluginsRevertedKind,
    payload: { from: reverted.from ?? null, entry: reverted.entry, plugins: [...reverted.plugins] },
    // The installation's owners: a revert changes what every caller of the plugin's operations gets.
    audience: { _tag: 'Owner' },
    eventId: dedupeKey.slice(0, 200),
    dedupeKey,
    sourceRevision: reverted.entry,
    subject: { kind: 'plugin', id: (reverted.plugins[0] ?? `version-${reverted.entry}`).slice(0, 200) },
    title: `Reverted ${namesOf(reverted)} to version ${reverted.entry}`.slice(0, 200),
    body: bodyOf(reverted).slice(0, 2_000),
    occurredAt: yield* Clock.currentTimeMillis,
  }).pipe(
    withInvocation({
      participant: pluginManagerProducer,
      scope: {},
      correlationId: `plugin-revert-notification:${reverted.entry}`.slice(0, 200),
    }),
    Effect.provideService(CallerGrant, undefined),
  )
})

/**
 * One outcome of the plugin host: the revert is announced, every other outcome (a reload, an unchanged version, a kept
 * one) stays in `plugins.history` where it belongs. The host replays its recent outcomes to every new subscriber, so the
 * same one lands on its own row again rather than on a second.
 */
export const announcePluginOutcome = (event: PluginEvent) => (event.outcome._tag === 'Reverted' ? publishPluginReverted(event.outcome) : Effect.void)
