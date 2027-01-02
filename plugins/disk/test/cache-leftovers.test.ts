import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, it } from '@effect/vitest'
import { Host } from '@notrecode/host'
import { ContentHash } from '@notrecode/kernel/hash'
import { makeKernel } from '@notrecode/kernel/kernel'
import { definePlugin } from '@notrecode/kernel/plugin'
import { leftoversPlugin } from '@notrecode/leftovers'
import { TestClock } from 'effect/testing'
import { leftoversList, leftoversLastCleanup, leftoversReap, leftoversScan } from '@notrecode/leftovers/contracts'
import { Effect, FileSystem, Layer, Logger, Queue, Path } from 'effect'
import { RuntimeLocations } from '@notrecode/runtime-contracts/profile'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { makeDiskPlugin } from '../src/plugin.ts'
import { cacheLeftovers } from '../src/cache-leftovers.ts'

it.live('revalidates vanished projects and idle versions under the writer lock', () =>
  Effect.gen(function* () {
    const home = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped()
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const host = yield* Host
    const cli = path.join(home, 'cache', 'cli-commands')
    const builds = path.join(home, 'cache', 'node-compile')
    yield* fs.makeDirectory(cli, { recursive: true })
    const kernel = yield* makeKernel([
      definePlugin({
        id: 'caches',
        version: '1.0.0',
        operations: [leftoversScan, leftoversReap],
        setup: Effect.succeed(cacheLeftovers(home, fs, path, { compileCacheBytes: 0, commandCacheBytes: 0, cacheDays: 100 })),
      }),
    ])
    const criteria = { project: null, olderThanDays: 0 }
    const scan = (kind: string) => Effect.map(kernel.invoke(leftoversScan, { ...criteria, kind }), result => result.items)
    const reap = (kind: string, ids: string[]) => kernel.invoke(leftoversReap, { ...criteria, kind, ids })
    const missing = path.join(home, 'gone')
    const write = (project: string) => fs.writeFileString(path.join(cli, ContentHash.short(project) + '.json'), JSON.stringify({ format: 12, project }))
    yield* write(missing)
    yield* write(home)
    yield* write(path.join(missing, 'unknown'))
    yield* fs.writeFileString(path.join(cli, 'aaaa0000.json'), '{}')
    const ids = (yield* scan('cli-commands')).map(item => item.id)
    assert.lengthOf(ids, 1)
    yield* fs.makeDirectory(missing)
    assert.isFalse((yield* reap('cli-commands', ids))[0]?.removed)
    const build = path.join(builds, 'abcd-12345678')
    const version = path.join(build, 'v24.0.0-arm64-aabbccdd')
    yield* fs.makeDirectory(version, { recursive: true })
    yield* fs.writeFileString(path.join(version, 'ab1c'), 'cached')
    assert.isEmpty(yield* scan('node-compile'))
    yield* fs.writeFileString(path.join(build, '.reader-2147483647'), '')
    const versions = (yield* scan('node-compile')).map(item => item.id)
    assert.lengthOf(versions, 1)
    yield* fs.makeDirectory(build + '.lock')
    assert.isFalse((yield* reap('node-compile', versions))[0]?.removed)
    yield* fs.remove(build + '.lock')
    yield* fs.writeFileString(path.join(build, '.reader-' + host.pid), '')
    assert.isEmpty(yield* scan('node-compile'))
    assert.isTrue(yield* fs.exists(build))
    yield* fs.remove(path.join(build, '.reader-' + host.pid))
    const idle = (yield* scan('node-compile')).map(item => item.id)
    assert.isTrue((yield* reap('node-compile', idle))[0]?.removed)
    assert.isFalse(yield* fs.exists(build))
    const vanished = (yield* scan('cli-commands')).map(item => item.id)
    assert.isTrue((yield* reap('cli-commands', vanished))[0]?.removed)
    assert.isEmpty(yield* scan('cli-commands'))
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
)

it.effect('automatic preview and saved receipt agree on a vanished project', () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const home = yield* fs.makeTempDirectoryScoped()
    const project = path.join(home, 'gone')
    const cli = path.join(home, 'cache', 'cli-commands')
    yield* fs.makeDirectory(cli, { recursive: true })
    const file = path.join(cli, ContentHash.short(project) + '.json')
    yield* fs.writeFileString(file, JSON.stringify({ format: 12, project }))
    yield* fs.utimes(file, 1000, 1000)
    yield* TestClock.setTime(20 * 86400000)
    const finished = yield* Queue.unbounded<void>()
    const logger = Logger.layer([
      Logger.make(entry => {
        if (Array.isArray(entry.message) && entry.message[0] === 'leftovers: auto-reap swept') Queue.offerUnsafe(finished, undefined)
      }),
    ])
    const kernel = yield* makeKernel([
      makeDiskPlugin({ watch: false, inlineScan: true }),
      leftoversPlugin({ home, kinds: ['cli-commands'], autoReap: true }),
    ]).pipe(
      Effect.provideService(RuntimeLocations, { home, dataDir: home, project: null }),
      Effect.provideContext(yield* Layer.build(SqlitePlatform.node({ filename: path.join(home, 'data.sqlite') }))),
      Effect.provide(logger),
    )
    const preview = yield* kernel.invoke(leftoversList, { automatic: true })
    assert.lengthOf(preview.items, 1)
    assert.isTrue(yield* fs.exists(file))
    yield* TestClock.adjust('5 minutes')
    yield* Queue.take(finished)
    assert.isFalse(yield* fs.exists(file))
    const receipt = yield* kernel.invoke(leftoversLastCleanup, {})
    assert.deepStrictEqual(
      receipt.last?.removed.map(item => item.id),
      preview.items.map(item => item.id),
    )
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
)
