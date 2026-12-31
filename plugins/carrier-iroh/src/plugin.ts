import { definePlugin } from '@notrecode/kernel/plugin'
import { RelayCarriers } from '@notrecode/runtime-contracts/relay-carrier'
import { Effect, Option, Schema } from 'effect'
import { type IrohCarrierOptions, makeIrohCarrier } from './carrier.ts'
import { IrohOptions } from './config.ts'
import { irohDirectCarrier } from './direct.ts'

export interface CarrierIrohPluginOptions extends IrohOptions {
  /** The binding, for a test or a compiled target; default `loadIroh`. */
  readonly load?: IrohCarrierOptions['load']
}

/**
 * The `carrier-iroh` built-in: an opt-in carrier of the path ladder, off by default like the relay because iroh contacts a
 * third party's relay for hole punching. Its capability is the `IrohCarrier` service (`irohCarrierLayer`), read by a
 * consumer that races carriers and falls back when it is absent; the entry that adds this built-in provides that layer.
 *
 * Setup binds nothing: it decodes the config and probes the binding once, so a boot on a platform with no prebuild (Intel
 * Macs) logs the carrier absent and the generation still loads, which is what "report iroh unavailable and fall back"
 * needs. Binding an endpoint is `IrohCarrier.listen`, done per session.
 *
 * With the binding present it registers the carrier in the relay's `RelayCarriers` for as long as its generation lives:
 * `relay.serve` then listens on iroh beside the relay, a `code` offer lists the iroh reach, and a joiner races it.
 * Disabling the plugin removes the registration with the generation; the next serve and join use the relay only.
 */
export const carrierIrohPlugin = (options: CarrierIrohPluginOptions = {}) =>
  definePlugin({
    id: 'carrier-iroh',
    version: '0.1.0',
    setup: Effect.gen(function* () {
      // Decoding keeps only the config fields: `load` is a function the composition root passes, never config.
      const settings = yield* Schema.decodeUnknownEffect(IrohOptions)(options)
      const carriers = makeIrohCarrier({ settings, load: options.load })
      const available = yield* carriers.available
      yield* Effect.logDebug('carrier-iroh', {
        available,
        relays: carriers.settings.relays === 'n0' ? 'n0' : carriers.settings.relays === 'off' ? 'off' : `${carriers.settings.relays.urls.length} relay(s)`,
        bindAddr: carriers.settings.bindAddr,
      })
      const registry = yield* Effect.serviceOption(RelayCarriers)
      if (available && Option.isSome(registry)) yield* registry.value.register(irohDirectCarrier(carriers))

      return []
    }),
  })
