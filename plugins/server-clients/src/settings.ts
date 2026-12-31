import { HttpIdle } from '@notrecode/runtime-contracts/server-connections'
import { Schema } from 'effect'

/**
 * The plugin configuration (`plugins.builtin.server-clients.config`), schema-only so the runtime reads it without
 * loading the plugin: `profiles.ts` builds the connection registry from `httpIdleMillis` before any plugin exists.
 */

const Millis = (minimum: number, maximum: number) => Schema.Int.check(Schema.isBetween({ minimum, maximum }))

export const ServerClientsOptions = Schema.Struct({
  /** Days of closed sessions `server.history` keeps; older rows are pruned when they are seen. Default 30. */
  historyDays: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 365 }))).annotate({
    description: 'Days of closed sessions `server.history` keeps; older rows are pruned when they are seen. Default 30.',
  }),
  /** Send the owner's inbox one item the first time a remote client connects from a new (participant, host) pair. Default true. */
  notifyNewRemoteClient: Schema.optionalKey(Schema.Boolean).annotate({
    description: "Send the owner's inbox one item the first time a remote client connects from a new (participant, host) pair. Default true.",
    default: true,
  }),
  /** At most one `server.activity` snapshot per this many milliseconds: four per second at the default of 250. */
  activityThrottleMillis: Schema.optionalKey(Millis(10, 60_000)).annotate({
    description: 'At most one `server.activity` snapshot per this many milliseconds: four per second at the default of 250.',
  }),
  /** How long an HTTP client's record survives without a call: the runtime builds the connection registry with it. */
  httpIdleMillis: HttpIdle.option,
  /** Contribute the clients chip to the status bar and the Clients panel. Default true. */
  panel: Schema.optionalKey(Schema.Boolean).annotate({
    description: 'Contribute the clients chip to the status bar and the Clients panel. Default true.',
    default: true,
  }),
})
export type ServerClientsOptions = typeof ServerClientsOptions.Type

export interface ServerClientsSettings {
  readonly historyDays: number
  readonly notifyNewRemoteClient: boolean
  readonly activityThrottleMillis: number
  readonly panel: boolean
}

export const settingsOf = (options: ServerClientsOptions): ServerClientsSettings => ({
  historyDays: options.historyDays ?? 30,
  notifyNewRemoteClient: options.notifyNewRemoteClient ?? true,
  activityThrottleMillis: options.activityThrottleMillis ?? 250,
  panel: options.panel ?? true,
})
