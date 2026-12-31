import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { contribute, Verdict } from '@notrecode/kernel/contribution'
import { withInvocation } from '@notrecode/kernel/invocation'
import { makeKernel } from '@notrecode/kernel/kernel'
import { definePlugin } from '@notrecode/kernel/plugin'
import { leftoversPlugin } from '@notrecode/leftovers'
import { leftoversList, leftoversRemove } from '@notrecode/leftovers/contracts'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { messagesList, messagesSend, threadsCreate } from '@notrecode/threads/contracts'
import { Effect, FileSystem, Layer, Path } from 'effect'
import { TestClock } from 'effect/testing'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { artifactsGet, artifactsList, artifactsPut, artifactsRemove } from '../src/contracts.ts'
import { artifactsPlugin } from '../src/index.ts'
import { alice, artifactsKernel, pngBase64, scratch } from './harness.ts'

/** A scratch database, since the SQLite blob store keeps the bytes in it; the scope removes it. */
const database = Layer.unwrap(
  Effect.map(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path

      return path.join(yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-leftovers-artifacts-' }), 'artifacts.db')
    }).pipe(Effect.provide(NodeServices.layer)),
    filename => SqlitePlatform.node({ filename }),
  ),
)

describe('leftovers kind artifact', () => {
  it.effect('a holder acquired after the Leftovers preview still prevents removal', () =>
    Effect.gen(function* () {
      const text = 'taken by a run while the receipt is checked'
      const hold = definePlugin({
        id: 'hold-on-remove',
        version: '1',
        setup: Effect.succeed([
          contribute(artifactsRemove).admit({
            name: 'hold',
            guard: () =>
              Effect.gen(function* () {
                const kernel = yield* Kernel
                yield* kernel.invoke(artifactsPut, { text, holder: 'run:after-scan' }).pipe(Effect.orDie)

                return Verdict.allow
              }),
          }),
        ]),
      })
      const kernel = yield* makeKernel([artifactsPlugin({ expose: false }), leftoversPlugin({ kinds: ['artifact'] }), hold])
      const file = yield* kernel.invoke(artifactsPut, { text, ttlSeconds: 1 })
      yield* TestClock.adjust('2 seconds')
      const removed = yield* kernel.invoke(leftoversRemove, { ids: ['artifact:' + file.id], confirm: true })
      assert.isFalse(removed.outcomes[0]?.removed)
      assert.strictEqual((yield* kernel.invoke(artifactsGet, { id: file.id })).artifact.id, file.id)
    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, database))),
  )

  it.effect(
    'lists and deletes only unpinned artifacts past their expiry, and refuses an id that is not a current leftover',
    () =>
      Effect.gen(function* () {
        const kernel = yield* makeKernel([artifactsPlugin({ expose: false }), leftoversPlugin({ kinds: ['artifact'] })])
        const expiring = yield* kernel.invoke(artifactsPut, { text: 'expires in a second', ttlSeconds: 1 })
        const pinned = yield* kernel.invoke(artifactsPut, { text: 'kept forever', pinned: true })
        assert.isFalse(expiring.pinned)
        assert.isNull(pinned.expiresAt, 'a pinned artifact never expires')

        // Nothing expired yet: the artifact's own expiry is the grace period.
        assert.deepStrictEqual((yield* kernel.invoke(leftoversList, { kinds: ['artifact'] })).items, [])

        yield* TestClock.adjust('2 seconds')
        const listed = yield* kernel.invoke(leftoversList, { kinds: ['artifact'] })
        assert.deepStrictEqual(listed.kinds, [{ kind: 'artifact', state: 'ok', count: 1, message: null }])
        assert.deepStrictEqual(
          listed.items.map(entry => [entry.id, entry.removable, entry.blocker]),
          [[`artifact:${expiring.id}`, true, null]],
        )
        // An artifact knows its own bytes, so its row and the Remove receipt name a real size instead of `?`.
        assert.strictEqual(listed.items[0]?.sizeBytes, expiring.size)

        const removed = yield* kernel.invoke(leftoversRemove, {
          ids: [`artifact:${expiring.id}`, `artifact:${pinned.id}`],
          confirm: true,
        })
        assert.deepStrictEqual(removed.outcomes, [
          { id: `artifact:${expiring.id}`, removed: true, message: 'Deleted.' },
          { id: `artifact:${pinned.id}`, removed: false, message: 'Not a current leftover: run leftovers.list again.' },
        ])

        const left = yield* kernel.invoke(artifactsList, {})
        assert.deepStrictEqual(
          left.artifacts.map(artifact => artifact.id),
          [pinned.id],
          'the pinned artifact was not touched',
        )
        assert.strictEqual((yield* kernel.invoke(artifactsGet, { id: pinned.id })).artifact.id, pinned.id)
      }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, database))),
    // It boots a SQLite store and migrates two tables.
    15_000,
  )

  it.effect(
    'lists an expired picture as kept, and removing it as a leftover deletes nothing',
    () =>
      Effect.gen(function* () {
        const kernel = yield* makeKernel([artifactsPlugin({ expose: false }), leftoversPlugin({ kinds: ['artifact'] })])
        const picture = yield* kernel.invoke(artifactsPut, { base64: pngBase64, name: 'after.png', ttlSeconds: 1 })
        yield* TestClock.adjust('2 seconds')

        const [listed] = (yield* kernel.invoke(leftoversList, { kinds: ['artifact'] })).items
        assert.deepStrictEqual([listed?.id, listed?.removable, listed?.pictures, listed?.reasons], [`artifact:${picture.id}`, false, 1, ['pictures']])
        assert.include(listed?.blocker ?? '', `notre artifacts remove ${picture.id}`, 'it says how a person deletes it once they saw it')

        const removed = yield* kernel.invoke(leftoversRemove, { ids: [`artifact:${picture.id}`], confirm: true })
        assert.deepStrictEqual(removed.outcomes, [{ id: `artifact:${picture.id}`, removed: false, message: listed?.blocker ?? '' }])
        assert.strictEqual((yield* kernel.invoke(artifactsGet, { id: picture.id, include: 'base64' })).base64, pngBase64)
      }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, database))),
    // It boots a SQLite store and migrates two tables.
    15_000,
  )

  it.effect(
    'never lists an artifact a holder keeps, though it has no lifetime of its own',
    () =>
      Effect.gen(function* () {
        const kernel = yield* makeKernel([artifactsPlugin({ expose: false }), leftoversPlugin({ kinds: ['artifact'] })])
        const held = yield* kernel.invoke(artifactsPut, { text: "a run's recorded prompt", holder: 'run:r1' })
        const unheld = yield* kernel.invoke(artifactsPut, { text: 'expires in a second', ttlSeconds: 1 })
        yield* TestClock.adjust('2 seconds')

        const listed = yield* kernel.invoke(leftoversList, { kinds: ['artifact'] })
        assert.deepStrictEqual(
          listed.items.map(entry => entry.id),
          [`artifact:${unheld.id}`],
          'the held artifact is past its own expiry, yet its holder keeps it, as artifacts.prune does',
        )
        const removed = yield* kernel.invoke(leftoversRemove, { ids: [`artifact:${held.id}`], confirm: true })
        assert.deepStrictEqual(removed.outcomes, [{ id: `artifact:${held.id}`, removed: false, message: 'Not a current leftover: run leftovers.list again.' }])
        assert.strictEqual((yield* kernel.invoke(artifactsGet, { id: held.id })).artifact.id, held.id)
      }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, database))),
    // It boots a SQLite store and migrates two tables.
    15_000,
  )

  it.effect(
    "one thread's clean-up lists the files stored in it and reads none of its messages",
    () =>
      Effect.gen(function* () {
        const reads: Array<string> = []
        const counter = definePlugin({
          id: 'count-message-reads',
          version: '1',
          setup: Effect.succeed([
            contribute(messagesList).admit({
              name: 'count',
              guard: input => Effect.sync(() => (reads.push(input.thread), Verdict.allow)),
            }),
          ]),
        })
        const kernel = yield* artifactsKernel({ scratch: yield* scratch, providers: [counter, leftoversPlugin({ kinds: ['artifact'] })] })
        const thread = yield* kernel.invoke(threadsCreate, { title: 'Long' })
        const own = yield* kernel.invoke(artifactsPut, { text: 'stored here', ttlSeconds: 1, thread: thread.id })
        const elsewhere = yield* kernel.invoke(artifactsPut, { text: 'stored elsewhere', ttlSeconds: 1 })
        yield* kernel.invoke(messagesSend, {
          thread: thread.id,
          parts: [{ _tag: 'Text', text: `see ![shot](artifact:${elsewhere.id})` }],
        })
        yield* TestClock.adjust('2 seconds')
        reads.length = 0

        const listed = yield* kernel.invoke(leftoversList, { kinds: ['artifact'], thread: thread.id })
        assert.deepStrictEqual(
          listed.items.map(entry => entry.id),
          [`artifact:${own.id}`],
        )
        assert.deepStrictEqual(reads, [], 'opening a thread draws this list, so it must not walk the messages')
      }).pipe(withInvocation(alice), Effect.scoped, Effect.provide(NodeServices.layer)),
    // It boots a SQLite store and migrates its tables.
    15_000,
  )
})
