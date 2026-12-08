import { Host, makeProcessTable } from '@maocode/host'
import { contribute, definePlugin, Kernel } from '@maocode/kernel'
import { ChildProcessSpawner } from 'effect/process'
import { Clock, Effect, FileSystem, Option, Path, Schema } from 'effect'
import {
  type RegistryEntry,
  RegistryFailure,
  type RegistryOwner,
  processRegistryList,
  processRegistryReap,
  processRegistryStop,
  type StopItem,
  type StopResult,
} from './contracts.ts'
import { defaultThresholds, type Thresholds } from './classify.ts'
import { makeStore, registryDirectory, type RegistryStore } from './registry.ts'

export interface ProcessRegistryOptions {
  /** The registry directory. Default `MAOCODE_REGISTRY_DIR`, else `<per-user state directory>/maocode/registry`. */
  readonly directory?: string
  /** A live process silent this long is a leftover. Default 10. */
  readonly staleAfterMinutes?: number
  /** A keeper or daemon idle this long is a leftover. Default 30. */
  readonly idleAfterMinutes?: number
  /** Days an ended process stays listed. Default 7. */
  readonly goneRetentionDays?: number
}

const defaultGraceMs = 5000

/** What `leftovers.ownerGone` answers, read back from the wire: only `gone` counts. */
const OwnerState = Schema.Struct({ state: Schema.String })
const decodeOwnerState = Schema.decodeUnknownEffect(OwnerState)

/**
 * `processRegistry.list`, `processRegistry.stop` and `processRegistry.reap` over the host process registry. Thread and run owners are judged by
 * whoever answers `leftovers.ownerGone` (the threads plugin); with nobody answering, an owner is never called gone.
 */
export const processRegistryPlugin = (options: ProcessRegistryOptions = {}) =>
  definePlugin({
    id: 'process-registry',
    version: '0.1.0',
    operations: [processRegistryList, processRegistryStop, processRegistryReap],
    setup: Effect.gen(function* () {
      const thresholds: Thresholds = {
        staleAfterMs: (options.staleAfterMinutes ?? defaultThresholds.staleAfterMs / 60_000) * 60_000,
        idleAfterMs: (options.idleAfterMinutes ?? defaultThresholds.idleAfterMs / 60_000) * 60_000,
        goneRetentionMs: (options.goneRetentionDays ?? defaultThresholds.goneRetentionMs / 86_400_000) * 86_400_000,
      }
      const fs = yield* Effect.serviceOption(FileSystem.FileSystem)
      const path = yield* Effect.serviceOption(Path.Path)
      const spawner = yield* Effect.serviceOption(ChildProcessSpawner.ChildProcessSpawner)
      const host = yield* Host
      const directory =
        options.directory === undefined
          ? Option.isSome(path)
            ? yield* Effect.option(Effect.provideService(registryDirectory, Path.Path, path.value))
            : Option.none<string>()
          : Option.some(options.directory)

      const store: Effect.Effect<RegistryStore, RegistryFailure> =
        Option.isNone(fs) || Option.isNone(path) || Option.isNone(spawner)
          ? Effect.fail(
              new RegistryFailure({
                message: 'the process registry needs a filesystem and a process spawner',
                hint: 'Provide NodeServices.layer to the kernel, then reload the process-registry plugin.',
              }),
            )
          : Option.isNone(directory)
            ? Effect.fail(
                new RegistryFailure({
                  message: 'no registry directory could be named',
                  hint: 'Set MAOCODE_REGISTRY_DIR, or HOME so the per-user state directory can be named.',
                }),
              )
            : Effect.succeed(
                makeStore({
                  fs: fs.value,
                  path: path.value,
                  directory: directory.value,
                  table: makeProcessTable({ fs: fs.value, spawner: spawner.value, platform: host.platform }),
                  self: host.pid,
                }),
              )

      const judgeOwners = (owners: ReadonlyArray<RegistryOwner>) =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const unique = [...new Map(owners.map(owner => [`${owner.kind}:${owner.id}`, owner])).values()]
          const gone = yield* Effect.forEach(
            unique,
            owner =>
              kernel
                .invokeEncoded('leftovers.ownerGone', {
                  thread: owner.kind === 'thread' ? owner.id : null,
                  by: null,
                  test: false,
                  pid: null,
                  since: 0,
                })
                .pipe(
                  Effect.flatMap(decodeOwnerState),
                  Effect.map(answer => (answer.state === 'gone' ? [`${owner.kind}:${owner.id}`] : [])),
                  // Nobody answers, or the answer is a doubt: never gone.
                  Effect.orElseSucceed(() => []),
                ),
            { concurrency: 8 },
          )
          return new Set(gone.flat())
        })

      const snapshot = Effect.flatMap(store, registry => registry.snapshot({ thresholds, judgeOwners }))

      const list = (input: typeof processRegistryList.input.Type) =>
        Effect.gen(function* () {
          const registry = yield* store
          const taken = yield* snapshot
          const entries = [...taken.live, ...(input.all === true ? taken.gone : [])].filter(
            entry => (input.kind === undefined || entry.kind === input.kind) && (input.leftovers !== true || entry.leftover !== null),
          )
          return { directory: registry.directory, entries }
        }).pipe(Effect.withSpan('process registry list'))

      const stopOne = (registry: RegistryStore, entry: RegistryEntry, graceMs: number) =>
        Effect.gen(function* () {
          const now = yield* registry.identity(entry.pid)
          if (Option.isNone(now)) {
            yield* registry.retire({ id: entry.id, stoppedBy: null })
            return { outcome: 'already-gone' as const, message: `pid ${entry.pid} had already exited` }
          }
          if (`${now.value.pid}-${now.value.startTime}` !== entry.id)
            return { outcome: 'refused' as const, message: `pid ${entry.pid} now belongs to another process (reused), so nothing was signalled` }
          yield* host.signal({ pid: entry.pid, signal: 'SIGTERM' })
          const deadline = (yield* Clock.currentTimeMillis) + graceMs
          const exited = (): Effect.Effect<boolean> =>
            Effect.gen(function* () {
              if (!(yield* host.isAlive(entry.pid))) return true
              if ((yield* Clock.currentTimeMillis) >= deadline) return false
              yield* Effect.sleep('50 millis')
              return yield* exited()
            })
          if (!(yield* exited())) {
            yield* host.signal({ pid: entry.pid, signal: 'SIGKILL' })
            yield* Effect.sleep('100 millis')
            if (yield* host.isAlive(entry.pid)) return { outcome: 'refused' as const, message: `pid ${entry.pid} ignored SIGTERM and SIGKILL` }
          }
          yield* registry.retire({ id: entry.id, stoppedBy: 'processRegistry.stop' })
          return { outcome: 'stopped' as const, message: `stopped pid ${entry.pid}` }
        }).pipe(
          Effect.catch(error => Effect.succeed({ outcome: 'refused' as const, message: `stopping pid ${entry.pid} failed: ${error.message}` })),
          Effect.withSpan('process registry stop process', { attributes: { kind: entry.kind } }),
        )

      /** The ids asked for, then every registered descendant of them, each once. */
      const stopIds = (input: { readonly ids: ReadonlyArray<string>; readonly confirm: boolean; readonly graceMs: number }) =>
        Effect.gen(function* () {
          const registry = yield* store
          const taken = yield* snapshot
          const live = new Map(taken.live.map(entry => [entry.id, entry]))
          const ended = new Map(taken.gone.map(entry => [entry.id, entry]))
          const childrenOf = (id: string) => taken.live.filter(entry => entry.parent === id).map(entry => entry.id)
          const order: Array<string> = []
          const visit = (id: string) => {
            if (order.includes(id)) return
            order.push(id)
            childrenOf(id).forEach(visit)
          }
          input.ids.forEach(visit)
          const items = yield* Effect.forEach(order, id =>
            Effect.gen(function* () {
              const entry = live.get(id)
              const base = {
                id,
                pid: entry?.pid ?? null,
                kind: entry?.kind ?? null,
                home: entry?.home ?? null,
                owner: entry?.owner ?? null,
                leftover: entry?.leftover ?? null,
                children: childrenOf(id),
              }
              if (entry === undefined)
                return ended.has(id)
                  ? ({ ...base, outcome: 'already-gone', message: 'it already ended' } satisfies StopItem)
                  : ({ ...base, outcome: 'not-found', message: 'no such process: run processRegistry.list for current ids' } satisfies StopItem)
              if (!input.confirm) return { ...base, outcome: 'would-stop', message: `would stop ${entry.kind} pid ${entry.pid}` } satisfies StopItem
              return { ...base, ...(yield* stopOne(registry, entry, input.graceMs)) } satisfies StopItem
            }),
          )
          return { applied: input.confirm, items } satisfies StopResult
        })

      const stop = (input: typeof processRegistryStop.input.Type) =>
        stopIds({ ids: input.ids, confirm: input.confirm === true, graceMs: input.graceMs ?? defaultGraceMs }).pipe(
          Effect.withSpan('process registry stop', { attributes: { count: input.ids.length, confirm: input.confirm === true } }),
        )

      const reap = (input: typeof processRegistryReap.input.Type) =>
        Effect.gen(function* () {
          const taken = yield* snapshot
          const ids = taken.live.filter(entry => entry.leftover !== null).map(entry => entry.id)
          if (ids.length === 0) return { applied: input.confirm === true, items: [] }
          return yield* stopIds({ ids, confirm: input.confirm === true, graceMs: input.graceMs ?? defaultGraceMs })
        }).pipe(Effect.withSpan('process registry reap', { attributes: { confirm: input.confirm === true } }))

      return [
        contribute(processRegistryList).impl({ name: 'registry', strength: 'default', run: list }),
        contribute(processRegistryStop).impl({ name: 'registry', strength: 'default', run: stop }),
        contribute(processRegistryReap).impl({ name: 'registry', strength: 'default', run: reap }),
      ]
    }),
  })
