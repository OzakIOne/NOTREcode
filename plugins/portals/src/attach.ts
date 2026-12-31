import { type KeyIdentity } from '@notrecode/runtime-contracts/key-identity'
import { type DirectCarrier, DirectReach } from '@notrecode/runtime-contracts/relay-carrier'
import { ChannelMessages, ClientAuth, HostAuth, relayCryptoLayer } from '@notrecode/relay/channel'
import { dialInstallation, type HeadStarts, openChannel } from '@notrecode/relay/client'
import { PeerUrls } from '@notrecode/relay/peer'
import { makeNodeHttpServer } from '@notrecode/transport'
import { Effect, Option, Result, Schema, Stream } from 'effect'
import { Base64Url } from 'effect/encoding'
import { HttpServer, HttpServerRequest } from 'effect/http'
import { Socket } from 'effect/socket'
import { PortalBrowser, PortalBrowserResponses, PortalBrowserWebSocket } from './browser.ts'
import { PortalRefused } from './contracts.ts'
import { clientMux } from './mux.ts'

/**
 * `notre portals attach`: serve one portal locally, for a viewer whose installation is paired with the owner's, over the
 * relay's end-to-end `portal` channel. The browser opens `http://<id>.portal.localhost:<port>` (and the printed
 * `127.0.0.1:<port>` form for curl or Safari), and each connection becomes one mux stream on one relay channel.
 *
 * Attaching needs three things from the owner: the portal id, the addresses its installation answers on (its relay peer
 * URL plus whatever direct reaches it listed), and proof that this installation may read the portal's thread. The
 * `notre-portal:` link carries the first two; the third is the owner's own device row for this installation, checked on
 * every serviced channel by `portals.connect`. The reaches race in front of the relay, so two installations on one
 * network forward the portal over the LAN with the same channel, handshake and access check.
 */

/** What a `notre-portal:` link carries: the portal, the owner's `relays://…/<did>` peer URL, and its direct reaches. */
const PortalLinkPayload = Schema.fromJsonString(
  Schema.Struct({ p: Schema.NonEmptyString, u: Schema.NonEmptyString, d: Schema.optionalKey(Schema.Array(DirectReach)) }),
)

export interface PortalLink {
  readonly portal: string
  readonly peerUrl: string
  /** The direct reaches the owner listed when it minted the link; `[]` for a link minted with no direct carrier on. */
  readonly reaches: ReadonlyArray<DirectReach>
}

/** The `notre-portal:` link one installation prints and another attaches with. */
export class PortalLinks {
  static format(options: { readonly portal: string; readonly peerUrl: string; readonly reaches?: ReadonlyArray<DirectReach> | undefined }): string {
    const payload = { p: options.portal, u: options.peerUrl, d: options.reaches ?? [] }
    return `notre-portal:${Base64Url.encode(new TextEncoder().encode(JSON.stringify(payload)))}`
  }

  /** `None` for a link that does not carry the owner's reach: a bare `notre-portal:<id>` is not attachable. */
  static parse(link: string): Option.Option<PortalLink> {
    if (!link.startsWith('notre-portal:')) return Option.none()
    const decoded = Base64Url.decode(link.slice('notre-portal:'.length))
    if (Result.isFailure(decoded)) return Option.none()
    const parsed = Schema.decodeUnknownOption(PortalLinkPayload)(new TextDecoder().decode(decoded.success))
    return Option.isNone(parsed) ? Option.none() : Option.some({ portal: parsed.value.p, peerUrl: parsed.value.u, reaches: parsed.value.d ?? [] })
  }
}

const refused = (reason: PortalRefused['reason'], message: string, hint: string) => new PortalRefused({ reason, message, hint })

const notAttachable = (hint: string) => refused('invalid', 'this link does not carry the owner installation’s relay address', hint)

const attachHint = 'On the owner installation run `notre portals link <id>` (it needs relay.url set) and pass the whole link here.'

export interface PortalAttachOptions {
  /** The installation key this installation signs the relay channel with (the plugin loads it in its setup). */
  readonly identity: KeyIdentity
  /** The WebSocket constructor the relay carrier dials with. */
  readonly socket: Socket.WebSocketConstructor['Service']
  /**
   * The direct carriers this side can dial (`RelayCarriers.current`), read per attach so enabling one applies to the next
   * `notre portals attach`. Default none: the attach takes the relay, as it always did.
   */
  readonly carriers?: Effect.Effect<ReadonlyArray<DirectCarrier>> | undefined
  /** How long LAN direct, iroh and the relay wait behind the attach's race start. Default the path ladder's happy eyeballs. */
  readonly headStarts?: HeadStarts | undefined
  /** How many bytes a record may carry on this channel. Default 16 KiB, the relay portal channel's own cap. */
  readonly maxPayload?: number | undefined
}

/** Opens one portal channel as this installation: `Resume { channel: 'portal', portal }`, then raw records. */
const openPortalChannel = Effect.fn('portal channel open')(function* (options: {
  readonly target: NonNullable<ReturnType<typeof PeerUrls.parse>>
  readonly identity: KeyIdentity
  readonly portal: string
  readonly reaches: ReadonlyArray<DirectReach>
  readonly carriers: ReadonlyArray<DirectCarrier>
  readonly headStarts?: HeadStarts | undefined
}) {
  const channel = yield* openChannel({
    // The owner listed the addresses it answers on: the attach races them and keeps the relay behind, so two
    // installations on one network forward the portal over the LAN with this same channel.
    carrier: yield* dialInstallation({
      relay: options.target.via,
      rendezvous: options.target.rendezvous,
      installation: options.target.installation,
      identity: options.identity,
      reaches: options.reaches,
      carriers: options.carriers,
      headStarts: options.headStarts,
    }).pipe(
      Effect.mapError(error =>
        refused(
          'invalid',
          `the channel to the owner installation could not open: ${error.message}`,
          `Check that ${options.target.via} is reachable from here (and that this installation has the owner's carrier enabled for a direct path), then retry.`,
        ),
      ),
    ),
    rendezvous: options.target.rendezvous,
    installation: options.target.installation,
    mode: 'resume',
  })
  yield* channel.send(
    ChannelMessages.encode(ClientAuth, {
      _tag: 'Resume',
      device: options.identity.did,
      sig: yield* options.identity.sign(ChannelMessages.devicePayload(channel.session.transcriptHash)),
      channel: 'portal',
      portal: options.portal,
    }),
  )
  const answer = yield* Effect.flatMap(channel.next, ChannelMessages.decode(HostAuth)).pipe(
    Effect.mapError(error => refused('invalid', `the owner installation did not answer the portal request: ${error.message}`, attachHint)),
  )
  if (answer._tag === 'Refused')
    return yield* refused(
      'forbidden',
      `the owner installation refused this portal channel: ${answer.reason}`,
      'Ask the portal’s thread manager to grant this installation read on the thread, or pair this installation again if the owner revoked it.',
    )
  if (answer._tag !== 'Resumed') return yield* refused('invalid', 'the owner installation answered something other than a portal channel', attachHint)

  return { send: channel.send, receive: channel.next, path: channel.path }
})

interface PortalAttachResult {
  /** The distinct origin a browser opens: `http://<id>.portal.localhost:<port>`. */
  readonly url: string
  /** The same listener on loopback, for curl and for Safari builds that do not resolve `*.localhost`. */
  readonly address: string
}

/**
 * Serves one portal on a loopback listener until the stream is interrupted (Ctrl-C), the owner closes or expires the
 * portal, or the viewer's pairing is revoked. Every browser connection becomes one stream on one relay channel.
 */
export const attachPortal = (options: PortalAttachOptions) => (input: { readonly link: string; readonly port?: number | undefined }) =>
  Stream.unwrap(
    Effect.gen(function* () {
      const link = PortalLinks.parse(input.link)
      if (Option.isNone(link))
        return yield* Effect.fail(notAttachable('On the owner installation run `notre portals link <id>` and pass the whole `notre-portal:…` link it prints.'))
      const target = PeerUrls.parse(link.value.peerUrl)
      if (target === undefined)
        return yield* Effect.fail(
          notAttachable(`The link names ${link.value.peerUrl} as the owner, which is not a relay peer URL; run \`notre portals link\` there again.`),
        )
      const channel = yield* openPortalChannel({
        target,
        identity: options.identity,
        portal: link.value.portal,
        reaches: link.value.reaches,
        carriers: options.carriers === undefined ? [] : yield* options.carriers,
        headStarts: options.headStarts,
      }).pipe(Effect.provideService(Socket.WebSocketConstructor, options.socket), Effect.provide(relayCryptoLayer))
      const client = yield* clientMux({
        duplex: { send: channel.send, receive: channel.receive },
        maxPayload: options.maxPayload ?? 16 * 1024,
      })
      const host = '127.0.0.1'
      const server = yield* makeNodeHttpServer({ port: input.port ?? 0, host, websocket: { clientTracking: false } })
      const port = Number(new URL(HttpServer.formatAddress(server.address)).port)
      const origin = PortalBrowser.originOf(host, port)
      const hint = 'Ask the portal’s thread manager to open it again; if it is still open, reload this page.'
      yield* server.serve(
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest
          if (request.headers.upgrade?.toLowerCase() === 'websocket') return yield* PortalBrowserWebSocket.pump({ request, client, hint })
          const conversation = yield* Effect.result(
            client.request({ method: request.method, path: request.url, headers: request.headers, body: request.stream }),
          )

          if (conversation._tag === 'Failure')
            return PortalBrowserResponses.refusal({ status: 502, title: 'The portal is not reachable', reason: conversation.failure.message, hint })
          return PortalBrowserResponses.of(conversation.success)
        }),
      )

      return Stream.concat(
        Stream.make({ url: `http://${link.value.portal}.portal.localhost:${port}`, address: origin }),
        Stream.never,
      ) satisfies Stream.Stream<PortalAttachResult>
    }),
  )
