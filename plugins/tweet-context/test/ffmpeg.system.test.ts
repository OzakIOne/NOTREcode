import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { artifactIdOf, artifactsGet } from '@notrecode/artifacts/contracts'
import { Effect, FileSystem } from 'effect'
import { Base64 } from 'effect/encoding'
import { HttpServerResponse } from 'effect/http'
import { animationsFrames, animationsSave, tweetsContext } from '../src/index.ts'
import type { AnimationFramesInput } from '../src/contracts.ts'
import { asAgent, failureOf, ffmpegFixture, isJpeg, mediaHosts, scratch, tweetKernel } from './harness.ts'

/**
 * The real ffmpeg on PATH: a 40 px red box overlaid on white, its `x` and `y` ffmpeg expressions of `t` evaluated per
 * frame, so each clip's true timing is known. Ported from `@dshfiles/tweet-context` `tests/animation-frames.spec.ts`.
 */
const boxClip = (input: { readonly file: string; readonly x: string; readonly y?: string; readonly seconds?: number; readonly rate?: number }) =>
  ffmpegFixture([
    '-f',
    'lavfi',
    '-i',
    `color=c=white:s=320x180:r=${String(input.rate ?? 25)}:d=${String(input.seconds ?? 2)}`,
    '-f',
    'lavfi',
    '-i',
    `color=c=red:s=40x40:r=${String(input.rate ?? 25)}:d=${String(input.seconds ?? 2)}`,
    '-filter_complex',
    `[0:v][1:v]overlay=x='${input.x}':y='${input.y ?? '60'}':shortest=1,format=yuv420p`,
    '-c:v',
    'mpeg4',
    '-q:v',
    '2',
    '-y',
    input.file,
  ])

/** Rest at x=0, slide linearly to x=200 between 0.5 s and 1.5 s, rest again. */
const SLIDE = 'if(lt(t,0.5),0,if(lt(t,1.5),(t-0.5)*200,200))'

const imageBytes = (kernel: Effect.Success<ReturnType<typeof tweetKernel>>, uri: string) =>
  kernel.invoke(artifactsGet, { id: artifactIdOf(uri) ?? '', include: 'base64' }).pipe(Effect.map(found => Base64.decode(found.base64 ?? '')))

describe('animations.frames', () => {
  it.live(
    'times a slide in an MP4 and stores the frames before, during and after it as JPEG artifacts',
    () =>
      Effect.gen(function* () {
        const dir = yield* scratch
        yield* boxClip({ file: dir.file('workspace', 'slide.mp4'), x: SLIDE })
        const kernel = yield* tweetKernel({ scratch: dir })
        const output = yield* kernel.invoke(animationsFrames, { path: 'slide.mp4' }).pipe(asAgent)
        assert.deepInclude(output.source, { width: 320, height: 180, frameRate: 25, durationSeconds: 2 })
        assert.deepInclude(output.window, { startSeconds: 0, endSeconds: 2, scanFps: 25, timingPrecisionSeconds: 0.04 })
        assert.deepStrictEqual(
          output.timeline.map(entry => entry.kind),
          ['still', 'motion', 'still'],
        )
        const [motion] = output.motions
        assert.strictEqual(output.motions.length, 1)
        assert.isAtLeast(motion?.startSeconds ?? 0, 0.44)
        assert.isAtMost(motion?.startSeconds ?? 1, 0.52)
        assert.isAtLeast(motion?.endSeconds ?? 0, 1.48)
        assert.isAtMost(motion?.endSeconds ?? 2, 1.56)
        assert.strictEqual(motion?.timing?.nearest, 'linear')
        assert.includeMembers(
          output.frames.map(frame => frame.role),
          ['before', 'during', 'after'],
        )
        assert.isAtMost(output.frames.length, 12)
        assert.deepStrictEqual(
          output.frames.map(frame => frame.image),
          output.images.map(image => image.uri),
        )
        assert.match(output.images[0]?.name ?? '', /^slide-\d+\.\d{3}s\.jpg$/u)
        const first = yield* imageBytes(kernel, output.images[0]?.uri ?? '')
        assert.isTrue(first._tag === 'Success' && isJpeg(first.success), 'the stored frame is a JPEG')
        assert.deepStrictEqual(output.warnings, [])
      }).pipe(Effect.provide(NodeServices.layer)),
    60_000,
  )

  it.live(
    'reads an animated GIF at its own rate, separates staggered motions and finds the period of a loop',
    () =>
      Effect.gen(function* () {
        const dir = yield* scratch
        const kernel = yield* tweetKernel({ scratch: dir })
        yield* boxClip({ file: dir.file('slide.mp4'), x: SLIDE })
        yield* ffmpegFixture(['-i', dir.file('slide.mp4'), '-vf', 'fps=12.5,scale=160:-1', '-y', dir.file('slide.gif')])
        const gif = yield* kernel.invoke(animationsFrames, { path: dir.file('slide.gif'), maxFrames: 4 })
        assert.deepInclude(gif.source, { width: 160, height: 90, frameRate: 12.5, codec: 'gif' })
        assert.strictEqual(gif.motions.length, 1)
        assert.isAtMost(gif.frames.length, 4)

        yield* boxClip({
          file: dir.file('stagger.mp4'),
          x: 'if(lt(t,0.2),0,if(lt(t,0.6),(t-0.2)*300,120))',
          y: 'if(lt(t,1.2),20,if(lt(t,1.6),20+(t-1.2)*200,100))',
        })
        const staggered = yield* kernel.invoke(animationsFrames, { path: dir.file('stagger.mp4') })
        assert.deepStrictEqual(
          staggered.timeline.map(entry => entry.kind),
          ['still', 'motion', 'still', 'motion', 'still'],
        )
        const second = yield* kernel.invoke(animationsFrames, { path: dir.file('stagger.mp4'), startSeconds: 1, endSeconds: 2 })
        assert.strictEqual(second.motions.length, 1)

        yield* boxClip({ file: dir.file('loop.mp4'), x: '140+60*sin(2*PI*t/0.5)', seconds: 3 })
        const loop = yield* kernel.invoke(animationsFrames, { path: dir.file('loop.mp4') })
        assert.closeTo(loop.motions[0]?.repeatsEverySeconds ?? 0, 0.5, 0.05)
        assert.isUndefined(loop.motions[0]?.timing)
      }).pipe(Effect.provide(NodeServices.layer)),
    60_000,
  )

  it.live(
    'refuses unusable files, windows and paths with what to do next',
    () =>
      Effect.gen(function* () {
        const dir = yield* scratch
        const fs = yield* FileSystem.FileSystem
        const kernel = yield* tweetKernel({ scratch: dir })
        const refusal = (input: AnimationFramesInput) => Effect.map(Effect.exit(kernel.invoke(animationsFrames, input)), failureOf)
        assert.deepInclude(yield* refusal({ path: dir.file('absent.gif') }), { _tag: 'AnimationFramesFailed', reason: 'not-found' })
        assert.deepInclude(yield* refusal({ path: dir.dir }), { reason: 'not-a-file' })
        yield* fs.writeFileString(dir.file('huge.mp4'), '')
        yield* fs.truncate(dir.file('huge.mp4'), 100_000_001)
        const huge = yield* refusal({ path: dir.file('huge.mp4') })
        assert.include(huge._tag === 'AnimationFramesFailed' ? huge.hint : '', 'ffmpeg -ss')
        yield* fs.writeFileString(dir.file('notes.gif'), 'not an animation')
        assert.deepInclude(yield* refusal({ path: dir.file('notes.gif') }), { reason: 'unreadable' })
        yield* ffmpegFixture(['-f', 'lavfi', '-i', 'sine=d=1', '-y', dir.file('tone.wav')])
        assert.deepInclude(yield* refusal({ path: dir.file('tone.wav') }), { reason: 'no-video' })
        yield* boxClip({ file: dir.file('slide.mp4'), x: SLIDE })
        const outside = yield* refusal({ path: dir.file('slide.mp4'), startSeconds: 5 })
        assert.deepInclude(outside, { reason: 'invalid-window' })
        assert.include(outside._tag === 'AnimationFramesFailed' ? outside.message : '', 'the clip lasts 2 s')

        const agentOutside = failureOf(yield* Effect.exit(kernel.invoke(animationsFrames, { path: dir.file('slide.mp4') }).pipe(asAgent)))
        assert.deepInclude(agentOutside, { _tag: 'AnimationFramesFailed', reason: 'outside-workspace' })
        assert.include(agentOutside._tag === 'AnimationFramesFailed' ? agentOutside.hint : '', 'copy the clip into the workspace')
      }).pipe(Effect.provide(NodeServices.layer)),
    60_000,
  )

  it.live('names the missing ffmpeg and how to get it, Nix included', () =>
    Effect.gen(function* () {
      const dir = yield* scratch
      const fs = yield* FileSystem.FileSystem
      yield* fs.writeFileString(dir.file('clip.gif'), 'GIF89a')
      const kernel = yield* tweetKernel({ scratch: dir, plugin: { config: { ffmpeg: ['notrecode-test-no-such-ffmpeg'] } } })
      const missing = failureOf(yield* Effect.exit(kernel.invoke(animationsFrames, { path: dir.file('clip.gif') })))
      assert.deepInclude(missing, { _tag: 'AnimationFramesFailed', reason: 'ffmpeg-missing' })
      assert.include(missing._tag === 'AnimationFramesFailed' ? missing.hint : '', '["comma","ffmpeg"]')
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})

describe('tweets.context with video', () => {
  it.live(
    'downloads the recorded post’s MP4 variant and stores content-aware stills as artifacts',
    () =>
      Effect.gen(function* () {
        const dir = yield* scratch
        const fs = yield* FileSystem.FileSystem
        const answer = yield* fs.readFileString(new URL('./fixtures/fxembed-thread-2111694212857266430.json', import.meta.url).pathname)
        yield* ffmpegFixture(['-f', 'lavfi', '-i', 'testsrc=s=320x240:r=10:d=4', '-c:v', 'mpeg4', '-pix_fmt', 'yuv420p', '-y', dir.file('clip.mp4')])
        const video = yield* fs.readFile(dir.file('clip.mp4'))
        const hosts = yield* mediaHosts(request =>
          Effect.succeed(
            request.host === 'api.fxtwitter.com'
              ? HttpServerResponse.text(answer, { contentType: 'application/json' })
              : HttpServerResponse.uint8Array(video, { contentType: 'video/mp4', headers: { 'content-length': String(video.byteLength) } }),
          ),
        )
        const kernel = yield* tweetKernel({ scratch: dir, plugin: { http: hosts.http } })
        const result = yield* kernel.invoke(tweetsContext, { url: 'https://x.com/preetsuthar17/status/2111694212857266430', maxFrames: 4 })
        assert.deepStrictEqual(result.post.warnings, [])
        const [sampled] = result.post.videos
        assert.strictEqual(sampled?.durationSeconds, 21.633)
        assert.isAbove(sampled?.frames.length ?? 0, 0)
        assert.isAtMost(sampled?.frames.length ?? 0, 4)
        assert.deepStrictEqual(
          sampled?.frames.map(frame => frame.image),
          result.images.map(image => image.uri),
        )
        assert.match(result.images[0]?.name ?? '', /^tweet-2111694212857266430-frame-01\.jpg$/u)
        const first = yield* imageBytes(kernel, result.images[0]?.uri ?? '')
        assert.isTrue(first._tag === 'Success' && isJpeg(first.success))
      }).pipe(Effect.provide(NodeServices.layer)),
    60_000,
  )
})

describe('animations.save', () => {
  it.live(
    'saves the video a public page holds and reads its animation back from the artifact',
    () =>
      Effect.gen(function* () {
        const dir = yield* scratch
        const fs = yield* FileSystem.FileSystem
        yield* boxClip({ file: dir.file('workspace', 'page.mp4'), x: SLIDE })
        const video = yield* fs.readFile(dir.file('workspace', 'page.mp4'))
        const html = '<!doctype html><html><body><video controls src="/page.mp4"></video></body></html>'
        const hosts = yield* mediaHosts(request =>
          Effect.succeed(
            request.path === '/page.html'
              ? HttpServerResponse.text(html, { contentType: 'text/html' })
              : HttpServerResponse.uint8Array(video, { contentType: 'video/mp4', headers: { 'content-length': String(video.byteLength) } }),
          ),
        )
        const kernel = yield* tweetKernel({
          scratch: dir,
          plugin: { http: hosts.http, config: { videos: { allowHosts: ['page.example'] } } },
        })
        const saved = yield* kernel.invoke(animationsSave, { url: 'https://page.example/page.html' }).pipe(asAgent)
        assert.strictEqual(saved.candidates.length, 1)
        assert.strictEqual(saved.candidates[0]?.foundIn, '<video src>')
        assert.strictEqual(saved.saved?.mediaType, 'video/mp4')
        assert.strictEqual(saved.saved?.size, video.byteLength)
        assert.strictEqual(saved.saved?.foundIn, '<video src>')
        assert.strictEqual(saved.saved?.durationSeconds, 2)
        assert.isTrue(saved.untrusted)
        assert.deepStrictEqual(hosts.received, ['/page.example/page.html', '/page.example/page.mp4'])

        // The chain: the artifact reference the save answered is what the timing call reads.
        const frames = yield* kernel.invoke(animationsFrames, { path: saved.saved?.uri ?? '', maxFrames: 4 }).pipe(asAgent)
        assert.deepInclude(frames.source, { width: 320, height: 180, frameRate: 25, durationSeconds: 2 })
        // Read through artifacts.get into a folder scoped to the call: the answer names the reference it was given, and
        // the workspace keeps only the file the person wrote there.
        assert.strictEqual(frames.source.path, saved.saved?.uri)
        assert.deepStrictEqual(yield* fs.readDirectory(dir.file('workspace')), ['page.mp4'])
        assert.strictEqual(frames.motions.length, 1)
        assert.isAbove(frames.frames.length, 0)
        assert.strictEqual(frames.images.length, frames.frames.length)
      }).pipe(Effect.provide(NodeServices.layer)),
    60_000,
  )
})
