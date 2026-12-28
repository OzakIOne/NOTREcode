import * as NodeServices from '@effect/platform-node/NodeServices'
import { type InvokeError } from '@notrecode/kernel/errors'
import { makeKernel } from '@notrecode/kernel/kernel'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import type { Plugin } from '@notrecode/kernel/plugin'
import { Duration, Effect, FileSystem, Path, Schedule } from 'effect'
import { processesLogs, processesShutdown, type ProcessesError as ProcessesFailure } from '../src/contracts.ts'
import { processesPlugin, processesSupervisorPlugin } from '../src/index.ts'

/** A fresh installation home per test: the supervisor, its database and its logs all live under it. */
export const installation = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const home = yield* fs.makeTempDirectoryScoped({ prefix: 'processes-home-' })

  return { home, fs, path }
}).pipe(Effect.provide(NodeServices.layer))

/** A kernel that loads the plugin and its supervisor's own (which owns shutdown) against `home`, as a harness entry point would. */
export const kernelWith = (home: string, others: ReadonlyArray<Plugin> = []) =>
  makeKernel([processesPlugin({ home }), processesSupervisorPlugin({ home }), ...others]).pipe(Effect.provide(NodeServices.layer))

/** Stops every process and the supervisor; used as test cleanup whether the body passed or not. */
export const shutdown = (kernel: KernelShape) => kernel.invoke(processesShutdown, { confirm: true }).pipe(Effect.ignore)

/** Writes a script the supervisor runs with `node`, so a test needs no shell quoting. */
export const script = (body: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'processes-script-' })
    const file = path.join(directory, 'process.mjs')
    yield* fs.writeFileString(file, body)

    return { file, directory }
  }).pipe(Effect.provide(NodeServices.layer))

/** The command line that runs `file` with the same Node the tests run on. */
export const nodeCommand = (file: string): string => `'${globalThis.process.execPath}' '${file}'`

/**
 * Reads `processes.logs` until the log holds `needle`, or the deadline passes: each poll is a fresh read of a real
 * child's output, so the value it waits on is the log itself, never a fixed sleep.
 */
export const waitForLog = (kernel: KernelShape, name: string, needle: string, timeoutMs = 10_000): Effect.Effect<boolean, ProcessesFailure | InvokeError> =>
  kernel.invoke(processesLogs, { name, tail: 200 }).pipe(
    Effect.map(logs => logs.text.includes(needle)),
    Effect.repeat({ until: (found: boolean) => found, schedule: Schedule.spaced(Duration.millis(50)), times: Math.ceil(timeoutMs / 50) }),
  )
