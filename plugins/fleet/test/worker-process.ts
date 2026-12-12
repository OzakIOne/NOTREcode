import { Effect, Path } from 'effect'
import { ChildProcess } from 'effect/process'

interface WorkerProcess {
  readonly workerId: string
  readonly pid: number
  /** Signals the worker's process group (the worker and the test processes it started) and waits for it to exit. */
  readonly kill: (signal: ChildProcess.Signal) => Effect.Effect<void>
}

/**
 * Starts `worker-main.ts` as a separate OS process: the same daemon `mao worker join` runs on another machine.
 * Closing the scope sends SIGTERM and waits for the exit.
 */
export const spawnWorkerProcess = Effect.fn('fleet worker spawn')(function* (input: {
  readonly url: string
  readonly token: string
  readonly workerId: string
  readonly homeDirectory: string
}) {
  const path = yield* Path.Path
  const workerMain = yield* path.fromFileUrl(new URL('../src/worker-main.ts', import.meta.url))
  const handle = yield* ChildProcess.make(process.execPath, [workerMain, '--url', input.url, '--id', input.workerId, '--home', input.homeDirectory], {
    env: { NOTRECODE_ENROLLMENT_TOKEN: input.token },
    extendEnv: true,
    stdin: 'ignore',
    stdout: 'inherit',
    stderr: 'inherit',
  })
  const worker: WorkerProcess = {
    workerId: input.workerId,
    pid: handle.pid,
    kill: signal => Effect.ignore(handle.kill({ killSignal: signal })),
  }
  return worker
})
