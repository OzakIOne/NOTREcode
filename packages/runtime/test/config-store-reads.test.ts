import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { FileStamp, FileStamps } from '@notrecode/host'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { ConfigStore } from '@notrecode/runtime-contracts/services'
import type { ConfigTarget } from '@notrecode/runtime-contracts/services'
import { Effect, FileSystem, Layer, Option, Path } from 'effect'
import { approvalsGetMode } from '@notrecode/tools-core/contracts'
import { ConfigStores, local } from '../src/index.ts'
import { environment, scratch } from './harness.ts'

const thread: ConfigTarget = { scope: 'thread', thread: 't1' }
const mode = (value: string) => ({ approvals: { mode: value } })

/** The real stamps, a minute older: a document is kept from its first read, as on a server that has been up for a while. */
const settledStamps = Layer.effect(
  FileStamp,
  Effect.map(FileStamp, real => ({
    ...real,
    stampNow: file => {
      const now = real.stampNow(file)
      if (now._tag !== 'Present') return now
      const minute = 60_000_000_000n
      return { _tag: 'Present', stamp: { ...now.stamp, mtimeNs: now.stamp.mtimeNs - minute, ctimeNs: now.stamp.ctimeNs - minute } }
    },
  })),
)

/** A file store whose waits on Node's file threads are counted. */
const counted = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const home = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-config-reads-' })
  const waits = { count: 0 }
  const waited = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.suspend(() => {
      waits.count += 1
      return effect
    })
  const store = yield* ConfigStores.file({ home }).pipe(
    Effect.provideService(FileSystem.FileSystem, {
      ...fs,
      exists: file => waited(fs.exists(file)),
      readFileString: (file, encoding) => waited(fs.readFileString(file, encoding)),
    }),
    Effect.provide(settledStamps),
  )
  const file = store.location(thread)
  yield* fs.makeDirectory(path.dirname(file), { recursive: true })
  waits.count = 0

  return { fs, store, file, waits }
})

const platform = NodeServices.layer

describe('reading a settings document', () => {
  // 2026-12-24: every tool call of an agent asked for its thread's approval mode, and each asked Node's four file threads
  // whether the thread's settings file exists: 131 ms at the median on a busy server, for a file that had not changed.
  it.live('a document that is not there, or did not change, waits on no file thread', () =>
    Effect.gen(function* () {
      const { store, waits } = yield* counted
      assert.isTrue(Option.isNone(yield* store.read(thread)))
      assert.strictEqual(waits.count, 0, 'a missing document is known at once')

      yield* store.write(thread, mode('ask'))
      assert.deepStrictEqual(Option.getOrNull(yield* store.read(thread)), mode('ask'))
      waits.count = 0
      assert.deepStrictEqual(Option.getOrNull(yield* store.read(thread)), mode('ask'))
      assert.strictEqual(waits.count, 0, 'an unchanged document is not read again')
    }).pipe(Effect.scoped, Effect.provide(platform)),
  )

  it.live('the very next read sees a change, whoever made it: this store, an editor, another process, a removal', () =>
    Effect.gen(function* () {
      const { fs, store, file } = yield* counted
      const read = Effect.map(store.read(thread), Option.getOrNull)
      yield* store.write(thread, mode('full-access'))
      assert.deepStrictEqual(yield* read, mode('full-access'))
      yield* store.write(thread, mode('ask'))
      assert.deepStrictEqual(yield* read, mode('ask'), 'a write through the store')
      yield* fs.writeFileString(file, JSON.stringify(mode('auto-edit')))
      assert.deepStrictEqual(yield* read, mode('auto-edit'), 'an edit in place')
      yield* fs.writeFileString(`${file}.new`, JSON.stringify(mode('auto-less')))
      yield* fs.rename(`${file}.new`, file)
      assert.deepStrictEqual(yield* read, mode('auto-less'), 'a file of the same size put in its place')
      yield* fs.remove(file)
      assert.isNull(yield* read, 'a removal')
      yield* store.write(thread, mode('ask'))
      assert.deepStrictEqual(yield* read, mode('ask'), 'a document that comes back')
    }).pipe(Effect.scoped, Effect.provide(platform)),
  )

  it.live('a second write in the same clock tick is seen, although the stamp is the same', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const real = yield* FileStamp
      const home = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-config-reads-' })
      const installation: ConfigTarget = { scope: 'installation' }
      yield* fs.writeFileString(`${home}/config.json`, '{"a":1}')
      const first = real.stampNow(`${home}/config.json`)
      const store = yield* ConfigStores.file({ home }).pipe(Effect.provideService(FileStamp, { ...real, stampNow: () => first }))
      const read = Effect.map(store.read(installation), Option.getOrNull)
      assert.deepStrictEqual(yield* read, { a: 1 })
      yield* fs.writeFileString(`${home}/config.json`, '{"a":2}')
      assert.deepStrictEqual(yield* read, { a: 2 })
    }).pipe(Effect.scoped, Effect.provide(platform)),
  )

  it.live('a linked document and a host without stamps are read every time', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const home = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-config-reads-' })
      const installation: ConfigTarget = { scope: 'installation' }
      const elsewhere = `${home}/dotfiles.json`
      yield* fs.writeFileString(elsewhere, '{"a":1}')
      yield* fs.symlink(elsewhere, `${home}/config.json`)
      const checked = (layer: Layer.Layer<never>) =>
        Effect.gen(function* () {
          const store = yield* ConfigStores.file({ home })
          const read = Effect.map(store.read(installation), Option.getOrNull)
          yield* fs.writeFileString(elsewhere, '{"a":1}')
          assert.deepStrictEqual(yield* read, { a: 1 })
          yield* fs.writeFileString(elsewhere, '{"a":2}')
          assert.deepStrictEqual(yield* read, { a: 2 }, 'the file behind the link changed, the link did not')
        }).pipe(Effect.provide(layer))
      yield* checked(Layer.empty)
      yield* checked(FileStamps.layerNone)
    }).pipe(Effect.scoped, Effect.provide(platform)),
  )

  it.live('a tightened approval mode counts at the very next question, whoever wrote it', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const dirs = yield* scratch
      yield* Effect.gen(function* () {
        const store = yield* ConfigStore
        const kernel = yield* Kernel
        const answered = Effect.map(kernel.invoke(approvalsGetMode, { thread: 't1' }), answer => answer.mode)
        assert.strictEqual(yield* answered, 'ask', 'no settings of its own')
        yield* store.write(thread, mode('full-access'))
        assert.deepStrictEqual([yield* answered, yield* answered], ['full-access', 'full-access'])
        yield* store.write(thread, mode('auto-edit'))
        assert.strictEqual(yield* answered, 'auto-edit', 'written by this server')
        yield* store.write(thread, mode('full-access'))
        assert.strictEqual(yield* answered, 'full-access')
        yield* fs.writeFileString(store.location(thread), JSON.stringify(mode('ask')))
        assert.strictEqual(yield* answered, 'ask', 'written by another process')
        yield* store.write(thread, mode('full-access'))
        assert.strictEqual(yield* answered, 'full-access')
        yield* store.remove(thread)
        assert.strictEqual(yield* answered, 'ask', 'removed')
      }).pipe(
        Effect.provide(
          local({ project: dirs.project, pluginLoad: 'off' }).pipe(Layer.provide(Layer.mergeAll(environment({ NOTRECODE_HOME: dirs.home }), settledStamps))),
        ),
      )
    }).pipe(Effect.scoped, Effect.provide(platform)),
  )
})
