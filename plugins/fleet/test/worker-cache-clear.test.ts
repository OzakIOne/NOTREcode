import { assert, describe, it } from '@effect/vitest'
import {
  Caller,
  type CallerShape,
  CliFailure,
  Confirm,
  type ConfirmOptions,
  failure,
  Output,
  type OutputShape,
  Server,
  type ServerShape,
} from '@maocode/cli-plugin'
import { makeKernel } from '@maocode/kernel'
import { ConfigProvider, Deferred, Effect, Fiber, FileSystem, Path, Schedule, Schema, Stream } from 'effect'
import { workerCacheClearCommand } from '../src/cli/worker.ts'
import { fleetEnroll, fleetPlugin } from '../src/index.ts'
import { homeFor, joinWorker } from '../src/worker-main.ts'
import { live } from './cluster.ts'
import { makeTestCoordinator } from '../src/testing.ts'

/**
 * A worker's blob cache lives under the maocode home it serves (`<home>/workers/<id>`) rather than in `$TMPDIR`, where
 * the dogfood found 126 MB outliving the drained worker with no command able to remove it (G26, step 29). The home is
 * where an operator looks for what this machine costs, `mao worker cache clear` empties it, and the pid a joined daemon
 * records in it is what makes that command refuse a home a live worker is still reading blobs from.
 */

/** What the command wrote: stdout and stderr kept apart, as `drain-command.test.ts` records a fleet command's output. */
interface Recorded {
  readonly stdout: Array<string>
  readonly stderr: Array<string>
}

const recordingOutput = (recorded: Recorded): OutputShape => ({
  write: text => Effect.sync(() => void recorded.stdout.push(text)),
  line: text => Effect.sync(() => void recorded.stdout.push(text ?? '')),
  status: text => Effect.sync(() => void recorded.stderr.push(text ?? '')),
  diagnostic: text => Effect.sync(() => void recorded.stderr.push(text)),
})

/** The refusal or result a command rendered, decoded from the `unknown` its `run` signature leaves. */
const rendered = Schema.decodeUnknownSync(CliFailure)

/** A `Caller` that refuses: clearing a worker home calls no operation, on this machine or on another one. */
const neverLocal: CallerShape = {
  remote: false,
  invoke: () => Effect.fail(failure('mao worker cache clear calls no operation', 'Run it on the machine that serves the worker.')),
  invokeTyped: () => Effect.fail(failure('mao worker cache clear calls no operation', 'Run it on the machine that serves the worker.')),
  invokeEncoded: () => Effect.fail(failure('mao worker cache clear calls no operation', 'Run it on the machine that serves the worker.')),
  stream: () => Stream.fail(failure('mao worker cache clear streams nothing', 'Run it on the machine that serves the worker.')),
  streamEncoded: () => Stream.fail(failure('mao worker cache clear streams nothing', 'Run it on the machine that serves the worker.')),
}

/** Nothing is hosted: a worker home is a directory on the machine that serves it, so no server has it. */
const noServer: ServerShape = {
  invoke: () => Effect.fail(failure('mao worker cache clear reaches no server', 'Run it on the machine that serves the worker.')),
}

/** Nobody is asked anything: `--confirm` is a flag, and a refusal must not turn into a question. */
const neverAsked: (options: ConfirmOptions) => Effect.Effect<boolean, CliFailure> = () =>
  Effect.fail(failure('mao worker cache clear confirms with --confirm, never by asking', 'Run it again with --confirm.'))

/** One run of `mao worker cache clear`, with the services the CLI provides around a `boot: 'none'` command. */
const clearCache = (recorded: Recorded, flags: { readonly id?: string; readonly home?: string; readonly confirm?: boolean }) =>
  workerCacheClearCommand
    .run({ args: {}, flags, prepared: undefined, usage: 'mao worker cache clear --id emi --confirm' })
    .pipe(
      Effect.provideService(Output, recordingOutput(recorded)),
      Effect.provideService(Caller, neverLocal),
      Effect.provideService(Server, noServer),
      Effect.provideService(Confirm, neverAsked),
    )

/**
 * A home whose `worker.pid` names no live process, with a blob and a materialized run in it: the cache `clear` removes.
 * Sixteen bytes in two files, so the line it prints is the one a person reads.
 */
const cachedHome = (prefix: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const home = path.join(yield* fs.makeTempDirectoryScoped({ prefix }), 'workers', 'emi')
    yield* fs.makeDirectory(path.join(home, 'blobs'), { recursive: true })
    yield* fs.makeDirectory(path.join(home, 'runs', 'snapshot-1'), { recursive: true })
    yield* fs.writeFileString(path.join(home, 'blobs', 'blob-1'), 'x'.repeat(10))
    yield* fs.writeFileString(path.join(home, 'runs', 'snapshot-1', 'test.mjs'), 'y'.repeat(6))
    return home
  })

describe('the default worker home', () => {
  // 15 s: three temp directories and three ConfigProvider reads; no process, no socket.
  it.live(
    'sits under NOTRECODE_HOME, then $HOME/.maocode, and TMPDIR only when neither is set',
    () =>
      live(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const root = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-worker-home-' })
          const maocodeHome = path.join(root, 'installation')
          const userHome = path.join(root, 'user')
          const temporary = path.join(root, 'tmp')

          const under = (env: Record<string, string>) => homeFor('emi').pipe(Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env }))))

          assert.strictEqual(
            yield* under({ NOTRECODE_HOME: maocodeHome, HOME: userHome, TMPDIR: temporary }),
            path.join(maocodeHome, 'workers', 'emi'),
            'a worker home belongs to the installation home it serves',
          )
          assert.strictEqual(
            yield* under({ HOME: userHome, TMPDIR: temporary }),
            path.join(userHome, '.maocode', 'workers', 'emi'),
            'without NOTRECODE_HOME, the installation home is $HOME/.maocode',
          )
          assert.strictEqual(
            yield* under({ TMPDIR: temporary }),
            path.join(temporary, 'maocode-worker-emi'),
            'only a machine with neither variable keeps the worker home in TMPDIR',
          )
        }),
      ),
    15_000,
  )
})

describe('a joined worker and its cached home', () => {
  // 15 s: a real daemon over a loopback WebSocket and a real coordinator, as `worker-reconnect.test.ts` takes.
  it.live(
    'records its pid in the home it serves, which makes `cache clear` refuse that home, and removes it when it leaves',
    () =>
      live(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const coordinator = yield* makeTestCoordinator({ leaseTtlMs: 10_000, heartbeatMs: 1_000 })
          const kernel = yield* makeKernel([fleetPlugin({ coordinator })])
          const enrollment = yield* kernel.invoke(fleetEnroll, { workerId: 'emi' })
          const home = path.join(yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-worker-pid-' }), 'workers', 'emi')
          const joined = yield* Deferred.make<void>()
          const running = yield* Effect.forkScoped(
            joinWorker(
              { url: enrollment.url, token: enrollment.token, workerId: 'emi', home },
              {
                onJoined: Deferred.succeed(joined, undefined).pipe(Effect.asVoid),
                onStatus: () => Effect.void,
                reconnect: Schedule.spaced('10 millis'),
              },
            ),
          )
          yield* Deferred.await(joined).pipe(Effect.timeout('10 seconds'))
          assert.strictEqual(
            (yield* fs.readFileString(path.join(home, 'worker.pid'))).trim(),
            `${globalThis.process.pid}`,
            'the daemon writes its own pid in the home it serves',
          )

          // The home a live worker serves is refused before anything in it is removed: a blob a shard is reading cannot go.
          const refused = rendered(yield* Effect.flip(clearCache({ stderr: [], stdout: [] }, { id: 'emi', home, confirm: true })))
          assert.strictEqual(refused.message, `worker emi is running (pid ${globalThis.process.pid})`)
          assert.include(refused.hint, 'mao fleet drain emi')
          assert.isTrue(yield* fs.exists(path.join(home, 'blobs')), 'the refusal leaves the cache of a running worker alone')

          yield* Fiber.interrupt(running)
          assert.isFalse(yield* fs.exists(path.join(home, 'worker.pid')), 'the pid file leaves with the daemon')
        }),
      ),
    15_000,
  )
})

describe('mao worker cache clear', () => {
  it.live(
    'refuses without --confirm and nothing is touched, then removes blobs and runs and reports the bytes',
    () =>
      live(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const home = yield* cachedHome('maocode-worker-clear-')
          const refusal: Recorded = { stdout: [], stderr: [] }
          const refused = rendered(yield* Effect.flip(clearCache(refusal, { home })))
          assert.include(refused.message, home)
          assert.include(refused.hint, '--confirm')
          assert.isTrue(yield* fs.exists(path.join(home, 'blobs', 'blob-1')), 'a refusal empties nothing')

          const cleared: Recorded = { stdout: [], stderr: [] }
          yield* clearCache(cleared, { home, confirm: true })
          assert.deepStrictEqual(cleared.stdout, [`cleared 16 B from ${home}`])
          assert.isFalse(yield* fs.exists(path.join(home, 'blobs')))
          assert.isFalse(yield* fs.exists(path.join(home, 'runs')))
          assert.isTrue(yield* fs.exists(home), 'the home itself stays: it is where the next join writes')
        }),
      ),
    15_000,
  )

  it.live(
    'clears the home --id resolves under NOTRECODE_HOME',
    () =>
      live(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const installation = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-worker-clear-id-' })
          const home = path.join(installation, 'workers', 'emi')
          yield* fs.makeDirectory(path.join(home, 'blobs'), { recursive: true })
          yield* fs.writeFileString(path.join(home, 'blobs', 'blob-1'), 'x'.repeat(4))
          const cleared: Recorded = { stdout: [], stderr: [] }
          yield* clearCache(cleared, { id: 'emi', confirm: true }).pipe(
            Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: { NOTRECODE_HOME: installation } }))),
          )
          assert.deepStrictEqual(cleared.stdout, [`cleared 4 B from ${home}`])
          assert.isFalse(yield* fs.exists(path.join(home, 'blobs')))
        }),
      ),
    15_000,
  )

  it.live(
    'names --id or --home when neither is given, before it touches a directory',
    () =>
      live(
        Effect.gen(function* () {
          const refused = rendered(yield* Effect.flip(clearCache({ stdout: [], stderr: [] }, { confirm: true })))
          assert.include(refused.message, '--id')
          assert.include(refused.hint, '--home')
        }),
      ),
    15_000,
  )
})
