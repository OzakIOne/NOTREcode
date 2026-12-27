import { type ArtifactPutInput, artifactsPut } from '@notrecode/artifacts/contracts'
import { sniffMediaType } from '@notrecode/artifacts/sniff'
import { CurrentInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { isStreamAddress, type PageVideo, pageVideos } from '@notrecode/web-tools/video-links'
import { Duration, Effect, FileSystem, Option, Path, Stream, type Types } from 'effect'
import { Base64 } from 'effect/encoding'
import { FetchHttpClient, HttpClient, HttpClientRequest, type HttpClientResponse } from 'effect/http'
import { Bytes } from './bytes.ts'
import { AnimationsSaveFailed, type NamedVideo, type SaveVideoInput, type SaveVideoProblem, type SaveVideoResult, type SavedVideo } from './contracts.ts'
import type { RunFfmpeg } from './ffmpeg.ts'
import { probeSource } from './probe.ts'

/**
 * `animations.save`: the video a public page holds, saved as an artifact so `animations.frames` reads the whole
 * animation. The page's own HTML names the video; the address guard checks the page and every redirect hop; the body
 * streams into a temporary file under the byte, time and media-type limits, and an artifact store call saves it. A cut
 * or refused download leaves no file: the temporary directory is scoped to the call.
 */

/** What one download may use; the plugin decodes these from `tweet-context.videos`. */
export interface VideoSettings {
  readonly maxBytes: number
  readonly maxPageBytes: number
  readonly timeoutSeconds: number
  readonly maxRedirects: number
  readonly types: ReadonlyArray<string>
}

const redirectStatuses = new Set([301, 302, 303, 307, 308])
/** Content types that are a playlist of segments rather than one file. */
const streamTypes = new Set(['application/vnd.apple.mpegurl', 'application/x-mpegurl', 'audio/mpegurl', 'application/dash+xml'])
/** What a page says when its player protects the video: no file is stored and none is worked around. */
const drmMarkers = /(?:widevine|playready|fairplay)/iu
/** Enough of the head to sniff every type `sniffMediaType` reads: the `ftyp` brand sits at byte 8, EBML's within 64. */
const sniffBytes = 64
/** How many candidates one answer lists: a 2 MB page can name thousands of addresses, and `pick` reaches them all. */
const maxCandidates = 50
const accept = 'text/html,application/xhtml+xml,video/*;q=0.9,*/*;q=0.8'
const userAgent = 'Mozilla/5.0 (compatible; notrecode-tweet-context/0.1; +https://github.com/astahmer/notrecode)'

const mediaTypeOf = (response: HttpClientResponse.HttpClientResponse) => response.headers['content-type']?.split(';')[0]?.trim().toLowerCase() ?? undefined

const isHtml = (type: string | undefined) => type === 'text/html' || type === 'application/xhtml+xml'

const isRedirect = (response: HttpClientResponse.HttpClientResponse) => redirectStatuses.has(response.status)

const refused = (url: string, reason: SaveVideoProblem, extra: { readonly message?: string; readonly hint?: string } = {}) =>
  AnimationsSaveFailed.of(url, reason, extra)

/** The last segment, decoded when it is valid percent-encoding and kept raw when it is not: a name never fails a save. */
const decoded = (segment: string) => {
  try {
    return decodeURIComponent(segment)
  } catch {
    return segment
  }
}

const nameOf = (url: string) => {
  const last = URL.canParse(url) ? new URL(url).pathname.split('/').filter(Boolean).at(-1) : undefined
  return last === undefined
    ? ''
    : decoded(last)
        .replace(/[^\w.-]+/gu, '-')
        .slice(0, 120)
}

/** The file name an artifact keeps: the address's own last segment, or `video.<extension>` when it has none. */
const storedName = (url: string, mediaType: string) => {
  const name = nameOf(url)
  if (name === '') return `video.${mediaType === 'video/webm' ? 'webm' : 'mp4'}`
  return name.includes('.') ? name : `${name}.${mediaType === 'video/webm' ? 'webm' : 'mp4'}`
}

/** The head of the body, for the media type that only the bytes can tell. */
const headOf = (received: Uint8Array | undefined, chunk: Uint8Array) => {
  const room = sniffBytes - (received?.byteLength ?? 0)
  if (room <= 0) return received
  const part = chunk.subarray(0, room)
  if (received === undefined) return part
  const joined = new Uint8Array(received.byteLength + part.byteLength)
  joined.set(received, 0)
  joined.set(part, received.byteLength)
  return joined
}

export const makeVideoSource = Effect.fn('animations save make')(function* (options: {
  readonly settings: VideoSettings
  /** Refuses an address before it is requested; the plugin builds it from the shared address guard and the resolver. */
  readonly guardUrl: (url: URL) => Effect.Effect<void, AnimationsSaveFailed>
  /** The client whose dial matches what the guard approved, when the host can pin it. */
  readonly http: HttpClient.HttpClient
  readonly runFfmpeg: RunFfmpeg
}) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path

  /** One hop, redirects followed by hand so every hop passes the guard; a `location` off http(s) is refused. */
  const request = Effect.fnUntraced(function* (requested: string, start: URL) {
    let target = start
    for (let redirects = 0; ; redirects += 1) {
      yield* options.guardUrl(target)
      const response = yield* options.http.execute(HttpClientRequest.get(target, { headers: { accept, 'user-agent': userAgent } })).pipe(
        Effect.provideService(FetchHttpClient.RequestInit, { redirect: 'manual' }),
        Effect.mapError(() => refused(requested, 'unreachable')),
      )
      const location = response.headers['location']
      if (!isRedirect(response) || location === undefined) return { response, url: target }
      if (redirects >= options.settings.maxRedirects)
        return yield* refused(requested, 'http-status', {
          message: `${target.host} redirected more than ${String(options.settings.maxRedirects)} times`,
          hint: `Pass the last address directly, or raise plugins.builtin.tweet-context.config.videos.maxRedirects.`,
        })
      const next = URL.canParse(location, target) ? new URL(location, target) : undefined
      if (next === undefined || (next.protocol !== 'http:' && next.protocol !== 'https:'))
        return yield* refused(requested, 'invalid-url', {
          message: `${target.host} redirected to ${location}, which is not an http(s) address`,
          hint: 'Open the address in a browser to see where it leads.',
        })
      target = next
    }
  })

  const readPage = Effect.fnUntraced(function* (requested: string, response: HttpClientResponse.HttpClientResponse) {
    const body = yield* Bytes.bounded({
      stream: response.stream,
      maxBytes: options.settings.maxPageBytes,
      onOverflow: () =>
        refused(requested, 'too-large', {
          message: `the page is larger than ${String(options.settings.maxPageBytes)} bytes`,
          hint: 'Pass the address of the video file itself, or raise plugins.builtin.tweet-context.config.videos.maxPageBytes.',
        }),
    }).pipe(Effect.catchTags({ HttpClientError: () => Effect.fail(refused(requested, 'cut')) }))

    return new TextDecoder('utf-8').decode(body)
  })

  /** The bytes of one video into a file under the limits, then into the artifact store; nothing survives a refusal. */
  const download = Effect.fnUntraced(function* (input: {
    readonly requested: string
    readonly candidate: NamedVideo
    readonly response: HttpClientResponse.HttpClientResponse
  }) {
    const { requested, candidate, response } = input
    const type = mediaTypeOf(response)
    if (isStreamAddress(candidate.url) || (type !== undefined && streamTypes.has(type)))
      return yield* refused(requested, 'stream', { message: `the video is a stream in pieces (${type ?? candidate.url})` })
    if (response.status === 401 || response.status === 403)
      return yield* refused(requested, 'http-status', {
        message: `the server answered HTTP ${String(response.status)} for the video`,
        hint: 'The file needs a sign-in or blocks other sites from downloading it, and this tool uses neither a cookie nor a browser session.',
      })
    if (response.status < 200 || response.status >= 300)
      return yield* refused(requested, 'http-status', { message: `the server answered HTTP ${String(response.status)}` })
    const announced = Number(response.headers['content-length'] ?? Number.NaN)
    if (Number.isFinite(announced) && announced > options.settings.maxBytes)
      return yield* refused(requested, 'too-large', {
        message: `the server announces ${String(announced)} bytes, over the ${String(options.settings.maxBytes)}-byte limit`,
      })

    const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-video-save-' }).pipe(
      Effect.mapError(() =>
        refused(requested, 'store-failed', {
          message: 'could not prepare a temporary folder for the download',
          hint: 'Retry; if it persists, check free space and permissions in the temporary folder.',
        }),
      ),
    )
    const file = path.join(directory, 'video')
    let received = 0
    let head: Uint8Array | undefined
    const counted = Stream.mapEffect(response.stream, chunk => {
      received += chunk.byteLength
      if (received > options.settings.maxBytes)
        return Effect.fail(
          refused(requested, 'too-large', {
            message: `the video is larger than the ${String(options.settings.maxBytes)}-byte limit`,
            hint: 'Raise plugins.builtin.tweet-context.config.videos.maxBytes, or download the video and pass a trimmed clip to animations.frames.',
          }),
        )
      head = headOf(head, chunk)
      return Effect.succeed(chunk)
    })
    yield* Stream.run(counted, fs.sink(file, { flag: 'wx' })).pipe(
      // A body that ends early (a failed socket, or fewer bytes than the server announced) is a cut download.
      Effect.catchTags({
        HttpClientError: () => Effect.fail(refused(requested, 'cut')),
        PlatformError: () => Effect.fail(refused(requested, 'cut')),
      }),
    )
    if (received === 0) return yield* refused(requested, 'empty')
    if (Number.isFinite(announced) && received < announced)
      return yield* refused(requested, 'cut', {
        message: `the server sent ${String(received)} of the ${String(announced)} bytes it announced`,
      })

    const sniffed = sniffMediaType({ bytes: head ?? new Uint8Array(), name: nameOf(candidate.url) })
    if (!options.settings.types.includes(sniffed))
      return yield* refused(requested, 'unsupported-type', {
        message: `the bytes are ${sniffed}, not ${options.settings.types.join(' or ')}`,
      })
    const probed = yield* probeSource(options.runFfmpeg, file).pipe(Effect.option)
    const durationSeconds = Option.isSome(probed) ? Option.flatMap(probed.value.source, source => Option.fromNullishOr(source.durationSeconds)) : Option.none()
    const bytes = yield* fs
      .readFile(file)
      .pipe(Effect.mapError(() => refused(requested, 'store-failed', { message: 'the downloaded video could not be read back' })))
    const kernel = yield* Kernel
    const thread = (yield* CurrentInvocation).scope.thread
    const put: Types.Mutable<ArtifactPutInput> = { base64: Base64.encode(bytes), name: storedName(candidate.url, sniffed), mediaType: sniffed }
    if (thread !== undefined) put.thread = thread
    const artifact = yield* kernel.invoke(artifactsPut, put).pipe(
      Effect.mapError(error =>
        error._tag === 'ResolutionError' && error.kind === 'UnknownOperation'
          ? refused(requested, 'store-failed', { hint: 'Turn the artifacts plugin on with `notre plugins enable artifacts`, then retry.' })
          : refused(requested, 'store-failed', {
              message: `the video could not be stored: ${error.message}`,
              hint: 'hint' in error && typeof error.hint === 'string' ? error.hint : 'Check `notre artifacts list` and the artifacts settings, then retry.',
            }),
      ),
    )
    yield* Effect.annotateCurrentSpan({ 'http.response.status_code': response.status, 'video.bytes': received })

    const saved: Types.Mutable<SavedVideo> = {
      uri: artifact.uri,
      mediaType: artifact.mediaType,
      size: artifact.size,
      url: candidate.url,
      foundIn: candidate.foundIn,
    }
    if (Option.isSome(durationSeconds)) saved.durationSeconds = durationSeconds.value
    return saved
  })

  const save = Effect.fnUntraced(function* (requested: URL, input: SaveVideoInput) {
    const first = yield* request(input.url, requested)
    const page = isHtml(mediaTypeOf(first.response))
    if (page && (first.response.status === 401 || first.response.status === 403))
      return yield* refused(input.url, 'sign-in', { message: `the page answered HTTP ${String(first.response.status)}` })
    if (first.response.status < 200 || first.response.status >= 300)
      return yield* refused(input.url, 'http-status', { message: `the server answered HTTP ${String(first.response.status)}` })
    const html = page ? yield* readPage(input.url, first.response) : undefined
    const found: ReadonlyArray<NamedVideo | PageVideo> =
      html === undefined ? [{ url: first.url.toString(), foundIn: 'file' }] : pageVideos({ html, base: first.url.toString() })
    if (found.length === 0) return yield* refused(input.url, html !== undefined && drmMarkers.test(html) ? 'drm' : 'no-video')

    // The answer is bounded, the search is not: `pick` reaches every address the page names, listed or not.
    const candidates = found.slice(0, maxCandidates)
    const leftOut = found.length - candidates.length
    const chosen = input.pick === undefined ? (found.length === 1 ? found[0] : undefined) : found.find(candidate => candidate.url === input.pick)
    if (input.pick !== undefined && chosen === undefined)
      return yield* refused(input.url, 'pick-not-found', {
        message: `pick names no video of this page, which names ${String(found.length)}`,
      })
    const warnings: Array<string> = []
    if (leftOut > 0)
      warnings.push(
        `The page names ${String(found.length)} videos; the first ${String(maxCandidates)} are listed and ${String(leftOut)} are not. \`pick\` takes any of them by its address.`,
      )
    const answer: Types.Mutable<SaveVideoResult> = { source: input.url, candidates, leftOut, warnings, untrusted: true }
    if (chosen === undefined) return answer

    // The first answer is reused when the address was the file itself: one request, one download.
    const response =
      chosen.foundIn === 'file' && chosen.url === first.url.toString() ? first.response : (yield* request(input.url, new URL(chosen.url))).response
    // The temporary folder is scoped to the download: a refusal or a cut takes it with it, so no half file stays.
    const saved = yield* download({ requested: input.url, candidate: chosen, response }).pipe(
      Effect.scoped,
      Effect.withSpan('video download', { kind: 'client', attributes: { 'server.address': new URL(chosen.url).hostname } }),
    )
    answer.saved = saved
    if (found.length > 1) warnings.push(`The page names ${String(found.length)} videos; ${chosen.foundIn} was saved.`)

    return answer
  })

  return Effect.fn('video save')(function* (input: SaveVideoInput) {
    const requested = URL.canParse(input.url) ? new URL(input.url) : undefined
    if (requested === undefined || (requested.protocol !== 'http:' && requested.protocol !== 'https:')) return yield* refused(input.url, 'invalid-url')
    const answer = yield* save(requested, input).pipe(
      Effect.timeoutOrElse({
        duration: Duration.seconds(options.settings.timeoutSeconds),
        orElse: () =>
          Effect.fail(refused(input.url, 'timeout', { message: `the download did not finish within ${String(options.settings.timeoutSeconds)} s` })),
      }),
    )
    yield* Effect.annotateCurrentSpan({ 'video.candidates': answer.candidates.length, 'video.candidates_left_out': answer.leftOut })

    return answer
  })
})
