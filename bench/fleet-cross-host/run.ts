/**
 * The same fixed workload on one machine and across two: a synthetic 50 MB workspace, 20 short commands, and the files
 * those commands write applied back into the workspace they ran for.
 *
 *   node bench/fleet-cross-host/run.ts
 *     coordinator on 127.0.0.1, `mao worker join` started here: a loopback pair, the shape a two-machine run has.
 *
 *   node bench/fleet-cross-host/run.ts --worker remote --listen 10.0.0.5 --port 7341 --wait-ms 600000
 *     coordinator bound to a LAN address; the script prints the `mao worker join` line and waits for the worker on the
 *     other machine. Every command then crosses the network.
 *
 * It measures, per pass:
 * - `wallMs`: from the first call to the last of the 20 commands, as the caller waits.
 * - `p50Ms` / `p95Ms` per command, nearest rank over the 20 caller-side wall times (p95 of 20 samples is the maximum).
 * - `bytes`: workspace bytes the coordinator actually put on the wire for this pass (one `SnapshotSynced` per call),
 *   against `snapshot.bytes` the workspace holds: the delta sync, measured, not modelled.
 * - `hashMs`: one snapshot of the workspace on this host, which the remote pass pays once per command and the local
 *   pass never pays at all (`fleet.run` local runs in the workspace, unsnapshotted).
 * - both hosts' load before and after, and this checkout's commit.
 *
 * The local pass is `fleet.run` with `placement: 'local'`; the remote pass is `fleet.exec` on the joined worker with
 * `returnEdits: true`, so the same `sh -c` command line runs on both sides and the edits come back over the wire.
 * Prints one JSON line, and a table unless `--json`. No timing assertion: a failed command is printed with its output
 * and makes the run exit 1, and nothing is retried.
 */
import * as NodeCrypto from '@effect/platform-node/NodeCrypto'
import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import * as NodeSocket from '@effect/platform-node/NodeSocket'
import { Host } from '@maocode/host'
import { makeKernel } from '@maocode/kernel'
import { Console, Effect, Fiber, FileSystem, Layer, Option, Path, PubSub, Ref, Stream } from 'effect'
import { ChildProcess } from 'effect/process'
import * as Stdio from 'effect/Stdio'
import {
  fleetEnroll,
  fleetExec,
  type FleetExecEvent,
  fleetPlugin,
  fleetRun,
  fleetWorkers,
  makeCoordinator,
  takeSnapshot,
} from '../../plugins/fleet/src/index.ts'
// `bench/` is under the root workspace, which does not depend on this plugin: the path is the honest import here.
import { ShellJobs, toolsCorePlugin, Workspace } from '../../plugins/tools-core/src/index.ts'

interface Flags {
  readonly commands: number
  readonly megabytes: number
  readonly worker: 'local' | 'remote'
  readonly listen: string
  readonly port: number
  readonly waitMs: number
  readonly slots: number
  readonly timeoutMs: number
  readonly json: boolean
}

const usage =
  'usage: node bench/fleet-cross-host/run.ts [--commands 20] [--mb 50] [--worker local|remote] [--listen 127.0.0.1] [--port 0] [--wait-ms 120000] [--slots 1] [--timeout-ms 60000] [--json]'

const flagsOf = (argv: ReadonlyArray<string>): Flags => {
  const read = (name: string) => {
    const at = argv.indexOf(`--${name}`)
    return at === -1 ? undefined : argv[at + 1]
  }
  const number = (name: string, fallback: number) => {
    const raw = read(name)
    return raw === undefined ? fallback : Number(raw)
  }
  const worker = read('worker') ?? 'local'
  if (worker !== 'local' && worker !== 'remote') throw new Error(`${usage}\n--worker must be local or remote, not ${worker}`)
  return {
    commands: number('commands', 20),
    megabytes: number('mb', 50),
    worker,
    listen: read('listen') ?? '127.0.0.1',
    port: number('port', 0),
    waitMs: number('wait-ms', 120_000),
    slots: number('slots', 1),
    timeoutMs: number('timeout-ms', 60_000),
    json: argv.includes('--json'),
  }
}

/** This checkout, from the script's own location: `bench/fleet-cross-host` is two levels under the root. */
const checkout = new URL('../../', import.meta.url).pathname.replace(/\/$/, '')

const pad = (index: number) => String(index).padStart(2, '0')

/** Where each pass writes: two areas, so the worker's files are genuinely new and come back as edits. */
const areas = ['local', 'fleet'] as const
type Area = (typeof areas)[number]

/**
 * The command both passes run: make its own output directory, then one short read of a padding file. The snapshot
 * carries files, not empty directories, so the command creates the directory it writes into on either side.
 */
const commandOf = (area: Area, index: number) => `mkdir -p out/${area} && wc -c data/pad-${pad(index)}.bin > out/${area}/cmd-${pad(index)}.txt`

/**
 * A synthetic workspace of `bytes` bytes: `files` distinct padding files (distinct content, so the content-addressed
 * snapshot cannot dedupe them and every byte really moves). The commands create the `out/` area they write into.
 */
const makeWorkspace = Effect.fn('cross-host workspace')(function* (input: { readonly bytes: number; readonly files: number }) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-cross-host-' })
  yield* fs.makeDirectory(path.join(root, 'data'), { recursive: true })
  const each = Math.floor(input.bytes / input.files)
  const sizes: Array<number> = []
  let written = 0
  for (let index = 1; index <= input.files; index++) {
    const size = index === input.files ? input.bytes - written : each
    sizes.push(size)
    // A per-file seed, so two padding files never share bytes: identical content would collapse to one blob.
    let seed = (0x9e3779b9 ^ (index * 2654435761)) >>> 0
    const content = new Uint8Array(size)
    for (let at = 0; at < size; at += 4) {
      seed = (seed * 1664525 + 1013904223) >>> 0
      content[at] = seed & 0xff
      if (at + 1 < size) content[at + 1] = (seed >>> 8) & 0xff
      if (at + 2 < size) content[at + 2] = (seed >>> 16) & 0xff
      if (at + 3 < size) content[at + 3] = (seed >>> 24) & 0xff
    }
    yield* fs.writeFile(path.join(root, 'data', `pad-${pad(index)}.bin`), content)
    written += size
  }
  return { root, files: input.files, bytes: written, sizes }
})

/** One host's load and shape, from `/proc`; `unavailable` where the file does not exist, never a made-up number. */
const procFacts = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const load = yield* fs.readFileString('/proc/loadavg').pipe(Effect.orElseSucceed(() => 'unavailable'))
  const cpuinfo = yield* fs.readFileString('/proc/cpuinfo').pipe(Effect.orElseSucceed(() => ''))
  const cpus = cpuinfo.split('\n').filter(line => line.startsWith('processor')).length
  const model = /^model name\s*:\s*(.+)$/m.exec(cpuinfo)?.[1]?.trim() ?? 'unknown'
  const hostname = yield* fs.readFileString('/proc/sys/kernel/hostname').pipe(Effect.orElseSucceed(() => 'unknown'))
  return { name: hostname.trim(), load: load.trim().split(/\s+/).slice(0, 3).join(' '), cpus, model }
})

/** The first line a real process prints: `git` is the only way to name a worktree's commit. */
const firstLine = (command: string, args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const child = yield* ChildProcess.make(command, args, { cwd: checkout, stdin: 'ignore', stderr: 'ignore' })
    const text = yield* Stream.mkString(Stream.decodeText(child.stdout))
    yield* child.exitCode
    return text.split('\n')[0]?.trim() ?? ''
  }).pipe(Effect.orElseSucceed(() => 'unknown'))

const commitFacts = Effect.gen(function* () {
  const sha = yield* firstLine('git', ['rev-parse', 'HEAD'])
  const branch = yield* firstLine('git', ['rev-parse', '--abbrev-ref', 'HEAD'])
  const dirty = yield* firstLine('git', ['status', '--porcelain'])
  return { sha: sha.slice(0, 12), branch, dirty: dirty !== '' }
})

/** Nearest rank over the sorted samples: p50 is the median, and p95 of 20 samples is the largest by construction. */
const rank = (samples: ReadonlyArray<number>, share: number) => {
  const sorted = [...samples].sort((left, right) => left - right)
  const at = Math.min(sorted.length - 1, Math.max(0, Math.ceil(share * sorted.length) - 1))
  return Math.round(sorted[at] ?? 0)
}

const platformLayer = Layer.mergeAll(NodeServices.layer, NodeCrypto.layerDigest, NodeCrypto.layerSecureRandom, NodeSocket.layerWebSocketConstructor)

const bench = Effect.scoped(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const host = yield* Host
    const argv = yield* (yield* Stdio.Stdio).args
    const flags = yield* Effect.sync(() => flagsOf(argv))
    const workspace = yield* makeWorkspace({ bytes: flags.megabytes * 1024 * 1024, files: flags.commands })
    const localCommands = Array.from({ length: flags.commands }, (_, index) => commandOf('local', index + 1))
    const fleetCommands = Array.from({ length: flags.commands }, (_, index) => commandOf('fleet', index + 1))
    const localBefore = yield* procFacts
    const commit = yield* commitFacts
    // One snapshot of the workspace as it starts: what the remote pass has to carry, hashed by this host.
    const snapshot = yield* takeSnapshot(workspace.root)

    const coordinator = yield* makeCoordinator({ host: flags.listen, port: flags.port, leaseTtlMs: 10_000, heartbeatMs: 1_000 })
    const setup = yield* Layer.build(Layer.merge(Workspace.layer(workspace.root), ShellJobs.layer))
    const kernel = yield* makeKernel([toolsCorePlugin(), fleetPlugin({ coordinator })]).pipe(Effect.provide(setup))
    const enrollment = yield* kernel.invoke(fleetEnroll, {})

    // 1. This machine alone: the same 20 command lines through `fleet.run` local, unsnapshotted, the way a thread runs.
    const localWalls: Array<number> = []
    const failures: Array<{ readonly command: string; readonly status: number | null; readonly output: string }> = []
    for (const command of localCommands) {
      const startedAt = performance.now()
      const run = yield* kernel.invoke(fleetRun, { command, workspace: workspace.root, placement: 'local', timeoutMs: flags.timeoutMs })
      localWalls.push(performance.now() - startedAt)
      if (run.result.exitCode !== 0)
        failures.push({ command, status: run.result.exitCode, output: `${run.result.stdout}${run.result.stderr}`.trim().slice(-400) })
    }
    const localWallMs = localWalls.reduce((total, value) => total + value, 0)

    // 2. The worker: `mao worker join` here, or the operator's line run on the other machine.
    const joinLine = `mao worker join ${enrollment.url} --token ${enrollment.token} --id cross-host-1 --slots ${flags.slots}`
    const workerLog = yield* Ref.make<ReadonlyArray<string>>([])
    const keep = (text: string) => Ref.update(workerLog, lines => [...lines, text].slice(-20))
    const workerHome = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-cross-host-worker-' })
    if (flags.worker === 'local') {
      const child = yield* ChildProcess.make(
        host.execPath,
        [
          path.join(checkout, 'apps', 'cli', 'src', 'main.ts'),
          'worker',
          'join',
          enrollment.url,
          '--token',
          enrollment.token,
          '--id',
          'cross-host-1',
          '--slots',
          String(flags.slots),
          '--home',
          workerHome,
        ],
        { env: { NOTRECODE_HOME: workerHome, NODE_NO_WARNINGS: '1' }, extendEnv: true, stdin: 'ignore' },
      )
      yield* Effect.addFinalizer(() => Effect.ignore(child.kill({ killSignal: 'SIGTERM' })))
      yield* Effect.forkScoped(child.stdout.pipe(Stream.decodeText(), Stream.splitLines, Stream.runForEach(keep)))
      yield* Effect.forkScoped(child.stderr.pipe(Stream.decodeText(), Stream.splitLines, Stream.runForEach(keep)))
    } else {
      yield* Console.error(`start the worker on the other machine:\n  ${joinLine}`)
    }
    const joined = yield* coordinator.awaitWorkers(1).pipe(Effect.timeoutOption(flags.waitMs))
    if (Option.isNone(joined)) {
      const lines = yield* Ref.get(workerLog)
      yield* Console.error(`cross-host bench failed: no worker joined ${enrollment.url} within ${flags.waitMs} ms`)
      if (flags.worker === 'remote') yield* Console.error(`  the line to run on the other machine: ${joinLine}`)
      for (const line of lines) yield* Console.error(`  worker: ${line}`)
      yield* host.setExitCode(1)
      return
    }
    const worker = (yield* kernel.invoke(fleetWorkers, {})).find(candidate => candidate.id === 'cross-host-1')
    if (worker === undefined) {
      yield* Console.error('cross-host bench failed: the coordinator accepted a worker but fleet.workers does not list it')
      yield* host.setExitCode(1)
      return
    }

    // 3. The worker's load, read by the worker itself: `cat /proc/loadavg` as one `fleet.exec`, no shell and no edits.
    const workerLoad = Effect.gen(function* () {
      const events = Array.from(
        yield* Stream.runCollect(
          kernel.stream(fleetExec, { workerId: worker.id, binary: 'cat', args: ['/proc/loadavg'], returnEdits: false, timeoutMs: flags.timeoutMs }),
        ),
      )
      const text = events.flatMap(event => (event._tag === 'Stdout' ? [event.text] : [])).join('')
      return text.trim().split(/\s+/).slice(0, 3).join(' ') || 'unavailable'
    }).pipe(Effect.orElseSucceed(() => 'unavailable'))
    const workerLoadBefore = yield* workerLoad

    // 4. Every byte the coordinator puts on the wire, counted from its own events rather than from the cost model.
    const synced = yield* Ref.make({ syncs: 0, blobs: 0, bytes: 0 })
    const subscription = yield* PubSub.subscribe(coordinator.events)
    const tally = yield* Effect.forkScoped(
      Stream.fromSubscription(subscription).pipe(
        Stream.runForEach(event =>
          event._tag === 'SnapshotSynced'
            ? Ref.update(synced, total => ({ syncs: total.syncs + 1, blobs: total.blobs + event.blobs, bytes: total.bytes + event.bytes }))
            : Effect.void,
        ),
      ),
    )

    // 5. The same 20 command lines on the worker, each one snapshotted, synced and run there, its edits applied back.
    const remoteWalls: Array<number> = []
    let applied = 0
    for (const command of fleetCommands) {
      const startedAt = performance.now()
      const events: ReadonlyArray<FleetExecEvent> = Array.from(
        yield* Stream.runCollect(
          kernel.stream(fleetExec, {
            workerId: worker.id,
            binary: 'sh',
            args: ['-c', command],
            workspace: workspace.root,
            returnEdits: true,
            timeoutMs: flags.timeoutMs,
          }),
        ),
      )
      remoteWalls.push(performance.now() - startedAt)
      applied += events.reduce((total, event) => (event._tag === 'Applied' ? total + event.changed : total), 0)
      const exit = events.filter(event => event._tag === 'Exited').at(-1)
      const status = exit?._tag === 'Exited' ? exit.exitCode : null
      if (status !== 0) {
        const output = events.flatMap(event => (event._tag === 'Stdout' || event._tag === 'Stderr' ? [event.text] : [])).join('')
        failures.push({ command, status, output: output.trim().slice(-400) })
      }
    }
    const remoteWallMs = remoteWalls.reduce((total, value) => total + value, 0)
    const wire = yield* Ref.get(synced)
    yield* Fiber.interrupt(tally)
    const workerLoadAfter = yield* workerLoad
    const localAfter = yield* procFacts

    // 6. The edits came back: every command's file is here, with the size the padding file it measured actually has.
    const returned = yield* Effect.forEach(fleetCommands, (_, index) =>
      fs.readFileString(path.join(workspace.root, 'out', 'fleet', `cmd-${pad(index + 1)}.txt`)).pipe(Effect.option),
    )
    const verified = returned.filter((text, index) => {
      if (Option.isNone(text)) return false
      const [size] = text.value.trim().split(/\s+/)
      return Number(size) === workspace.sizes[index]
    }).length

    const result = {
      measuredAt: new Date().toISOString(),
      commit,
      node: host.nodeVersion ?? 'unknown',
      workspace: { bytes: workspace.bytes, files: workspace.files },
      snapshot: { bytes: snapshot.bytes, files: snapshot.manifest.length, hashMs: Math.round(snapshot.hashMs) },
      commands: fleetCommands.length,
      sameMachine: flags.worker === 'local',
      hosts: {
        local: { ...localBefore, loadAfter: localAfter.load },
        worker: {
          id: worker.id,
          on: flags.worker === 'local' ? 'this box (loopback)' : `enrolled at ${enrollment.url}`,
          cpus: worker.cpus,
          platform: worker.platform,
          slots: worker.slots,
          loadBefore: workerLoadBefore,
          loadAfter: workerLoadAfter,
        },
      },
      local: { wallMs: Math.round(localWallMs), p50Ms: rank(localWalls, 0.5), p95Ms: rank(localWalls, 0.95) },
      remote: {
        wallMs: Math.round(remoteWallMs),
        p50Ms: rank(remoteWalls, 0.5),
        p95Ms: rank(remoteWalls, 0.95),
        syncs: wire.syncs,
        blobs: wire.blobs,
        bytes: wire.bytes,
        applied,
      },
      edits: { returned: returned.filter(text => Option.isSome(text)).length, verified },
      failures,
    }

    if (!flags.json) {
      yield* Console.log(`cross-host bench, ${fleetCommands.length} commands over a ${Math.round(workspace.bytes / 1024 / 1024)} MB workspace`)
      yield* Console.log(`  commit ${commit.sha} (${commit.branch}${commit.dirty ? ', dirty' : ''}), node ${result.node}`)
      yield* Console.log(`  this box: ${localBefore.name}, ${localBefore.cpus} cpus ${localBefore.model}, load ${localBefore.load} → ${localAfter.load}`)
      yield* Console.log(
        `  worker: ${worker.id} on ${result.hosts.worker.on}, ${worker.platform}, ${worker.cpus} cpus, load ${workerLoadBefore} → ${workerLoadAfter}`,
      )
      yield* Console.log(
        `  snapshot: ${snapshot.manifest.length} files, ${Math.round(snapshot.bytes / 1024 / 1024)} MB, ${Math.round(snapshot.hashMs)} ms to hash`,
      )
      yield* Console.log(`  local  : ${result.local.wallMs} ms total, p50 ${result.local.p50Ms} ms, p95 ${result.local.p95Ms} ms`)
      yield* Console.log(
        `  worker : ${result.remote.wallMs} ms total, p50 ${result.remote.p50Ms} ms, p95 ${result.remote.p95Ms} ms, ${(wire.bytes / 1024 / 1024).toFixed(1)} MB over the wire in ${wire.syncs} syncs (${wire.blobs} blobs)`,
      )
      yield* Console.log(
        `  edits  : ${applied} files changed on the worker, ${result.edits.returned}/${fleetCommands.length} back here, ${verified} with the expected size`,
      )
      if (failures.length > 0) {
        yield* Console.log(`  FAILED : ${failures.length} of ${fleetCommands.length} commands`)
        for (const failure of failures) yield* Console.error(`  ${failure.command} → exit ${String(failure.status)}: ${failure.output}`)
      }
    }
    yield* Console.log(JSON.stringify(result))
    if (failures.length > 0) yield* host.setExitCode(1)
  }),
)

bench.pipe(Effect.provide(platformLayer), NodeRuntime.runMain)
