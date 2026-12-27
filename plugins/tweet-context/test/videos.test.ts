import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { artifactsList } from '@notrecode/artifacts/contracts'
import { type Participant, withInvocation } from '@notrecode/kernel/invocation'
import { membersAdd, orgsCreate } from '@notrecode/members'
import { Effect, Stream } from 'effect'
import { HttpServerResponse } from 'effect/http'
import type { TweetContextConfig } from '../src/config.ts'
import { animationsFrames, animationsSave } from '../src/index.ts'
import { asAgent, failureOf, mediaHosts, scratch, tweetKernel } from './harness.ts'

/**
 * `animations.save`: the video a public page holds becomes an artifact, so `animations.frames` can read the whole video
 * instead of a few stills. Every case runs against a loopback server standing in for the public hosts, on a scratch home.
 */

/** A small ISO base media file: `ftyp` with the `mp42` brand is what `sniffMediaType` names `video/mp4`. */
const mp4 = new Uint8Array([
  0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32, 0x00, 0x00, 0x00, 0x00, 0x6d, 0x70, 0x34, 0x32, 0x69, 0x73, 0x6f, 0x6d,
])
/** A PNG, to prove the media type is read from the bytes and not from the header. */
const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d])

const page = (body: string) => `<!doctype html><html><head><title>Demo</title></head><body>${body}</body></html>`

/** Every answer the stub gives: the video file, the four places a page names one, several, a playlist, a wall, a cut. */
const stub = () =>
  mediaHosts(request => {
    const html = (body: string) => Effect.succeed(HttpServerResponse.text(page(body), { contentType: 'text/html' }))
    switch (request.path) {
      case '/direct.mp4':
        return Effect.succeed(HttpServerResponse.uint8Array(mp4, { contentType: 'video/mp4' }))
      case '/plain.mp4':
        return Effect.succeed(HttpServerResponse.uint8Array(mp4, { contentType: 'application/octet-stream' }))
      case '/video.html':
        return html('<video controls src="/plain.mp4" poster="/poster.png"></video>')
      case '/source.html':
        return html('<video controls><source src="/direct.mp4" type="video/mp4"><source src="/plain.mp4" type="video/mp4"></video>')
      case '/og.html':
        return Effect.succeed(
          HttpServerResponse.text(
            '<html><head><meta property="og:video" content="https://cdn.example/plain.mp4"><meta property="og:video:type" content="video/mp4"></head><body>clip</body></html>',
            { contentType: 'text/html' },
          ),
        )
      case '/jsonld.html':
        return html(
          '<script type="application/ld+json">{"@context":"https://schema.org","@type":"VideoObject","name":"Demo","contentUrl":"/plain.mp4"}</script>',
        )
      case '/several.html':
        return html('<video src="/plain.mp4"></video><video src="/direct.mp4"></video>')
      // 60 videos: more than one answer lists, so the count that was left out is answered with them.
      case '/many.html':
        return html(Array.from({ length: 60 }, (_, index) => `<video src="/direct.mp4?v=${String(index)}"></video>`).join(''))
      // A last segment that is not valid percent-encoding: the file name keeps it raw instead of failing the save.
      case '/encoded.html':
        return html('<video src="/clip%E0%A4%A.mp4"></video>')
      case '/clip%E0%A4%A.mp4':
        return Effect.succeed(HttpServerResponse.uint8Array(mp4, { contentType: 'video/mp4' }))
      case '/empty.html':
        return html('<p>a page with a picture and no video</p><img src="/poster.png">')
      case '/playlist.html':
        return html('<video src="/clip.m3u8"></video>')
      case '/signed-in.html':
        return Effect.succeed(HttpServerResponse.empty({ status: 403, headers: { 'content-type': 'text/html' } }))
      case '/huge-by-header.mp4':
        // 4 MB announced in `content-length`, over the 2 MB cap: the length alone refuses it, before a byte is read.
        return Effect.succeed(HttpServerResponse.uint8Array(new Uint8Array(4_000_000), { contentType: 'video/mp4' }))
      case '/huge-while-streaming.mp4':
        return Effect.succeed(HttpServerResponse.stream(Stream.concat(Stream.make(mp4), Stream.make(new Uint8Array(4_000_000))), { contentType: 'video/mp4' }))
      case '/cut.mp4':
        // The body stops after 8 bytes of the 1 MB it announced: the connection was cut, not the file shortened.
        return Effect.succeed(
          HttpServerResponse.stream(Stream.make(mp4.subarray(0, 8)), {
            contentType: 'video/mp4',
            headers: { 'content-length': '1048576' },
          }),
        )
      case '/not-a-video.mp4':
        return Effect.succeed(HttpServerResponse.uint8Array(png, { contentType: 'video/mp4' }))
      case '/to-private.mp4':
        return Effect.succeed(HttpServerResponse.empty({ status: 302, headers: { location: 'http://10.1.2.3/clip.mp4' } }))
      default:
        return Effect.succeed(HttpServerResponse.empty({ status: 404 }))
    }
  })

/** The stub hosts are allow-listed the way a person allows an intranet host; nothing else is reachable, and 2 MB is the cap. */
const config: TweetContextConfig = {
  ffmpeg: ['notrecode-test-no-such-ffmpeg'],
  videos: { allowHosts: ['page.example', 'cdn.example'], maxBytes: 2_000_000, timeoutSeconds: 10 },
}

/** A kernel with a stub server, the artifacts store, a scratch workspace and this plugin. */
const withKernel = <A, E>(run: (context: { readonly kernel: Effect.Success<ReturnType<typeof tweetKernel>> }) => Effect.Effect<A, E>) =>
  Effect.gen(function* () {
    const dir = yield* scratch
    const hosts = yield* stub()
    const kernel = yield* tweetKernel({ scratch: dir, plugin: { http: hosts.http, config } })
    return yield* run({ kernel })
  }).pipe(Effect.provide(NodeServices.layer))

const stored = (kernel: Effect.Success<ReturnType<typeof tweetKernel>>) => Effect.map(kernel.invoke(artifactsList, {}), listed => listed.artifacts.length)

describe('animations.save', () => {
  it.live('saves a direct video file address as an artifact and names where it came from', () =>
    withKernel(({ kernel }) =>
      Effect.gen(function* () {
        const saved = yield* kernel.invoke(animationsSave, { url: 'https://page.example/direct.mp4' })
        assert.strictEqual(saved.candidates.length, 1)
        assert.strictEqual(saved.candidates[0]?.foundIn, 'file')
        assert.isDefined(saved.saved)
        assert.strictEqual(saved.saved?.mediaType, 'video/mp4')
        assert.strictEqual(saved.saved?.size, mp4.byteLength)
        assert.strictEqual(saved.saved?.foundIn, 'file')
        assert.match(saved.saved?.uri ?? '', /^artifact:sha256:[0-9a-f]{64}$/u)
        assert.isUndefined(saved.saved?.durationSeconds, 'no ffmpeg on this host: the duration is simply unknown')
        assert.isTrue(saved.untrusted)
        assert.deepStrictEqual(saved.warnings, [])
      }),
    ),
  )

  it.live('finds the video in each of the four places a page names one', () =>
    withKernel(({ kernel }) =>
      Effect.forEach(
        [
          { page: 'video.html', foundIn: '<video src>', url: 'https://page.example/plain.mp4' },
          { page: 'source.html', foundIn: '<source src>', url: 'https://page.example/direct.mp4' },
          { page: 'og.html', foundIn: 'og:video', url: 'https://cdn.example/plain.mp4' },
          { page: 'jsonld.html', foundIn: 'VideoObject.contentUrl', url: 'https://page.example/plain.mp4' },
        ],
        expected =>
          Effect.gen(function* () {
            const saved = yield* kernel.invoke(animationsSave, { url: `https://page.example/${expected.page}` })
            assert.deepStrictEqual(
              saved.candidates.map(candidate => ({ url: candidate.url, foundIn: candidate.foundIn })),
              expected.page === 'source.html'
                ? [
                    { url: 'https://page.example/direct.mp4', foundIn: '<source src>' },
                    { url: 'https://page.example/plain.mp4', foundIn: '<source src>' },
                  ]
                : [{ url: expected.url, foundIn: expected.foundIn }],
              expected.page,
            )
            if (expected.page === 'source.html') {
              assert.isUndefined(saved.saved, 'two <source> elements: the caller names one')
              const picked = yield* kernel.invoke(animationsSave, { url: 'https://page.example/source.html', pick: expected.url })
              assert.strictEqual(picked.saved?.mediaType, 'video/mp4')
              assert.strictEqual(picked.saved?.url, expected.url)
              return
            }
            assert.strictEqual(saved.saved?.foundIn, expected.foundIn, expected.page)
            assert.strictEqual(saved.saved?.url, expected.url, expected.page)
            assert.strictEqual(saved.saved?.mediaType, 'video/mp4', expected.page)
          }),
        { concurrency: 1 },
      ),
    ),
  )

  it.live('answers every video of a page, saves none of them, then saves the one pick names', () =>
    withKernel(({ kernel }) =>
      Effect.gen(function* () {
        const listed = yield* kernel.invoke(animationsSave, { url: 'https://page.example/several.html' })
        assert.deepStrictEqual(
          listed.candidates.map(candidate => candidate.url),
          ['https://page.example/plain.mp4', 'https://page.example/direct.mp4'],
        )
        assert.isUndefined(listed.saved)
        assert.strictEqual(yield* stored(kernel), 0)
        const picked = yield* kernel.invoke(animationsSave, { url: 'https://page.example/several.html', pick: 'https://page.example/direct.mp4' })
        assert.strictEqual(picked.saved?.url, 'https://page.example/direct.mp4')
        assert.strictEqual(yield* stored(kernel), 1)
      }),
    ),
  )

  it.live('refuses what it cannot save with a reason and the one next step, storing nothing', () =>
    withKernel(({ kernel }) =>
      Effect.gen(function* () {
        const refusals = [
          { input: { url: 'https://page.example/empty.html' }, reasons: ['no-video'] },
          { input: { url: 'https://page.example/playlist.html' }, reasons: ['stream'] },
          { input: { url: 'https://page.example/signed-in.html' }, reasons: ['sign-in'] },
          { input: { url: 'https://page.example/huge-by-header.mp4' }, reasons: ['too-large'] },
          { input: { url: 'https://page.example/huge-while-streaming.mp4' }, reasons: ['too-large'] },
          { input: { url: 'https://page.example/not-a-video.mp4' }, reasons: ['unsupported-type'] },
          { input: { url: 'https://page.example/to-private.mp4' }, reasons: ['blocked'] },
          // The platform client surfaces a body cut short as a failed request, so either reason is the cut.
          { input: { url: 'https://page.example/cut.mp4' }, reasons: ['cut', 'unreachable'] },
          { input: { url: 'https://page.example/direct.mp4', pick: 'https://page.example/other.mp4' }, reasons: ['pick-not-found'] },
          { input: { url: 'file:///etc/passwd' }, reasons: ['invalid-url'] },
        ] as const
        yield* Effect.forEach(refusals, refusal =>
          Effect.gen(function* () {
            const failed = failureOf(yield* Effect.exit(kernel.invoke(animationsSave, refusal.input).pipe(asAgent)))
            assert.strictEqual(failed._tag, 'AnimationsSaveFailed', refusal.input.url)
            if (failed._tag !== 'AnimationsSaveFailed') return
            assert.include(refusal.reasons, failed.reason, `${refusal.input.url}: ${failed.message}`)
            assert.isAbove(failed.hint.length, 0, `${refusal.input.url} says what to do next`)
          }),
        )
        assert.strictEqual(yield* stored(kernel), 0, 'a refused or cut download leaves no file')
      }),
    ),
  )

  it.live('names what the refusal found: the private address a redirect pointed at', () =>
    withKernel(({ kernel }) =>
      Effect.gen(function* () {
        const failed = failureOf(yield* Effect.exit(kernel.invoke(animationsSave, { url: 'https://page.example/to-private.mp4' }).pipe(asAgent)))
        assert.include(failed.message, '10.1.2.3')
        assert.include(failed.message, 'refused')
      }),
    ),
  )

  it.live('keeps a last segment that is not valid percent-encoding as it is, instead of failing after the download', () =>
    withKernel(({ kernel }) =>
      Effect.gen(function* () {
        const saved = yield* kernel.invoke(animationsSave, { url: 'https://page.example/encoded.html' }).pipe(asAgent)
        assert.strictEqual(saved.saved?.mediaType, 'video/mp4')
        const names = yield* kernel.invoke(artifactsList, {}).pipe(Effect.map(listed => listed.artifacts.map(artifact => artifact.name)))
        assert.deepStrictEqual(names, ['clip-E0-A4-A.mp4'], 'the raw segment, sanitized, is the artifact name')
      }),
    ),
  )

  it.live('answers at most 50 of the videos a page names, says how many were left out, and still saves the one pick names', () =>
    withKernel(({ kernel }) =>
      Effect.gen(function* () {
        const listed = yield* kernel.invoke(animationsSave, { url: 'https://page.example/many.html' }).pipe(asAgent)
        assert.strictEqual(listed.candidates.length, 50)
        assert.strictEqual(listed.leftOut, 10)
        assert.isUndefined(listed.saved)
        assert.isTrue(
          listed.warnings.some(line => line.includes('10')),
          listed.warnings.join(' / '),
        )
        // A video past the 50 answered is still named by pick: the whole list is searched, only the answer is bounded.
        const picked = yield* kernel
          .invoke(animationsSave, { url: 'https://page.example/many.html', pick: 'https://page.example/direct.mp4?v=59' })
          .pipe(asAgent)
        assert.strictEqual(picked.saved?.url, 'https://page.example/direct.mp4?v=59')
      }),
    ),
  )

  it.live('refuses a viewer before the page is requested, and saves for a member who may queue', () =>
    Effect.gen(function* () {
      const dir = yield* scratch
      const hosts = yield* stub()
      const kernel = yield* tweetKernel({ scratch: dir, plugin: { http: hosts.http, config }, members: true })
      const person = (id: string) => ({ participant: { id, kind: 'human' } satisfies Participant, scope: {}, correlationId: 'test' })
      yield* kernel.invoke(orgsCreate, { id: 'acme', name: 'Acme' }).pipe(withInvocation(person('root')))
      yield* kernel.invoke(membersAdd, { org: 'acme', participant: 'watcher', role: 'viewer' }).pipe(withInvocation(person('root')))
      yield* kernel.invoke(membersAdd, { org: 'acme', participant: 'runner', role: 'member' }).pipe(withInvocation(person('root')))

      const before = hosts.received.length
      const refused = failureOf(
        yield* Effect.exit(kernel.invoke(animationsSave, { url: 'https://page.example/direct.mp4' }).pipe(withInvocation(person('watcher')))),
      )
      assert.strictEqual(refused._tag, 'OperationDenied')
      assert.include(refused._tag === 'OperationDenied' ? refused.reason : '', 'animations.save')
      assert.strictEqual(hosts.received.length, before, 'saving a video is a queue right: the refusal comes before any request leaves')

      const saved = yield* kernel.invoke(animationsSave, { url: 'https://page.example/direct.mp4' }).pipe(withInvocation(person('runner')))
      assert.isDefined(saved.saved, 'a member holds queue, so the same call goes through')
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.live('reads a saved video through artifacts.get, and refuses one it cannot read instead of guessing a path', () =>
    withKernel(({ kernel }) =>
      Effect.gen(function* () {
        const failed = failureOf(yield* Effect.exit(kernel.invoke(animationsFrames, { path: `artifact:sha256:${'0'.repeat(64)}` }).pipe(asAgent)))
        assert.strictEqual(failed._tag, 'AnimationFramesFailed')
        assert.strictEqual(failed._tag === 'AnimationFramesFailed' ? failed.reason : '', 'artifact-unavailable')
        assert.include(failed.message, 'could not be read')
        assert.isAbove(failed._tag === 'AnimationFramesFailed' ? failed.hint.length : 0, 0)
      }),
    ),
  )
})
