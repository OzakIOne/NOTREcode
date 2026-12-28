import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import { assert, describe, it } from '@effect/vitest'
import { artifactsGet, artifactsList, artifactsRemove } from '@notrecode/artifacts/contracts'

import { Effect, Exit } from 'effect'
import { createPage, createSpace, database, putMedia, readPage, removePage, removeSpace, plugins } from './harness.ts'

/** A 1×1 transparent PNG: bytes a real image signature covers, so the artifact store sniffs `image/png`. */
const pngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='

/** A small text: `notes`. Stored under a report's name it is kept; without one it is a tool's plain output. */
const notesBase64 = 'bm90ZXMK'

describe('spaces: media', () => {
  it.effect('stores an image as an artifact the page holds and appends the Markdown that points at it', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus(plugins())
      yield* createSpace(kernel, { title: 'Launch', scope: { kind: 'thread', ref: 'thread-1' } })
      yield* createPage(kernel, { space: 'launch', title: 'Plan', text: 'Ship the launch.\n' })

      const stored = yield* putMedia(kernel, { page: 'launch/plan', base64: pngBase64, name: 'shot.png' })
      assert.match(stored.media.id, /^sha256:[0-9a-f]{64}$/)
      assert.strictEqual(stored.media.mediaType, 'image/png')
      assert.strictEqual(stored.media.markdown, `![shot.png](${stored.media.uri})`)
      assert.strictEqual(stored.page.text, `Ship the launch.\n\n![shot.png](${stored.media.uri})\n`, 'the line lands at the end of the body')

      const kept = yield* kernel.invoke(artifactsGet, { id: stored.media.id, include: 'base64' })
      assert.strictEqual(kept.base64, pngBase64, 'the bytes are the ones stored')
      assert.strictEqual(kept.artifact.thread, 'thread-1', 'the media carries the thread of its page')
      assert.isTrue(Exit.isSuccess(yield* Effect.exit(kernel.invoke(artifactsGet, { id: stored.media.id }))), 'the page keeps it alive')
    }).pipe(Effect.provide(database)),
  )

  it.effect('insert: none stores the bytes and leaves the body alone', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus(plugins())
      yield* createSpace(kernel, { title: 'Launch', scope: { kind: 'thread', ref: 'thread-1' } })
      yield* createPage(kernel, { space: 'launch', title: 'Plan', text: 'Ship.\n' })

      const stored = yield* putMedia(kernel, { page: 'launch/plan', base64: pngBase64, name: 'shot.png', insert: 'none' })
      assert.strictEqual(stored.page.text, 'Ship.\n')
      assert.strictEqual((yield* readPage(kernel, { page: 'launch/plan' })).text, 'Ship.\n')
      assert.lengthOf((yield* kernel.invoke(artifactsList, {})).artifacts, 1, 'the bytes are still there for the caller to place')
    }).pipe(Effect.provide(database)),
  )

  it.effect('removing a page deletes its files and keeps its pictures, and without the artifacts plugin it deletes nothing', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus(plugins())
      yield* createSpace(kernel, { title: 'Launch', scope: { kind: 'thread', ref: 'thread-1' } })
      yield* createPage(kernel, { space: 'launch', title: 'Plan', text: 'Ship.\n' })
      const picture = yield* putMedia(kernel, { page: 'launch/plan', base64: pngBase64, name: 'shot.png' })
      const output = yield* putMedia(kernel, { page: 'launch/plan', base64: notesBase64, name: 'output' })
      const notes = yield* putMedia(kernel, { page: 'launch/plan', base64: 'cmVhZCBtZQo=', name: 'notes.txt' })
      assert.lengthOf([...new Set([picture.media.id, output.media.id, notes.media.id])], 3)

      yield* removePage(kernel, 'launch/plan')
      assert.isTrue(Exit.isFailure(yield* Effect.exit(readPage(kernel, { page: 'launch/plan' }))), 'the page is gone')
      assert.isTrue(Exit.isFailure(yield* Effect.exit(kernel.invoke(artifactsGet, { id: output.media.id }))), 'the page took its plain output with it')
      const kept = yield* kernel.invoke(artifactsGet, { id: picture.media.id, include: 'base64' })
      assert.strictEqual(kept.base64, pngBase64, 'a picture outlives its page until a person deletes it')
      assert.isTrue(Exit.isSuccess(yield* Effect.exit(kernel.invoke(artifactsGet, { id: notes.media.id }))), 'so does a file somebody named to be read')

      yield* kernel.invoke(artifactsRemove, { id: picture.media.id, confirm: true })
      yield* kernel.invoke(artifactsRemove, { id: notes.media.id, confirm: true })
      assert.lengthOf((yield* kernel.invoke(artifactsList, {})).artifacts, 0, 'each is deleted by its id')

      // Fail closed: without artifacts, a removal cannot release the media, so it removes nothing at all.
      const closed = yield* makeKernelWithBus(plugins({}, false))
      yield* createSpace(closed, { title: 'Launch', scope: { kind: 'thread', ref: 'thread-1' } })
      yield* createPage(closed, { space: 'launch', title: 'Plan', text: 'Ship.\n' })
      const pageRemoval = yield* Effect.exit(removePage(closed, 'launch/plan'))
      assert.isTrue(Exit.isFailure(pageRemoval))
      assert.include(JSON.stringify(pageRemoval), 'SpacesDependencyMissing')
      const refused = yield* Effect.exit(removeSpace(closed, 'launch'))
      assert.isTrue(Exit.isFailure(refused))
      assert.include(JSON.stringify(refused), 'SpacesDependencyMissing')
      assert.strictEqual((yield* readPage(closed, { page: 'launch/plan' })).text, 'Ship.\n', 'the page and its body are untouched')
    }).pipe(Effect.provide(database)),
  )
})
