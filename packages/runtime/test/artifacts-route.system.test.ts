import { assert, describe, it } from '@effect/vitest'
import { artifactsGet, artifactsPut } from '@maocode/artifacts/contracts'
import { Kernel, withInvocation } from '@maocode/kernel'
import { human } from '@maocode/kernel-test/invocation'
import { Effect, Layer, Option } from 'effect'
import { FetchHttpClient, HttpClient } from 'effect/http'
import { Runtime, server } from '../src/index.ts'
import { environment, platform, scratch } from './harness.ts'

const pngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='
/** A 16-byte MP4 opening — box size, `ftyp`, `mp42`, then four distinct payload bytes — as base64. */
const mp4Base64 = 'AAAAGGZ0eXBtcDQyqrvM3Q=='
/** The EBML magic with a `webm` DocType, then payload bytes. */
const webmBase64 = 'GkXfo0KChHdlYm0RIjNE'
const alice = human('alice')

const fetchUrl = (url: string, range?: string) =>
  Effect.gen(function* () {
    const response = yield* (yield* HttpClient.HttpClient).get(url, range === undefined ? {} : { headers: { range } })
    return {
      status: response.status,
      type: response.headers['content-type'],
      contentRange: response.headers['content-range'],
      acceptRanges: response.headers['accept-ranges'],
      disposition: response.headers['content-disposition'],
      bytes: new Uint8Array(yield* response.arrayBuffer),
    }
  }).pipe(Effect.orDie)

describe('artifact read handles on the server profile', () => {
  it.layer(Layer.mergeAll(FetchHttpClient.layer, platform), { excludeTestServices: true })(it => {
    it.effect('GET /artifacts/<id>?token= serves the bytes; a token for another artifact is 403', () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* dirs.writeJson(dirs.installationFile, { server: { port: 0, tokens: [{ token: 'secret:ALICE', participant: { id: 'alice', kind: 'human' } }] } })
        yield* Effect.gen(function* () {
          const kernel = yield* Kernel
          const running = Option.getOrThrow((yield* Runtime).server)
          const image = yield* kernel.invoke(artifactsPut, { base64: pngBase64, name: 'dot.png' })
          const note = yield* kernel.invoke(artifactsPut, { text: '<script>alert(1)</script>', name: 'x.html', mediaType: 'text/html' })
          const { handle } = yield* kernel.invoke(artifactsGet, { id: image.id })
          const served = yield* fetchUrl(`${running.url}${handle.path}`)
          assert.strictEqual(served.status, 200)
          assert.strictEqual(served.type, 'image/png')
          assert.strictEqual(served.bytes.length, 70)
          const html = yield* kernel.invoke(artifactsGet, { id: note.id })
          const download = yield* fetchUrl(`${running.url}${html.handle.path}`)
          assert.strictEqual(download.type, 'application/octet-stream', 'stored HTML never renders on this origin')
          const wrong = yield* fetchUrl(`${running.url}/artifacts/${encodeURIComponent(note.id)}?token=${encodeURIComponent(handle.token)}`)
          assert.strictEqual(wrong.status, 403)
          const missing = yield* fetchUrl(`${running.url}/artifacts/${encodeURIComponent(image.id)}`)
          assert.strictEqual(missing.status, 400)

          // Video: no declared type, so the sniffed bytes are all the route has to go on.
          const clip = yield* kernel.invoke(artifactsPut, { base64: mp4Base64, name: 'clip.mp4' })
          assert.strictEqual(clip.mediaType, 'video/mp4')
          const video = yield* kernel.invoke(artifactsGet, { id: clip.id })
          const url = `${running.url}${video.handle.path}`
          const full = yield* fetchUrl(url)
          assert.strictEqual(full.status, 200)
          assert.strictEqual(full.type, 'video/mp4')
          assert.strictEqual(full.acceptRanges, 'bytes')
          assert.match(full.disposition ?? '', /^inline; filename="clip\.mp4"$/)
          assert.strictEqual(full.bytes.length, 16)

          const slice = yield* fetchUrl(url, 'bytes=4-7')
          assert.strictEqual(slice.status, 206)
          assert.strictEqual(slice.type, 'video/mp4')
          assert.strictEqual(slice.contentRange, 'bytes 4-7/16')
          assert.deepStrictEqual(Array.from(slice.bytes), [0x66, 0x74, 0x79, 0x70], 'exactly the four requested bytes')
          const openEnded = yield* fetchUrl(url, 'bytes=12-')
          assert.strictEqual(openEnded.status, 206)
          assert.strictEqual(openEnded.contentRange, 'bytes 12-15/16')
          assert.deepStrictEqual(Array.from(openEnded.bytes), [0xaa, 0xbb, 0xcc, 0xdd])
          const suffix = yield* fetchUrl(url, 'bytes=-4')
          assert.strictEqual(suffix.status, 206)
          assert.strictEqual(suffix.contentRange, 'bytes 12-15/16')
          const clamped = yield* fetchUrl(url, 'bytes=0-999')
          assert.strictEqual(clamped.status, 206)
          assert.strictEqual(clamped.contentRange, 'bytes 0-15/16', 'an end past the body is clamped, not refused')

          for (const range of ['bytes=-0', 'bytes=16-', 'bytes=99-100', 'bytes=8-4', 'bytes=0-1,4-5', 'bytes=abc', 'items=0-1', 'bytes=']) {
            const refused = yield* fetchUrl(url, range)
            assert.strictEqual(refused.status, 416, `Range ${range} is unsatisfiable`)
            assert.strictEqual(refused.contentRange, 'bytes */16', `Range ${range} names the size it could not satisfy`)
          }

          const webm = yield* kernel.invoke(artifactsPut, { base64: webmBase64, name: 'clip.webm' })
          assert.strictEqual(webm.mediaType, 'video/webm')
          const webmUrl = `${running.url}${(yield* kernel.invoke(artifactsGet, { id: webm.id })).handle.path}`
          const webmFull = yield* fetchUrl(webmUrl)
          assert.strictEqual(webmFull.status, 200)
          assert.strictEqual(webmFull.type, 'video/webm')
          const webmSlice = yield* fetchUrl(webmUrl, 'bytes=11-14')
          assert.strictEqual(webmSlice.status, 206)
          assert.strictEqual(webmSlice.contentRange, 'bytes 11-14/15')
          assert.deepStrictEqual(Array.from(webmSlice.bytes), [0x11, 0x22, 0x33, 0x44])

          // A row that declares a video type without the bytes: not video, so no ranges and no video type.
          const fake = yield* kernel.invoke(artifactsPut, { text: 'not a video', name: 'fake.mp4', mediaType: 'video/mp4' })
          assert.strictEqual(fake.mediaType, 'text/plain')
          const fakeUrl = `${running.url}${(yield* kernel.invoke(artifactsGet, { id: fake.id })).handle.path}`
          const fakeFull = yield* fetchUrl(fakeUrl, 'bytes=0-1')
          assert.strictEqual(fakeFull.status, 200, 'a range on something that is not verified video is ignored')
          assert.strictEqual(fakeFull.type, 'text/plain')
          assert.isUndefined(fakeFull.acceptRanges)
          assert.strictEqual(fakeFull.bytes.length, 11)

          const wrongVideo = yield* fetchUrl(
            `${running.url}/artifacts/${encodeURIComponent(note.id)}?token=${encodeURIComponent(video.handle.token)}`,
            'bytes=0-1',
          )
          assert.strictEqual(wrongVideo.status, 403, 'the token is checked before any byte is sliced')
        }).pipe(
          withInvocation(alice),
          Effect.provide(
            server({ project: null, pluginLoad: 'off' }).pipe(Layer.provide(environment({ NOTRECODE_HOME: dirs.home, NOTRECODE_SECRET_ALICE: 'alice-token' }))),
          ),
        )
      }).pipe(Effect.scoped),
    )
  })
})
