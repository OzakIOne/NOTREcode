import { Schema } from 'effect'

const MiB = 1024 * 1024

/** `plugins.builtin.tweet-context.config.videos`: what one `animations.save` download may use. */
const VideoSettings = Schema.Struct({
  /**
   * Bytes of one video; the announced length is checked first and the bytes are counted while streaming. Default 25 MB.
   * The ceiling is what the artifact store accepts by default (`plugins.builtin.artifacts.config.maxBytes`, 200 MB): the
   * bytes are held once for the store and twice as base64, and `artifacts.putPart` keeps its parts in the server's memory
   * too, so a larger file is refused here rather than buffered and then refused there.
   */
  maxBytes: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1_024, maximum: 200 * MiB }))).annotate({
    description: 'Bytes of one video; the announced length is checked first and the bytes are counted while streaming. Default 25 MB.',
  }),
  /** Bytes of the page's HTML that are read. Default 2 MB. */
  maxPageBytes: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1_024, maximum: 20_000_000 }))).annotate({
    description: "Bytes of the page's HTML that are read. Default 2 MB.",
  }),
  /** Seconds one download may take, the page included. Default 60. */
  timeoutSeconds: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 600 }))).annotate({
    description: 'Seconds one download may take, the page included. Default 60.',
  }),
  /** Redirect hops followed, each one checked against the address guard. Default 5. */
  maxRedirects: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 20 }))).annotate({
    description: 'Redirect hops followed, each one checked against the address guard. Default 5.',
  }),
  /** Media types accepted, read from the bytes and not the header. Default `["video/mp4", "video/webm"]`. */
  types: Schema.optionalKey(Schema.Array(Schema.NonEmptyString)).annotate({
    description: 'Media types accepted, read from the bytes and not the header. Default ["video/mp4", "video/webm"].',
  }),
  /** Hosts, IP addresses or CIDR ranges reachable although they are private (an intranet, a local dev server). Default none. */
  allowHosts: Schema.optionalKey(Schema.Array(Schema.NonEmptyString)).annotate({
    description: 'Hosts, IP addresses or CIDR ranges reachable although they are private (an intranet, a local dev server). Default none.',
  }),
})

/** `plugins.builtin.tweet-context.config`. */
export const TweetContextConfig = Schema.Struct({
  ffmpeg: Schema.optionalKey(Schema.NonEmptyArray(Schema.NonEmptyString)).annotate({
    description:
      'The command that runs ffmpeg, with any leading arguments: ["ffmpeg"] (default, from PATH), an absolute path, or ["comma", "ffmpeg"] to run it from nixpkgs.',
  }),
  videos: Schema.optionalKey(VideoSettings).annotate({
    description:
      'The limits of one `animations.save` download: bytes of the video and of the page, time, redirect hops, the media types accepted and the hosts reachable although private.',
  }),
})
export type TweetContextConfig = typeof TweetContextConfig.Type
