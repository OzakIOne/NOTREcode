import { Schema } from 'effect'

/** `plugins.builtin.relay.config`. Off until `url` names a relay; `appUrl` is the page a pairing link opens. */
export const RelayOptions = Schema.Struct({
  /** The relay's WebSocket URL, such as `wss://relay.example.com` (a `@notrecode/relay/node` relay or the Cloudflare one). */
  url: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^wss?:\/\//))).annotate({
    description: "The relay's WebSocket URL, such as `wss://relay.example.com` (a `@notrecode/relay/node` relay or the Cloudflare one).",
  }),
  /** The web app a phone opens from the pairing link; the link fields travel in its fragment. */
  appUrl: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^https?:\/\//))).annotate({
    description: 'The web app a phone opens from the pairing link; the link fields travel in its fragment.',
  }),
  /** How long a pairing link stays valid. Default 600. */
  pairingTtlSeconds: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 30, maximum: 86_400 }))).annotate({
    description: 'How long a pairing link stays valid. Default 600.',
  }),
  /** Records per direction before the channel key ratchets. Default 2^20. */
  rekeyEvery: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 2, maximum: 2 ** 32 }))).annotate({
    description: 'Records per direction before the channel key ratchets. Default 2^20.',
  }),
  /** How often an open device session re-reads its revocation written by another process. Default 30. */
  revocationCheckSeconds: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 3_600 }))).annotate({
    description: 'How often an open device session re-reads its revocation written by another process. Default 30.',
  }),
  /**
   * Records per second the installation's relay socket may send before the rest queue on its side. Keep it under the relay
   * hub's `messagesPerSecond` (200 by default): a burst that trips that limit used to close the socket with 4108, dropping
   * every paired device and peer. Default 150.
   */
  linkRecordsPerSecond: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 10_000 }))).annotate({
    description:
      "Records per second the installation's relay socket may send before the rest queue on its side. Keep it under the relay hub's `messagesPerSecond` (200 by default): a burst that trips that limit used to close the socket with 4108, dropping every paired device and peer. Default 150.",
  }),
  /** Records the installation's relay socket may send at once before it queues. Default 300, under the hub's burst of 400. */
  linkBurst: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 10_000 }))).annotate({
    description: "Records the installation's relay socket may send at once before it queues. Default 300, under the hub's burst of 400.",
  }),
  /**
   * Portal records per second on the installation's relay socket, across every open portal. Default 120: portals leave the
   * hub's 200/s to device traffic, so one page load through a portal never starves a phone.
   */
  portalRecordsPerSecond: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 10_000 }))).annotate({
    description:
      "Portal records per second on the installation's relay socket, across every open portal. Default 120: portals leave the hub's 200/s to device traffic, so one page load through a portal never starves a phone.",
  }),
  /** Portal records the installation's relay socket may send at once. Default 240. */
  portalBurst: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 10_000 }))).annotate({
    description: "Portal records the installation's relay socket may send at once. Default 240.",
  }),
})
export type RelayOptions = typeof RelayOptions.Type
