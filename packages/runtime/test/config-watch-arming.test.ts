import type { ConfigTarget } from '@notrecode/runtime-contracts/services'
import { assert, describe, it } from '@effect/vitest'
import { FileStamp } from '@notrecode/host'
import { Deferred, Effect, FileSystem, Layer, Option, Path, Queue, Stream } from 'effect'
import { systemError } from 'effect/PlatformError'
import { TestClock } from 'effect/testing'
import { ConfigStores } from '../src/config-store.ts'
import { platform, scratch } from './harness.ts'

/**
 * The real `FileSystem` whose watchers arm at once and then emit only what the test offers: the operating system's
 * events come seconds late or never (macOS 26.5.1, load 11 to 18 on 10 cores, 2026-12-27: 0.6 s to 40 s late).
 */
const watchByHand = (listening: ReadonlyMap<string, Queue.Queue<FileSystem.WatchEvent>>, onWatch?: () => void) =>
  Layer.effect(
    FileSystem.FileSystem,
    Effect.map(FileSystem.FileSystem, real => ({
      ...real,
      watch: (path: string, options?: { readonly onReady?: (() => void) | undefined }) =>
        Stream.unwrap(
          Effect.gen(function* () {
            yield* Effect.sync(() => {
              options?.onReady?.()
              onWatch?.()
            })
            const queue = listening.get(path)

            return queue === undefined ? Stream.never : Stream.fromQueue(queue)
          }),
        ),
    })),
  )

/**
 * The real `FileSystem`, except that installing a watcher fails the way a full descriptor table or a refused directory
 * does. A fault injected on purpose: the platform offers no deterministic way to make `fs.watch` fail, and the store's
 * contract (a failed watcher is named, never swallowed) is what is under test, not the operating system.
 */
const unwatchable = Layer.effect(
  FileSystem.FileSystem,
  Effect.map(FileSystem.FileSystem, real => ({
    ...real,
    watch: (path: string) =>
      Stream.fail(
        systemError({
          _tag: 'PermissionDenied',
          module: 'FileSystem',
          method: 'watch',
          pathOrDescriptor: path,
          description: 'the test refuses this watcher',
        }),
      ),
  })),
)

/**
 * Two things a config watcher owes the runtime, both learned from the `live-config.test.ts` run that failed on m1 for
 * two days (2026-12-14, instrumented: the edit was written 1 ms after `armed` and no watcher saw it):
 *
 * 1. a directory that exists is read once when its watcher arms, because a save that lands in the arm window fires no
 *    event (`alreadyThere` closed that window for a directory that did not exist yet, and only there);
 * 2. a watcher that could not install says so. `armed` still completes — boot must not hang — but silence is wrong: the
 *    runtime reports it as a health problem, which it can only do when the store remembers the reason.
 */

/** The next target the store publishes, or a failure naming what should have arrived: a bounded watchdog, not a sleep. */
const nextTarget = (events: Queue.Queue<ConfigTarget>) =>
  Queue.take(events).pipe(
    Effect.timeoutOption('5 seconds'),
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.die(new Error('the store published no target within 5 s')),
        onSome: target => Effect.succeed(target),
      }),
    ),
  )

describe('a config store arming on a directory that exists', () => {
  it.live(
    'publishes a document that was already on disk when its watcher armed, so a save in the arm window is not lost',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        // Written before the store exists: no watcher can ever fire for it, so only the arm-time read can see it.
        yield* dirs.writeJson(dirs.installationFile, { approvals: { mode: 'auto-edit' } })
        const store = yield* ConfigStores.file({ home: dirs.home })
        const events = yield* Queue.unbounded<ConfigTarget>()
        yield* Effect.forkScoped(store.changes.pipe(Stream.runForEach(target => Queue.offer(events, target))))
        yield* store.armed

        assert.deepStrictEqual(yield* nextTarget(events), { scope: 'installation' })
        assert.deepStrictEqual(yield* store.unwatched, [], 'a watcher that installed reports nothing')
        assert.isTrue(yield* fs.exists(path.join(dirs.home, 'config.json')))
      }).pipe(Effect.provide(platform)),
    10_000,
  )
})

describe('a config store whose directory cannot be watched', () => {
  it.live(
    'arms anyway but names the directory and the reason, so the runtime can report a store nobody watches',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const fs = yield* FileSystem.FileSystem
        yield* fs.makeDirectory(dirs.home, { recursive: true })
        const store = yield* ConfigStores.file({ home: dirs.home })
        const events = yield* Queue.unbounded<ConfigTarget>()
        yield* Effect.forkScoped(store.changes.pipe(Stream.runForEach(target => Queue.offer(events, target))))
        yield* store.armed

        const unwatched = yield* store.unwatched
        assert.isAbove(unwatched.length, 0, 'a watcher that failed is named, never swallowed by `armed`')
        assert.strictEqual(unwatched[0]?.directory, dirs.home)
        assert.include(unwatched[0]?.reason ?? '', 'PermissionDenied')
        assert.include(unwatched[0]?.recovery ?? '', 'config set')
      }).pipe(Effect.provide(Layer.merge(platform, unwatchable.pipe(Layer.provide(platform))))),
    10_000,
  )
})

describe('a config store whose watcher reports late', () => {
  /** A store on the test's own watchers, its published targets queued, armed on the first read of `changes`. */
  const lateStore = (home: string, listening: ReadonlyMap<string, Queue.Queue<FileSystem.WatchEvent>> = new Map()) =>
    Effect.gen(function* () {
      const store = yield* ConfigStores.file({ home, lookEvery: '1 second' }).pipe(
        Effect.provide(Layer.merge(platform, watchByHand(listening).pipe(Layer.provide(platform)))),
      )
      const targets = yield* Queue.unbounded<ConfigTarget>()
      yield* Effect.forkScoped(store.changes.pipe(Stream.runForEach(target => Queue.offer(targets, target))))
      yield* store.armed

      return { store, targets }
    })

  it.effect(
    'publishes a replaced config.json after one step, with no event from the watcher',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const { targets } = yield* lateStore(dirs.home)
        yield* dirs.writeJson(dirs.installationFile, { approvals: { mode: 'edit' } })
        yield* TestClock.adjust('1 second')
        assert.deepStrictEqual(yield* Queue.take(targets), { scope: 'installation' })
        const temporary = path.join(dirs.home, 'config.json.tmp')
        yield* fs.writeFileString(temporary, JSON.stringify({ approvals: { mode: 'auto-edit' } }))
        yield* fs.rename(temporary, dirs.installationFile)
        yield* TestClock.adjust('1 second')
        assert.deepStrictEqual(yield* Queue.take(targets), { scope: 'installation' })
      }).pipe(Effect.provide(platform)),
    10_000,
  )

  it.effect(
    'publishes a config.json of the same size whose mtime was set back and replaced by rename',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        yield* dirs.writeText(dirs.installationFile, '{"a":1}')
        const { targets } = yield* lateStore(dirs.home)
        yield* TestClock.adjust('1 second')
        assert.deepStrictEqual(yield* Queue.take(targets), { scope: 'installation' })
        const whole = new Date(1_700_000_000_000)
        const temporary = path.join(dirs.home, 'config.json.tmp')
        yield* fs.writeFileString(temporary, '{"a":2}')
        yield* fs.utimes(dirs.installationFile, whole, whole)
        yield* fs.utimes(temporary, whole, whole)
        yield* fs.rename(temporary, dirs.installationFile)
        yield* TestClock.adjust('1 second')
        assert.deepStrictEqual(yield* Queue.take(targets), { scope: 'installation' })
      }).pipe(Effect.provide(platform)),
    10_000,
  )

  it.effect(
    'publishes a profile that is created, edited in place and removed, with no event from the watcher',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        yield* fs.makeDirectory(path.join(dirs.home, 'profiles'), { recursive: true })
        const { targets } = yield* lateStore(dirs.home)
        const profileFile = path.join(dirs.home, 'profiles', 'mine.json')
        const profile: ConfigTarget = { scope: 'profile', name: 'mine', project: null }
        yield* fs.writeFileString(profileFile, JSON.stringify({ format: 'notrecode.profile', version: 1, name: 'mine', config: {} }))
        yield* TestClock.adjust('1 second')
        assert.deepStrictEqual(yield* Queue.take(targets), profile)
        yield* fs.writeFileString(
          profileFile,
          JSON.stringify({ format: 'notrecode.profile', version: 1, name: 'mine', config: { plugins: { builtin: { backlog: { enabled: true } } } } }),
        )
        yield* TestClock.adjust('1 second')
        assert.deepStrictEqual(yield* Queue.take(targets), profile)
        yield* fs.remove(profileFile)
        yield* TestClock.adjust('1 second')
        assert.deepStrictEqual(yield* Queue.take(targets), profile)
      }).pipe(Effect.provide(platform)),
    10_000,
  )

  it.effect(
    'publishes once when the look comes first and the event late, then the next change',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        yield* fs.makeDirectory(path.join(dirs.home, 'profiles'), { recursive: true })
        const homeEvents = yield* Queue.unbounded<FileSystem.WatchEvent>()
        const { targets } = yield* lateStore(dirs.home, new Map([[dirs.home, homeEvents]]))
        yield* dirs.writeText(dirs.installationFile, '{"a":1}')
        yield* TestClock.adjust('1 second')
        assert.deepStrictEqual(yield* Queue.take(targets), { scope: 'installation' })
        yield* dirs.writeText(dirs.installationFile, '{"a":2}')
        yield* TestClock.adjust('1 second')
        assert.deepStrictEqual(yield* Queue.take(targets), { scope: 'installation' })
        yield* Queue.offer(homeEvents, { _tag: 'Update', path: dirs.installationFile })
        yield* TestClock.adjust('1 second')
        yield* fs.writeFileString(
          path.join(dirs.home, 'profiles', 'mine.json'),
          JSON.stringify({ format: 'notrecode.profile', version: 1, name: 'mine', config: {} }),
        )
        yield* TestClock.adjust('1 second')
        assert.deepStrictEqual(yield* Queue.take(targets), { scope: 'profile', name: 'mine', project: null })
      }).pipe(Effect.provide(platform)),
    10_000,
  )

  it.effect(
    'publishes once when the event comes first and the look second, then the next change',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        yield* fs.makeDirectory(path.join(dirs.home, 'profiles'), { recursive: true })
        const homeEvents = yield* Queue.unbounded<FileSystem.WatchEvent>()
        const { targets } = yield* lateStore(dirs.home, new Map([[dirs.home, homeEvents]]))
        yield* dirs.writeText(dirs.installationFile, '{"a":1}')
        yield* TestClock.adjust('1 second')
        assert.deepStrictEqual(yield* Queue.take(targets), { scope: 'installation' })
        yield* dirs.writeText(dirs.installationFile, '{"a":2}')
        yield* Queue.offer(homeEvents, { _tag: 'Update', path: dirs.installationFile })
        assert.deepStrictEqual(yield* Queue.take(targets), { scope: 'installation' })
        yield* TestClock.adjust('1 second')
        yield* fs.writeFileString(
          path.join(dirs.home, 'profiles', 'mine.json'),
          JSON.stringify({ format: 'notrecode.profile', version: 1, name: 'mine', config: {} }),
        )
        yield* TestClock.adjust('1 second')
        assert.deepStrictEqual(yield* Queue.take(targets), { scope: 'profile', name: 'mine', project: null })
      }).pipe(Effect.provide(platform)),
    10_000,
  )

  it.effect(
    'publishes an invalid config.json once, never every second',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        yield* fs.makeDirectory(path.join(dirs.home, 'profiles'), { recursive: true })
        yield* dirs.writeText(dirs.installationFile, '{')
        const { targets } = yield* lateStore(dirs.home)
        yield* TestClock.adjust('1 second')
        assert.deepStrictEqual(yield* Queue.take(targets), { scope: 'installation' })
        yield* TestClock.adjust('1 second')
        yield* TestClock.adjust('1 second')
        yield* TestClock.adjust('1 second')
        yield* fs.writeFileString(
          path.join(dirs.home, 'profiles', 'mine.json'),
          JSON.stringify({ format: 'notrecode.profile', version: 1, name: 'mine', config: {} }),
        )
        yield* TestClock.adjust('1 second')
        assert.deepStrictEqual(yield* Queue.take(targets), { scope: 'profile', name: 'mine', project: null })
      }).pipe(Effect.provide(platform)),
    10_000,
  )

  it.effect(
    'two readers each get every change',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        yield* fs.makeDirectory(path.join(dirs.home, 'profiles'), { recursive: true })
        const armed = yield* Deferred.make<void>()
        let watching = 0
        const onWatch = () => {
          watching += 1
          if (watching === 4) Deferred.doneUnsafe(armed, Effect.void)
        }
        const store = yield* ConfigStores.file({ home: dirs.home, lookEvery: '1 second' }).pipe(
          Effect.provide(Layer.merge(platform, watchByHand(new Map(), onWatch).pipe(Layer.provide(platform)))),
        )
        const first = yield* Queue.unbounded<ConfigTarget>()
        const second = yield* Queue.unbounded<ConfigTarget>()
        yield* Effect.forkScoped(store.changes.pipe(Stream.runForEach(target => Queue.offer(first, target))))
        yield* Effect.forkScoped(store.changes.pipe(Stream.runForEach(target => Queue.offer(second, target))))
        yield* store.armed
        yield* Deferred.await(armed)
        yield* dirs.writeJson(dirs.installationFile, { approvals: { mode: 'edit' } })
        yield* TestClock.adjust('1 second')
        assert.deepStrictEqual(yield* Queue.take(first), { scope: 'installation' })
        assert.deepStrictEqual(yield* Queue.take(second), { scope: 'installation' })
      }).pipe(Effect.provide(platform)),
    10_000,
  )

  it.effect(
    'the look ends with the scope of its reader',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* dirs.writeJson(dirs.installationFile, { approvals: { mode: 'edit' } })
        const real = yield* FileStamp
        let taken = 0
        const counted = {
          ...real,
          stampNow: (file: string) => {
            taken += 1
            return real.stampNow(file)
          },
        }
        const store = yield* ConfigStores.file({ home: dirs.home, lookEvery: '1 second' }).pipe(
          Effect.provideService(FileStamp, counted),
          Effect.provide(Layer.merge(platform, watchByHand(new Map()).pipe(Layer.provide(platform)))),
        )
        yield* Effect.scoped(
          Effect.gen(function* () {
            yield* Effect.forkScoped(store.changes.pipe(Stream.runDrain))
            yield* store.armed
            yield* TestClock.adjust('1 second')
          }),
        )
        // oxlint-disable-next-line antislop/no-passthrough-variable -- a snapshot: `taken` counts on while the clock steps
        const afterClose = taken
        assert.isAbove(afterClose, 0, 'the reader took stamps while it read')
        yield* TestClock.adjust('5 seconds')
        assert.strictEqual(taken, afterClose, 'no stamp is taken once the reader scope closed')
      }).pipe(Effect.provide(platform)),
    10_000,
  )

  it.effect(
    'a store whose changes nobody reads takes no stamp',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const fs = yield* FileSystem.FileSystem
        yield* fs.makeDirectory(dirs.home, { recursive: true })
        const real = yield* FileStamp
        let taken = 0
        const counted = {
          ...real,
          stampNow: (file: string) => {
            taken += 1
            return real.stampNow(file)
          },
        }
        yield* ConfigStores.file({ home: dirs.home, lookEvery: '1 second' }).pipe(Effect.provideService(FileStamp, counted))
        yield* TestClock.adjust('5 seconds')
        assert.strictEqual(taken, 0, 'nothing reads changes, so no look ever starts')
      }).pipe(Effect.provide(platform)),
    10_000,
  )
})
