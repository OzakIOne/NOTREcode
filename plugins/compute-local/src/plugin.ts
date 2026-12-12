import { notConfigured, registerAdapter, type ComputeAdapter } from '@maocode/compute/adapter'
import { ComputeFailure, type ComputeSpec, type ProviderInfo } from '@maocode/compute/contracts'
import { Shell } from '@maocode/compute/shell'
import { runWorker } from '@maocode/fleet'
import { Host } from '@maocode/host'
import { definePlugin } from '@maocode/kernel'
import { Config, Effect, Exit, FileSystem, Path, Redacted, Scope, Stream } from 'effect'
import type { PlatformError } from 'effect/PlatformError'
import type { Digest } from 'effect/crypto'
import type { Socket } from 'effect/socket'
import { ChildProcess, type ChildProcessSpawner } from 'effect/process'

export interface LocalComputeOptions {
  /** Absolute Node executable that runs the worker. Default: the one running maocode. */
  readonly nodePath?: string | undefined
  /** The worker entry (`@maocode/fleet/worker-main`). Default: resolved from the installed fleet package. */
  readonly workerMain?: string | undefined
  /** Where each machine gets its directory (blob cache, snapshots, worker.log). Default `$TMPDIR/maocode-compute`. */
  readonly homeRoot?: string | undefined
  /** What a local machine is billed at, for budgets (micro-dollars per hour). Default 0. */
  readonly costMicrosPerHour?: number | undefined
  /** Tools the worker advertises. Default `node`. */
  readonly tools?: ReadonlyArray<string> | undefined
}

const describe = (error: unknown) => (error instanceof Error ? error.message : String(error))
const failed = (machineId: string, what: string) => (error: unknown) =>
  new ComputeFailure({
    message: `local machine ${machineId}: ${what}: ${describe(error)}`,
    hint: 'Check that the machine directory (homeRoot) is writable and nodePath/workerMain point at a Node and a fleet checkout, then provision again.',
  })

const info = (costMicrosPerHour: number): ProviderInfo => ({
  provider: 'local',
  description: 'A fleet worker process on this machine, one directory per machine. Free capacity for tests and for a single-machine setup.',
  configured: true,
  hint: null,
  costMicrosPerHour,
  supports: ['cpu', 'labels', 'idleTtlMs'],
})

type Services = FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner

/** Shared by both modes: a directory per machine under `homeRoot`, and a running worker per machine closed by its scope. */
const makeLocal = Effect.fn('compute-local setup')(function* (
  options: LocalComputeOptions,
  launch: (input: {
    readonly machineId: string
    readonly home: string
    readonly spec: ComputeSpec
    readonly url: string
    readonly token: Redacted.Redacted<string>
  }) => Effect.Effect<void, PlatformError, Scope.Scope>,
) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const temporary = yield* Config.String('TMPDIR').pipe(Config.withDefault('/tmp'))
  const homeRoot = options.homeRoot ?? path.join(temporary, 'maocode-compute')
  const pluginScope = yield* Effect.scope
  // One scope per running worker: closing it stops the worker (fiber interrupted, or process group killed).
  const running = new Map<string, Scope.Closeable>()
  const stop = (machineId: string) =>
    Effect.suspend(() => {
      const scope = running.get(machineId)
      running.delete(machineId)
      return scope === undefined ? Effect.void : Scope.close(scope, Exit.void)
    })
  yield* Effect.addFinalizer(() => Effect.forEach([...running.keys()], stop, { discard: true }))

  const adapter: ComputeAdapter = {
    info: info(options.costMicrosPerHour ?? 0),
    create: input =>
      Effect.gen(function* () {
        const home = path.join(homeRoot, input.machineId)
        yield* fs.makeDirectory(home, { recursive: true })
        return home
      }).pipe(Effect.mapError(failed(input.machineId, 'create its directory'))),
    start: input =>
      Effect.gen(function* () {
        yield* stop(input.machineId)
        const scope = yield* Scope.fork(pluginScope)
        running.set(input.machineId, scope)
        yield* launch({ machineId: input.machineId, home: input.handle, spec: input.spec, url: input.coordinatorUrl, token: input.token }).pipe(
          Scope.provide(scope),
        )
      }).pipe(Effect.mapError(failed(input.machineId, 'start the worker'))),
    destroy: input =>
      Effect.gen(function* () {
        yield* stop(input.machineId)
        if (input.handle !== null) yield* fs.remove(input.handle, { recursive: true, force: true })
      }).pipe(Effect.mapError(failed(input.machineId, 'remove its directory'))),
  }
  return adapter
})

/**
 * Provider `local`: each machine is a `worker-main.ts` process on this machine with its own directory, started with
 * the one-time enrollment token in its environment (`NOTRECODE_ENROLLMENT_TOKEN`), never on its command line. Its
 * stderr goes to `<machine>/worker.log`. Destroying the machine kills the process group and removes the directory.
 */
export const localComputePlugin = (options: LocalComputeOptions = {}) =>
  definePlugin({
    id: 'compute-local',
    version: '1.0.0',
    setup: Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const host = yield* Host
      const services = yield* Effect.context<Services>()
      const nodePath = options.nodePath ?? host.execPath
      const workerMain = options.workerMain ?? (yield* path.fromFileUrl(new URL(import.meta.resolve('@maocode/fleet/worker-main'))))
      if (!path.isAbsolute(nodePath))
        return registerAdapter(
          notConfigured({
            ...info(options.costMicrosPerHour ?? 0),
            configured: false,
            hint: `nodePath must be an absolute path, got ${nodePath}; set fleet.compute.local.nodePath (mao config edit).`,
          }),
        )
      const tools = options.tools ?? ['node']
      const adapter = yield* makeLocal(options, input =>
        Effect.gen(function* () {
          const handle = yield* ChildProcess.make(
            nodePath,
            [
              workerMain,
              '--url',
              input.url,
              ...Shell.workerFlags({ machineId: input.machineId, home: input.home, slots: input.spec.cpu ?? 1, tools, labels: input.spec.labels }),
            ],
            {
              env: { NOTRECODE_ENROLLMENT_TOKEN: input.token },
              extendEnv: true,
              detached: true,
              stdin: 'ignore',
              stdout: 'ignore',
              stderr: 'pipe',
            },
          )
          yield* Effect.forkScoped(Stream.run(handle.stderr, fs.sink(path.join(input.home, 'worker.log'))).pipe(Effect.ignore))
        }).pipe(Effect.provideContext(services)),
      )
      return registerAdapter(adapter)
    }),
  })

/**
 * The same provider, with the worker as a fiber in this process instead of a child process: no Node boot per machine,
 * so tests and a single-process setup provision in milliseconds. It needs the services `runWorker` does (Digest,
 * WebSocketConstructor); the token never leaves memory.
 */
export const inProcessComputePlugin = (options: Omit<LocalComputeOptions, 'nodePath' | 'workerMain'> = {}) =>
  definePlugin({
    id: 'compute-local',
    version: '1.0.0',
    setup: Effect.gen(function* () {
      const context = yield* Effect.context<Services | Digest.Digest | Socket.WebSocketConstructor>()
      const tools = options.tools ?? ['node']
      const adapter = yield* makeLocal(options, input =>
        Effect.asVoid(
          Effect.forkScoped(
            Effect.scoped(
              runWorker({
                url: input.url,
                token: Redacted.value(input.token),
                workerId: input.machineId,
                homeDirectory: input.home,
                slots: input.spec.cpu ?? 1,
                tools,
                labels: input.spec.labels,
              }),
            ).pipe(Effect.provideContext(context), Effect.ignore),
          ),
        ),
      )
      return registerAdapter(adapter)
    }),
  })
