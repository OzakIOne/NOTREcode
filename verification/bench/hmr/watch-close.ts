/**
 * node verification/bench/hmr/watch-close.ts
 *
 * Time interrupting a ready watchTree, including its scoped finalizers and
 * cancellation of pending settle scans. Excludes setup, scratch removal and
 * the rest of serve shutdown. Compare the same counts on the same host.
 */
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Console, Deferred, Duration, Effect, Fiber, FileSystem, Path, Stream } from 'effect'
import { watchTree } from '../../../packages/plugin-host/src/watch-tree.ts'

const sample = (directories: number) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* fs.makeTempDirectoryScoped()
      // The root itself takes one watch.
      for (let index = 1; index < directories; index++) yield* fs.makeDirectory(path.join(root, String(index)))

      const ready = yield* Deferred.make<void>()
      const active = new Set<string>()
      const counted: FileSystem.FileSystem = {
        ...fs,
        watch: (directory, options) =>
          fs
            .watch(directory, {
              ...options,
              onReady: () => {
                active.add(directory)
                options?.onReady?.()
              },
            })
            .pipe(
              Stream.ensuring(
                Effect.sync(() => {
                  active.delete(directory)
                }),
              ),
            ),
      }
      const tree = watchTree({ root, recursive: true, onReady: () => Deferred.doneUnsafe(ready, Effect.void) })
      const fiber = yield* tree.pipe(Stream.runDrain, Effect.provideService(FileSystem.FileSystem, counted), Effect.forkScoped)
      yield* Effect.raceFirst(Deferred.await(ready), Fiber.join(fiber))
      const armed = active.size
      if (armed !== directories) return yield* Effect.fail(new Error(`Only ${armed}/${directories} watches armed. Check the host watch limit.`))
      const [elapsed] = yield* Effect.timed(Fiber.interrupt(fiber))
      if (active.size !== 0) return yield* Effect.fail(new Error(`${active.size} watch streams still active. Inspect watchTree finalizers.`))
      yield* Console.log(JSON.stringify({ armed, closeMs: Duration.toMillis(elapsed) }))
    }),
  )

await Effect.runPromise(Effect.forEach([1, 100, 600], sample, { discard: true }).pipe(Effect.provide(NodeServices.layer)))
