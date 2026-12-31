import { definePlugin } from '@notrecode/kernel/plugin'
import { RelayCarriers } from '@notrecode/runtime-contracts/relay-carrier'
import { Effect, Option, Schema } from 'effect'
import { type LanCarriers, makeLanCarrier } from './carrier.ts'
import { LanOptions } from './config.ts'
import { lanDirectCarrier } from './direct.ts'

/** What an embedding provides instead of building the carrier from config (a test with a scratch address, another binding). */
export interface CarrierLanPluginOptions extends LanOptions {
  /** The carrier itself; default `makeLanCarrier(config)`. */
  readonly carriers?: LanCarriers
}

/**
 * The `carrier-lan` built-in: an opt-in carrier of the path ladder, off by default like the relay, because it binds a port
 * on every interface of the machine. It registers the LAN carrier in the relay's `RelayCarriers` for as long as its
 * generation lives; `relay.serve` then listens on a LAN port beside the relay, a `code` offer lists the
 * addresses, and a joiner races them against the relay with the same handshake on whichever connects first. Disabling the
 * plugin removes the registration with the generation; the next serve and join use the relay only.
 */
export const carrierLanPlugin = (options: CarrierLanPluginOptions = {}) =>
  definePlugin({
    id: 'carrier-lan',
    version: '0.1.0',
    setup: Effect.gen(function* () {
      // Decoding keeps only the config fields: `carriers` is a binding an embedding passes, never config.
      const settings = yield* Schema.decodeUnknownEffect(LanOptions)(options)
      const carriers = options.carriers ?? makeLanCarrier(settings)
      yield* Effect.logDebug('carrier-lan', { bindAddr: carriers.settings.bindAddr, dialTimeoutMs: carriers.settings.dialTimeoutMs })
      const registry = yield* Effect.serviceOption(RelayCarriers)
      if (Option.isNone(registry))
        return yield* Effect.as(Effect.logDebug('carrier-lan has no RelayCarriers to register in: the relay is not part of this kernel'), [])
      yield* registry.value.register(lanDirectCarrier(carriers))

      return []
    }),
  })
