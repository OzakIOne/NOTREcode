import { ComputeFailure } from '@notrecode/compute/contracts'
import { type ComputeAdapter, registerAdapter } from '@notrecode/compute/adapter'
import { runWorker } from '@notrecode/fleet'
import { definePlugin } from '@notrecode/kernel/plugin'
import { Effect, FiberMap, FileSystem, Path, Redacted } from 'effect'
import type { Digest } from 'effect/crypto'
import type { Socket } from 'effect/socket'
import type { ChildProcessSpawner } from 'effect/process'

type Services = FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner | Digest.Digest | Socket.WebSocketConstructor

const failed = (error: unknown) =>
  new ComputeFailure({ message: `in-process machine: ${String(error)}`, hint: 'Read the failing test: this provider exists in tests only.' })

/**
 * Provider `local` for tests: each machine is a directory under `homeRoot` and a real fleet worker on a fiber of this
 * process, so a machine provisions in milliseconds. Destroying it stops the fiber and removes the directory.
 */
export const inProcessComputePlugin = (options: { readonly homeRoot: string; readonly costMicrosPerHour: number }) =>
  definePlugin({
    id: 'compute-in-process',
    version: '1.0.0',
    setup: Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const services = yield* Effect.context<Services>()
      const workers = yield* FiberMap.make<string>()

      const adapter: ComputeAdapter = {
        info: {
          provider: 'local',
          description: 'A fleet worker on a fiber of the test.',
          configured: true,
          hint: null,
          costMicrosPerHour: options.costMicrosPerHour,
          supports: ['cpu', 'labels', 'idleTtlMs'],
        },
        create: ({ machineId }) => {
          const home = path.join(options.homeRoot, machineId)
          return fs.makeDirectory(home, { recursive: true }).pipe(Effect.as(home), Effect.mapError(failed))
        },
        start: input =>
          Effect.gen(function* () {
            // The last worker of this machine has stopped before the next one takes its directory.
            yield* FiberMap.remove(workers, input.machineId)
            yield* FiberMap.run(
              workers,
              input.machineId,
              Effect.scoped(
                runWorker({
                  url: input.coordinatorUrl,
                  token: Redacted.value(input.token),
                  workerId: input.machineId,
                  homeDirectory: input.handle,
                  slots: input.spec.cpu ?? 1,
                  tools: ['node'],
                  labels: input.spec.labels,
                }),
              ).pipe(Effect.provideContext(services), Effect.ignore),
            )
          }),
        destroy: input =>
          Effect.gen(function* () {
            yield* FiberMap.remove(workers, input.machineId)
            if (input.handle !== null) yield* fs.remove(input.handle, { recursive: true, force: true })
          }).pipe(Effect.mapError(failed)),
      }

      return registerAdapter(adapter)
    }),
  })
