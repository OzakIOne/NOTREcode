import type { KeyIdentity } from '@notrecode/runtime-contracts/key-identity'
import type { Endpoint } from '@number0/iroh'
import { Effect, type Scope } from 'effect'
import { type IrohOptions, type IrohRelaySetting, bindAddressOf, relaySettingOf } from './config.ts'
import { IrohCarrierFailed } from './errors.ts'
import type { Iroh } from './native.ts'

/** The ALPN both endpoints name: QUIC only pairs endpoints that agree on it, and the version suffix distinguishes a later framing. */
export const carrierAlpnBytes: ReadonlyArray<number> = Array.from(new TextEncoder().encode('notrecode-carrier/1'))

const describe = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause))

const bindHint = 'Check `plugins.builtin.carrier-iroh.config`, then retry; until the endpoint binds, the path ladder falls back to LAN direct and the relay.'

const closeHint = 'Retry the connection; the path ladder falls back to LAN direct and the relay.'

/** A wildcard bind is not an address a peer can dial: `0.0.0.0` and `[::]` reach nothing, and dialing both would pair a second connection whose bi-stream the listener never accepts. */
const unspecified = (address: string): boolean => {
  const host = address.startsWith('[') ? address.slice(1, address.indexOf(']')) : address.slice(0, address.lastIndexOf(':'))
  return host === '' || host === '0.0.0.0' || host === '::'
}

export interface BoundIrohEndpoint {
  readonly endpoint: Endpoint
  readonly settings: { readonly relays: IrohRelaySetting; readonly bindAddr: string }
}

/** The endpoint-level helpers of the carrier, grouped: relay configuration, one bind from our seed, dialable addresses. */
export const IrohEndpoints = {
  /** The relay configuration an endpoint gets: n0's map, a self-hosted relay's URLs, or none at all. */
  relayModeOf: (iroh: Iroh, setting: IrohRelaySetting) =>
    setting === 'off' ? iroh.RelayMode.disabled() : setting === 'n0' ? iroh.RelayMode.defaultMode() : iroh.RelayMode.customFromUrls([...setting.urls]),

  /**
   * Binds one iroh endpoint from our Ed25519 seed (the endpoint id is the key the installation's did:key embeds), with
   * `applyMinimal` so only the crypto provider is installed: no discovery and no n0 unless the relay setting names it.
   * Exported for the carrier's two paths and for the tests that read the endpoint's relay counters.
   */
  bind: (options: {
    readonly iroh: Iroh
    readonly identity: KeyIdentity
    readonly settings: IrohOptions
  }): Effect.Effect<BoundIrohEndpoint, IrohCarrierFailed, Scope.Scope> => {
    const settings = { relays: relaySettingOf(options.settings), bindAddr: bindAddressOf(options.settings) }
    return Effect.acquireRelease(
      Effect.tryPromise({
        try: async () => {
          const builder = options.iroh.Endpoint.builder()
          builder.applyMinimal()
          builder.secretKey(Array.from(options.identity.seed))
          builder.relayMode(IrohEndpoints.relayModeOf(options.iroh, settings.relays))
          builder.bindAddr(settings.bindAddr)
          builder.alpns([[...carrierAlpnBytes]])
          return await builder.bind()
        },
        catch: cause => new IrohCarrierFailed({ message: `iroh could not bind an endpoint: ${describe(cause)}`, hint: bindHint }),
      }),
      endpoint =>
        Effect.tryPromise({
          try: () => endpoint.close(),
          catch: cause => new IrohCarrierFailed({ message: `iroh could not close its endpoint: ${describe(cause)}`, hint: closeHint }),
        }).pipe(Effect.ignore({ log: 'Warn', message: 'the iroh endpoint could not be closed; its socket closes with the process' })),
    ).pipe(Effect.map(endpoint => ({ endpoint, settings })))
  },

  /** Addresses a peer can dial: the bound IP sockets minus the wildcards, all a relay-less (`iroh.relays: []`) offer carries. */
  dialableAddresses: (endpoint: Endpoint): ReadonlyArray<string> => endpoint.boundSockets().filter(address => !unspecified(address)),
}
