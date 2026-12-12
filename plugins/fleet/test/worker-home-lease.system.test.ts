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
import { Deferred, Effect, Exit, Fiber, FileSystem, Option, Path, Ref, Schedule, Schema, Stream } from 'effect'
import { ChildProcess } from 'effect/process'
import { workerCacheClearCommand } from '../src/cli/worker.ts'
import { fleetEnroll, fleetDrain, fleetPlugin } from '../src/index.ts'
import { joinWorker } from '../src/worker-main.ts'
import { live } from './cluster.ts'
import { makeTestCoordinator } from '../src/testing.ts'

/**
 * One worker home is served by one process at a time. `worker join` serves out of its home and `mao worker cache clear`
 * deletes two directories inside it, so without a shared lease a second join overwrote the pid of a worker that was still
 * serving, and a clear started while a worker launched deleted the blobs a shard was reading (G26, M13).
 *
 * The lease is an atomically created directory under the canonical home, so two paths that name the same directory — a
 * symlinked parent, a `..` segment — still meet on one lease. Every case here spawns real OS processes or runs the real
 * daemon over a loopback WebSocket; 30 s bounds a hang and nothing asserts anything about speed.
 */
const deadline = 30_000

/** The lease directory and its owner record, as an operator sees them in a refusal. */
const leaseDirectory = 'worker-home.lease'
const leaseOwner = 'owner.json'

const leasePath = (path: Path.Path, home: string) => path.join(home, leaseDirectory)
const ownerPath = (path: Path.Path, home: string) => path.join(leasePath(path, home), leaseOwner)

/** What a command wrote: stdout and stderr kept apart, as `worker-cache-clear.test.ts` records a fleet command's output. */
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
    .run({ args: {}, flags, prepared: undefined, usage: 'mao worker cache clear --home /tmp/worker --confirm' })
    .pipe(
      Effect.provideService(Output, recordingOutput(recorded)),
      Effect.provideService(Caller, neverLocal),
      Effect.provideService(Server, noServer),
      Effect.provideService(Confirm, neverAsked),
    )

/**
 * `worker-main.ts` as its own OS process, the way `mao worker join` starts on the machine that serves the home, with both
 * streams collected so a refusal can be read from what the process printed.
 */
const spawnWorker = (input: { readonly url: string; readonly id: string; readonly home: string; readonly token?: string | undefined }) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const workerMain = yield* path.fromFileUrl(new URL('../src/worker-main.ts', import.meta.url))
    const collected = yield* Ref.make('')
    const handle = yield* ChildProcess.make(
      globalThis.process.execPath,
      [workerMain, '--url', input.url, '--id', input.id, '--home', input.home, ...(input.token === undefined ? [] : ['--token', input.token])],
      {
        // `undefined` removes the variable from the inherited environment: a worker with no token must really have none.
        env: { NOTRECODE_ENROLLMENT_TOKEN: undefined },
        extendEnv: true,
        stdin: 'ignore',
        stdout: 'pipe',
        stderr: 'pipe',
      },
    )
    const collect = (stream: Stream.Stream<Uint8Array, unknown>) =>
      stream.pipe(
        Stream.decodeText(),
        Stream.runForEach(chunk => Ref.update(collected, text => text + chunk)),
        Effect.ignore,
      )
    yield* Effect.forkScoped(collect(handle.stdout))
    yield* Effect.forkScoped(collect(handle.stderr))
    return {
      pid: handle.pid,
      /** Everything the process has printed so far, both streams, in order. */
      output: Ref.get(collected),
      /** How the process ended: a nonzero code is a refused join, not a crash of the test. */
      ended: Effect.exit(handle.exitCode),
      kill: (signal: ChildProcess.Signal) => Effect.ignore(handle.kill({ killSignal: signal })),
    }
  })

/** A worker home with sixteen cached bytes: a blob and a materialized run, what `cache clear` removes. */
const cachedHome = (prefix: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const root = yield* fs.makeTempDirectoryScoped({ prefix })
    const home = path.join(root, 'workers', 'emi')
    yield* fs.makeDirectory(path.join(home, 'blobs'), { recursive: true })
    yield* fs.makeDirectory(path.join(home, 'runs', 'snapshot-1'), { recursive: true })
    yield* fs.writeFileString(path.join(home, 'blobs', 'blob-1'), 'x'.repeat(10))
    yield* fs.writeFileString(path.join(home, 'runs', 'snapshot-1', 'test.mjs'), 'y'.repeat(6))
    return home
  })

/** The exit code a supervisor reads: what the process ended with, or -1 when a signal took it (a `kill -9` case). */
const exitCodeOf = <A, E>(ended: Exit.Exit<A, E>): number => (Exit.isSuccess(ended) ? Number(ended.value) : -1)

/** Whether a path names a directory or file that is there, without failing on a name that is absent. */
const present = (file: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    return yield* fs.exists(file)
  })

/** The pid two processes and one home can be told apart by: what the lease owner record keeps. */
const ownerOf = (file: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const text = yield* fs.readFileString(file)
    return Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Struct({ pid: Schema.Int, nonce: Schema.String })))(text)
  })

describe('one worker home, two aliases', () => {
  // 30 s: two OS worker processes, a real coordinator and one loopback WebSocket.
  it.live(
    'denies a second join through another name of the home and leaves the first worker serving',
    () =>
      live(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const root = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-home-lease-alias-' })
          const home = path.join(root, 'workers', 'emi')
          // A second name for the same directory: a symlinked parent resolves to the home the first join leased.
          const linkedRoot = path.join(root, 'linked')
          yield* fs.symlink(root, linkedRoot)
          const alias = path.join(linkedRoot, 'workers', 'emi')
          const coordinator = yield* makeTestCoordinator({ leaseTtlMs: 10_000, heartbeatMs: 1_000 })
          const kernel = yield* makeKernel([fleetPlugin({ coordinator })])
          const enrollment = yield* kernel.invoke(fleetEnroll, { workerId: 'emi' })
          const first = yield* spawnWorker({ url: enrollment.url, id: 'emi', home, token: enrollment.token })
          yield* coordinator.awaitWorker('emi').pipe(Effect.timeout('20 seconds'))
          assert.isTrue(yield* present(ownerPath(path, home)), 'the serving worker writes the lease owner record in the home it holds')
          assert.strictEqual((yield* fs.readFileString(path.join(home, 'worker.pid'))).trim(), `${first.pid}`)

          // A second owner named through the alias meets the same lease: the join is denied before it dials anything.
          const other = yield* kernel.invoke(fleetEnroll, { workerId: 'worker-2' })
          const second = yield* spawnWorker({ url: other.url, id: 'worker-2', home: alias, token: other.token })
          const ended = yield* second.ended.pipe(Effect.timeoutOption('20 seconds'))
          assert.isTrue(Option.isSome(ended), 'the second join settles instead of serving a home another process holds')
          if (Option.isNone(ended)) return
          const output = yield* second.output
          assert.notStrictEqual(exitCodeOf(ended.value), 0, `the second join does not stay up: ${output}`)
          assert.include(output, leaseDirectory, `the refusal names the lease an operator has to inspect: ${output}`)
          assert.include(output, `pid ${first.pid}`, `the refusal names the process that holds it: ${output}`)

          // The denied join removed nothing: the first worker still owns the home and its pid file.
          assert.strictEqual(
            (yield* fs.readFileString(path.join(home, 'worker.pid'))).trim(),
            `${first.pid}`,
            'a denied join writes no pid over the serving one',
          )
          assert.strictEqual((yield* ownerOf(ownerPath(path, home))).pid, first.pid, 'a denied join leaves the lease owner it found')
          assert.isTrue(
            (yield* coordinator.liveWorkers).some(worker => worker.id === 'emi'),
            'the first worker is still connected',
          )

          // A clear started while that worker serves the home is refused, even through the alias, and deletes nothing.
          yield* fs.writeFileString(path.join(home, 'blobs', 'blob-1'), 'x'.repeat(10))
          const refused = rendered(yield* Effect.flip(clearCache({ stdout: [], stderr: [] }, { id: 'emi', home: alias, confirm: true })))
          assert.strictEqual(refused.message, `worker emi is running (pid ${first.pid})`)
          assert.include(refused.hint, 'mao fleet drain emi')
          assert.isTrue(yield* present(path.join(home, 'blobs', 'blob-1')), 'a refusal leaves the blobs of a serving worker alone')

          yield* first.kill('SIGTERM')
          yield* first.ended
        }),
      ),
    deadline,
  )
})

describe('a home whose owner cannot be confirmed', () => {
  // 15 s: two temp homes, the real daemon in this process and one refused join; no socket is opened by the refusals.
  it.live(
    'refuses to clear a home whose lease owner record cannot be read, and deletes nothing',
    () =>
      live(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const home = yield* cachedHome('maocode-home-lease-corrupt-')
          yield* fs.makeDirectory(leasePath(path, home), { recursive: true })
          yield* fs.writeFileString(ownerPath(path, home), 'this is not a lease record')
          const refused = rendered(yield* Effect.flip(clearCache({ stdout: [], stderr: [] }, { home, confirm: true })))
          assert.include(refused.message, leaseDirectory, 'the refusal names the lease an operator has to inspect')
          assert.include(refused.hint, leaseOwner, 'the hint names the record that says which process holds it')
          assert.isTrue(yield* present(path.join(home, 'blobs', 'blob-1')), 'a corrupt lease leaves the cache alone')
          assert.isTrue(yield* present(path.join(home, 'runs', 'snapshot-1', 'test.mjs')))
        }),
      ),
    deadline,
  )

  // 15 s: two temp homes and the refusals decided from their files; the join never dials the URL it is given.
  it.live(
    'refuses a home whose lease owner cannot be confirmed, and a legacy pid that is malformed or unreadable',
    () =>
      live(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const root = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-home-lease-unknown-' })

          // A lease a join cannot read: the home parks instead of serving next to an owner nobody can identify.
          const held = path.join(root, 'held')
          yield* fs.makeDirectory(leasePath(path, held), { recursive: true })
          yield* fs.writeFileString(ownerPath(path, held), '{"version":1}')
          const canonicalHeld = yield* fs.realPath(held)
          const denied = yield* Effect.flip(joinWorker({ url: 'ws://127.0.0.1:1', workerId: 'unknown', home: held }, { onStatus: () => Effect.void })).pipe(
            Effect.timeout('5 seconds'),
          )
          assert.strictEqual(denied._tag, 'WorkerHomeLeaseError', 'an unreadable lease denies the join instead of serving the home')
          if (denied._tag !== 'WorkerHomeLeaseError') return
          assert.include(denied.message, leaseDirectory)
          assert.include(denied.hint, `remove ${leasePath(path, canonicalHeld)}`, 'the hint names the offline step that frees the home')

          // A pid marker from a worker built before the lease: readable and malformed parks the clear.
          const malformed = yield* cachedHome('maocode-home-legacy-pid-')
          yield* fs.writeFileString(path.join(malformed, 'worker.pid'), 'not-a-pid\n')
          const malformedRefusal = rendered(yield* Effect.flip(clearCache({ stdout: [], stderr: [] }, { home: malformed, confirm: true })))
          assert.include(malformedRefusal.message, 'worker.pid')
          assert.isTrue(yield* present(path.join(malformed, 'blobs', 'blob-1')), 'a pid nobody can read leaves the cache alone')
          assert.isFalse(yield* present(leasePath(path, malformed)), 'a refused clear releases the lease it took for itself')

          // A pid marker that cannot be read at all is not the same as one that is absent: it parks instead of clearing.
          const unreadable = yield* cachedHome('maocode-home-unreadable-pid-')
          yield* fs.makeDirectory(path.join(unreadable, 'worker.pid'))
          const unreadableRefusal = rendered(yield* Effect.flip(clearCache({ stdout: [], stderr: [] }, { home: unreadable, confirm: true })))
          assert.include(unreadableRefusal.message, 'worker.pid')
          assert.isTrue(yield* present(path.join(unreadable, 'blobs', 'blob-1')), 'an unreadable pid marker leaves the cache alone')

          // No pid marker and no lease is the ordinary drained home: it clears, as it did before the lease existed.
          const clearable = yield* cachedHome('maocode-home-no-marker-')
          const cleared: Recorded = { stdout: [], stderr: [] }
          yield* clearCache(cleared, { home: clearable, confirm: true })
          assert.deepStrictEqual(cleared.stdout, [`cleared 16 B from ${clearable}`])
          assert.isFalse(yield* present(path.join(clearable, 'blobs')), 'a home with no owner marker clears')
        }),
      ),
    deadline,
  )
})

describe('a cache root that is a symbolic link', () => {
  // 15 s: three temporary directories and one command; nothing is spawned.
  it.live(
    'refuses to delete through it and leaves the linked bytes where they are',
    () =>
      live(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const root = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-home-lease-symlink-' })
          const home = path.join(root, 'workers', 'emi')
          const outside = path.join(root, 'outside')
          yield* fs.makeDirectory(home, { recursive: true })
          yield* fs.makeDirectory(outside, { recursive: true })
          yield* fs.writeFileString(path.join(outside, 'precious.txt'), 'do not delete me')
          yield* fs.symlink(outside, path.join(home, 'blobs'))
          const refused = rendered(yield* Effect.flip(clearCache({ stdout: [], stderr: [] }, { home, confirm: true })))
          assert.include(refused.message, 'blobs', 'the refusal names the cache root that is a link')
          assert.isTrue(yield* present(path.join(outside, 'precious.txt')), 'the target of the link is untouched')
          assert.isTrue(yield* present(path.join(home, 'blobs')), 'the link itself stays for the operator to resolve')
        }),
      ),
    deadline,
  )
})

describe('a drained worker and a confirmed clear', () => {
  // 30 s: a real coordinator, a real daemon over a loopback WebSocket, and the drain that ends it.
  it.live(
    'the drain releases the lease, so the clear runs and leaves the credentials, checkpoints and reports alone',
    () =>
      live(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const root = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-home-lease-drain-' })
          const home = path.join(root, 'workers', 'emi')
          const coordinator = yield* makeTestCoordinator({ leaseTtlMs: 10_000, heartbeatMs: 1_000 })
          const kernel = yield* makeKernel([fleetPlugin({ coordinator })])
          const enrollment = yield* kernel.invoke(fleetEnroll, { workerId: 'emi' })
          const joined = yield* Deferred.make<void>()
          const running = yield* Effect.forkScoped(
            joinWorker(
              { url: enrollment.url, token: enrollment.token, workerId: 'emi', home },
              { onJoined: Deferred.succeed(joined, undefined).pipe(Effect.asVoid), onStatus: () => Effect.void, reconnect: Schedule.spaced('10 millis') },
            ),
          )
          yield* Deferred.await(joined).pipe(Effect.timeout('20 seconds'))
          yield* fs.makeDirectory(path.join(home, 'blobs'), { recursive: true })
          yield* fs.makeDirectory(path.join(home, 'runs', 'snapshot-1'), { recursive: true })
          yield* fs.writeFileString(path.join(home, 'blobs', 'blob-1'), 'x'.repeat(10))
          yield* fs.writeFileString(path.join(home, 'runs', 'snapshot-1', 'test.mjs'), 'y'.repeat(6))
          // What a clear must never take: the account binding, a checkpoint and a report beside the cache.
          yield* fs.writeFileString(path.join(home, 'claude-profiles.json'), '{"account":"bound"}')
          yield* fs.makeDirectory(path.join(home, 'reports'), { recursive: true })
          yield* fs.writeFileString(path.join(home, 'reports', 'run.txt'), 'what the run did')
          assert.isTrue(yield* present(ownerPath(path, home)), 'the daemon holds the lease while it serves')

          // A drain is the coordinator taking this machine out of the fleet: it ends the daemon, which frees the home.
          yield* kernel.invoke(fleetDrain, { workerId: 'emi', timeoutMs: 5_000, confirm: true })
          const ended = yield* Effect.exit(Fiber.join(running)).pipe(Effect.timeoutOption('20 seconds'))
          assert.isTrue(Option.isSome(ended) && Exit.isSuccess(Option.getOrThrow(ended)), 'a drained daemon ends cleanly')
          assert.isFalse(yield* present(leasePath(path, home)), 'the drained daemon releases the lease it held')
          assert.isFalse(yield* present(path.join(home, 'worker.pid')), 'the pid file leaves with the daemon')

          const cleared: Recorded = { stdout: [], stderr: [] }
          yield* clearCache(cleared, { home, confirm: true })
          assert.deepStrictEqual(cleared.stdout, [`cleared 16 B from ${home}`])
          assert.isFalse(yield* present(path.join(home, 'blobs')), 'the confirmed clear removes the blobs of the drained home')
          assert.isFalse(yield* present(path.join(home, 'runs')), 'and the materialized snapshots')
          assert.isTrue(yield* present(path.join(home, 'claude-profiles.json')), 'a clear leaves the credentials alone')
          assert.isTrue(yield* present(path.join(home, 'reports', 'run.txt')), 'a clear leaves the checkpoints and reports alone')
          assert.isFalse(yield* present(leasePath(path, home)), 'a clear releases the lease it took, so the home can be used again')
        }),
      ),
    deadline,
  )
})
