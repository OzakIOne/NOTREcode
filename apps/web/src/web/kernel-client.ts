import { connect, ProtocolError, type TransportClient } from '@maocode/transport/client'
import { KernelClient } from '@maocode/web-plugin/client'
import { type Effect as EffectType, Effect, Layer, type Option, Stream } from 'effect'

export { KernelClient } from '@maocode/web-plugin/client'

const contractDrift = (error: unknown): error is ProtocolError => error instanceof ProtocolError && error.kind === 'contract'

/** Imported when a drift happens: `build-skew.ts` reads the page's document, and the modules naming `KernelClient` also run in Node tests. */
const offerReload = Effect.promise(() => import('./build-skew.ts')).pipe(Effect.flatMap(module => module.BuildSkew.contractDrift))

/**
 * A newer server took over and refuses a contract this page's build calls with (owner 2026-12-11: `mao-update` then
 * `mao serve` drew "threads.watch: this client's contract … differs" in every open panel). A read or a watch the server
 * refuses holds instead of failing, so each panel keeps what it drew, and the shell's bar offers the one reload that loads
 * the matching build; a refused mutation says so in the person's words. The page never reloads itself: the person picks
 * the moment (`build-skew.ts`), and drafts survive it.
 */
const holdingDriftedWatches = (client: TransportClient): TransportClient => ({
  ...client,
  invoke: (operation, input, options) =>
    client.invoke(operation, input, options).pipe(
      Effect.catchIf(contractDrift, () =>
        Effect.andThen(
          offerReload,
          operation.kind === 'query'
            ? Effect.never
            : Effect.fail(
                new ProtocolError({
                  kind: 'contract',
                  message: `${operation.id} was not sent: the server was updated`,
                  hint: 'Reload the page to continue.',
                }),
              ),
        ),
      ),
    ),
  stream: (operation, input, options) =>
    client.stream(operation, input, options).pipe(Stream.catchIf(contractDrift, () => Stream.fromEffectDrain(offerReload).pipe(Stream.concat(Stream.never)))),
})

/** The transport URL and token come from meta tags the dev entry injects; the browser socket is provided by the entry. */
export const kernelClientLayer = (options: {
  readonly url: string
  readonly token: string
  /** A new credential when a server that took this one's place refuses the old one (`ConnectOptions.renewToken`). */
  readonly renewToken?: EffectType.Effect<Option.Option<string>>
}) =>
  Layer.effect(
    KernelClient,
    connect(options.url, {
      token: options.token,
      ...(options.renewToken === undefined ? {} : { renewToken: options.renewToken }),
      client: { kind: 'web', name: 'maocode web', platform: navigator.platform.slice(0, 40) },
      // A frozen server keeps the socket open: silence for 20 s brings the reconnect bar instead of a green dot (dogfood
      // 2026-12-04 #11).
      heartbeat: { interval: '10 seconds', timeout: '10 seconds' },
    }).pipe(Effect.map(client => KernelClient.of(holdingDriftedWatches(client)))),
  )
