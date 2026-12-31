import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@notrecode/kernel/invocation'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { type ModelRequest, modelsInvoke, scriptedModels } from '@notrecode/models'
import type { UserAttachment } from '@notrecode/models/contracts'
import { messagesSend, threadsCreate } from '@notrecode/threads/contracts'
import { Effect, Schema, Stream } from 'effect'
import type { Prompt } from 'effect/ai'
import { Base64 } from 'effect/encoding'
import { artifactsGet, artifactsPut } from '../src/contracts.ts'
import { imageSizeOf } from '@notrecode/runtime-contracts/image-size'
import { alice, artifactsKernel, pngBytes, scratch } from './harness.ts'

/** `count` distinct PNGs: the same pixel with a different trailing byte, so content addressing keeps them apart. */
const distinctPngs = (count: number) =>
  Array.from({ length: count }, (_, index) => {
    const bytes = pngBytes()
    const padded = new Uint8Array(bytes.length + 1)
    padded.set(bytes)
    padded[bytes.length] = index
    return Base64.encode(padded)
  })

/** A PNG whose header declares `width`×`height`, `padding` bytes long past the pixel, unique through `index`. */
const pngOf = (options: { readonly width: number; readonly height: number; readonly index: number; readonly padding?: number }) => {
  const bytes = pngBytes()
  const out = new Uint8Array(bytes.length + 4 + (options.padding ?? 0))
  out.set(bytes)
  const view = new DataView(out.buffer)
  view.setUint32(16, options.width)
  view.setUint32(20, options.height)
  view.setUint32(bytes.length, options.index)
  return out
}

const decodeMessage = Schema.decodeUnknownSync(messagesSend.output)

const run = (kernel: KernelShape, request: ModelRequest) => Stream.runCollect(kernel.stream(modelsInvoke, request))

/** What the provider was given in user turns: each file part as `file`, each text part as itself. */
const userParts = (prompt: Prompt.Prompt) =>
  prompt.content.flatMap(message => (message.role === 'user' ? message.content.map(part => (part.type === 'text' ? part.text : 'file')) : []))

const visionKernel = (prompts: Array<Prompt.Prompt>) =>
  Effect.gen(function* () {
    const dir = yield* scratch
    return yield* artifactsKernel({
      scratch: dir,
      providers: [scriptedModels({ turns: [{ text: ['seen'] }], repeat: true, vision: true, onPrompt: prompt => prompts.push(prompt) })],
    })
  })

/** Stores `count` distinct screenshots and returns them as the references a user message carries. */
const storedShots = (
  kernel: KernelShape,
  count: number,
  prefix: string,
  size?: { readonly width: number; readonly height: number; readonly padding?: number },
) =>
  Effect.forEach(
    size === undefined ? distinctPngs(count) : Array.from({ length: count }, (_, index) => Base64.encode(pngOf({ ...size, index }))),
    (base64, index) =>
      kernel
        .invoke(artifactsPut, { base64: base64, name: `${prefix}-${index + 1}.png` })
        .pipe(
          Effect.map((artifact): UserAttachment => ({ _tag: 'Ref', uri: artifact.uri, mediaType: artifact.mediaType, name: `${prefix}-${index + 1}.png` })),
        ),
  )

describe('what one message may carry', () => {
  it.live('a message with 30 screenshots is accepted and keeps all 30', () =>
    Effect.gen(function* () {
      const dir = yield* scratch
      const kernel = yield* artifactsKernel({ scratch: dir })
      const thread = yield* kernel.invoke(threadsCreate, { title: 'Thirty screenshots' })
      const attachments = distinctPngs(30).map((base64, index) => ({ base64, name: `shot-${index + 1}.png` }))
      const sent = decodeMessage(yield* kernel.invokeEncoded('messages.send', { thread: thread.id, parts: [{ _tag: 'Text', text: 'look' }], attachments }))
      assert.strictEqual(sent.parts.filter(part => part._tag === 'AttachmentRef').length, 30)
    }).pipe(withInvocation(alice), Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('every screenshot of the newest message reaches the model; older ones are described with how to see them', () =>
    Effect.gen(function* () {
      const prompts: Array<Prompt.Prompt> = []
      const kernel = yield* visionKernel(prompts)
      const earlier = yield* storedShots(kernel, 10, 'earlier')
      const newest = yield* storedShots(kernel, 30, 'newest')
      yield* run(kernel, {
        model: 'scripted/default',
        messages: [
          { role: 'user', content: 'first', attachments: earlier },
          { role: 'assistant', content: [{ _tag: 'Text', text: 'ok' }] },
          { role: 'user', content: 'second', attachments: newest },
        ],
      })
      const parts = userParts(prompts[0]!)
      assert.strictEqual(parts.filter(part => part === 'file').length, 30)
      assert.notInclude(parts.join('\n'), 'newest-', 'no screenshot of the newest message is held back')
      assert.match(parts[0] ?? '', /earlier-1\.png .*artifacts\.get/)
    }).pipe(withInvocation(alice), Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('past the provider cap of 100 images, each held-back screenshot is named to the agent with how to view it', () =>
    Effect.gen(function* () {
      const prompts: Array<Prompt.Prompt> = []
      const kernel = yield* visionKernel(prompts)
      const newest = yield* storedShots(kernel, 101, 'shot')
      yield* run(kernel, { model: 'scripted/default', messages: [{ role: 'user', content: 'look', attachments: newest }] })
      const parts = userParts(prompts[0]!)
      assert.strictEqual(parts.filter(part => part === 'file').length, 100)
      assert.match(parts[0] ?? '', /shot-1\.png .*not sent with this request.*artifacts\.get/)
    }).pipe(withInvocation(alice), Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it('reads the pixel size from PNG, GIF, WebP and JPEG headers', () => {
    assert.deepStrictEqual(imageSizeOf(pngOf({ width: 2880, height: 1800, index: 0 })), { width: 2880, height: 1800 })
    assert.deepStrictEqual(imageSizeOf(Uint8Array.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x40, 0x01, 0xf0, 0x00])), { width: 320, height: 240 })
    const vp8x = new Uint8Array(30)
    vp8x.set([...'RIFF'].map(char => char.charCodeAt(0)))
    vp8x.set(
      [...'WEBPVP8X'].map(char => char.charCodeAt(0)),
      8,
    )
    vp8x.set([0x3f, 0x0b, 0x00, 0x07, 0x07, 0x00], 24)
    assert.deepStrictEqual(imageSizeOf(vp8x), { width: 2880, height: 1800 })
    const jpeg = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x07, 0x08, 0x0b, 0x40, 0x03, 0, 0, 0, 0, 0, 0])
    assert.deepStrictEqual(imageSizeOf(jpeg), { width: 2880, height: 1800 })
    assert.isUndefined(imageSizeOf(Uint8Array.from([1, 2, 3])))
  })

  it.live('more than 20 screenshots over 2000 px go 20 per request, the rest named to the agent', () =>
    Effect.gen(function* () {
      const prompts: Array<Prompt.Prompt> = []
      const kernel = yield* visionKernel(prompts)
      const newest = yield* storedShots(kernel, 25, 'retina', { width: 2880, height: 1800 })
      yield* run(kernel, { model: 'scripted/default', messages: [{ role: 'user', content: 'look', attachments: newest }] })
      const parts = userParts(prompts[0]!)
      assert.strictEqual(parts.filter(part => part === 'file').length, 20)
      assert.strictEqual(parts[0]?.match(/not sent with this request/g)?.length, 5)
      assert.match(parts[0] ?? '', /retina-1\.png .*2880×1800.*artifacts\.get/)
    }).pipe(withInvocation(alice), Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('an image past what any provider accepts is described with its size instead of failing the request', () =>
    Effect.gen(function* () {
      const prompts: Array<Prompt.Prompt> = []
      const kernel = yield* visionKernel(prompts)
      const [huge] = yield* storedShots(kernel, 1, 'huge', { width: 9000, height: 600 })
      const [heavy] = yield* storedShots(kernel, 1, 'heavy', { width: 800, height: 600, padding: 4 * 1024 * 1024 })
      const [fine] = yield* storedShots(kernel, 1, 'fine', { width: 800, height: 600 })
      yield* run(kernel, { model: 'scripted/default', messages: [{ role: 'user', content: 'look', attachments: [huge!, heavy!, fine!] }] })
      const parts = userParts(prompts[0]!)
      assert.strictEqual(parts.filter(part => part === 'file').length, 1)
      assert.match(parts[0] ?? '', /huge-1\.png .*9000×600.*too large for a model/)
      assert.match(parts[0] ?? '', /heavy-1\.png \(4\.0 MB.*too large for a model/)
    }).pipe(withInvocation(alice), Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('screenshots past 20 MB together go in the following requests, named to the agent', () =>
    Effect.gen(function* () {
      const prompts: Array<Prompt.Prompt> = []
      const kernel = yield* visionKernel(prompts)
      const newest = yield* storedShots(kernel, 10, 'big', { width: 1600, height: 1000, padding: 2 * 1024 * 1024 })
      yield* run(kernel, { model: 'scripted/default', messages: [{ role: 'user', content: 'look', attachments: newest }] })
      const parts = userParts(prompts[0]!)
      const sent = parts.filter(part => part === 'file').length
      assert.isAbove(sent, 0)
      assert.isBelow(sent, 10)
      assert.strictEqual(parts[0]?.match(/not sent with this request/g)?.length, 10 - sent)
    }).pipe(withInvocation(alice), Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('long user text stays in one turn and never splits a surrogate pair between parts', () =>
    Effect.gen(function* () {
      const prompts: Array<Prompt.Prompt> = []
      const kernel = yield* visionKernel(prompts)
      const text = `${'a'.repeat(49_999)}😀${'b'.repeat(50_000)}END`
      yield* run(kernel, { model: 'scripted/default', messages: [{ role: 'user', content: text }] })
      assert.strictEqual(prompts[0]!.content.filter(message => message.role === 'user').length, 1)
      const parts = userParts(prompts[0]!)
      assert.strictEqual(parts.length, 3)
      assert.isTrue(parts.every(part => part.length <= 50_000 && part.isWellFormed()))
      assert.strictEqual(parts.join(''), text)
    }).pipe(withInvocation(alice), Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('inline text files keep their tail after the first part', () =>
    Effect.gen(function* () {
      const prompts: Array<Prompt.Prompt> = []
      const kernel = yield* visionKernel(prompts)
      const text = `${'x'.repeat(50_000)}TAIL`
      const file = { _tag: 'File', name: 'notes.txt', mediaType: 'text/plain', data: Base64.encode(new TextEncoder().encode(text)) } as const
      yield* run(kernel, { model: 'scripted/default', messages: [{ role: 'user', content: 'read', attachments: [file] }] })
      const parts = userParts(prompts[0]!)
      assert.strictEqual(parts.length, 3)
      assert.strictEqual(parts.join(''), `read<file name="notes.txt" type="text/plain">\n${text}\n</file>`)
    }).pipe(withInvocation(alice), Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('a 200 KB text attachment reaches the model whole', () =>
    Effect.gen(function* () {
      const prompts: Array<Prompt.Prompt> = []
      const kernel = yield* visionKernel(prompts)
      const text = `${'line of a long paste\n'.repeat(10_000)}THE END`
      const pasted = yield* kernel.invoke(artifactsPut, { text, name: 'pasted.txt' })
      yield* run(kernel, {
        model: 'scripted/default',
        messages: [{ role: 'user', content: 'read this', attachments: [{ _tag: 'Ref', uri: pasted.uri, mediaType: pasted.mediaType, name: 'pasted.txt' }] }],
      })
      const content = userParts(prompts[0]!).join('')
      assert.include(content, `${text}\n</file>`)
    }).pipe(withInvocation(alice), Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('text past the inline bound names the artifacts.get call that reads the rest, and that call returns it', () =>
    Effect.gen(function* () {
      const prompts: Array<Prompt.Prompt> = []
      const dir = yield* scratch
      const kernel = yield* artifactsKernel({
        scratch: dir,
        artifacts: { maxInlineTextChars: 1_000 },
        providers: [scriptedModels({ turns: [{ text: ['seen'] }], repeat: true, vision: true, onPrompt: prompt => prompts.push(prompt) })],
      })
      const text = `${'a'.repeat(1_000)}${'b'.repeat(1_000)}TAIL`
      const log = yield* kernel.invoke(artifactsPut, { text, name: 'build.log' })
      yield* run(kernel, {
        model: 'scripted/default',
        messages: [{ role: 'user', content: 'why?', attachments: [{ _tag: 'Ref', uri: log.uri, mediaType: log.mediaType, name: 'build.log' }] }],
      })
      const content = userParts(prompts[0]!).join('')
      assert.include(content, `artifacts.get ${log.id} with include "text" and offset 1000`)
      const next = yield* kernel.invoke(artifactsGet, { id: log.id, include: 'text', offset: 1_000 })
      assert.deepInclude(next, { text: 'b'.repeat(1_000), truncated: true })
      const last = yield* kernel.invoke(artifactsGet, { id: log.id, include: 'text', offset: 2_000 })
      assert.deepInclude(last, { text: 'TAIL', truncated: false })
    }).pipe(withInvocation(alice), Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
