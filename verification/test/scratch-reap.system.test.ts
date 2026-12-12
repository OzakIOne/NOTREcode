import * as NodeServices from '@effect/platform-node/NodeServices'
import { describe, expect, it } from '@effect/vitest'
import { Host } from '@maocode/host'
import { makeOwners } from '@maocode/leftovers'
import { Clock, Effect, FileSystem, Path, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { Scratch } from '../src/scratch/instance.ts'

/**
 * The incident: a helper started a scratch instance, crashed before `down`, and its server lived on (and answered the
 * owner's Discord messages). `gc` must find an instance whose owner is gone or whose lease expired and take down exactly
 * its recorded process group. Owner and dev entry are real child processes; the dev stand-in carries the dev entry's
 * command line, because a teardown signals only a leader it can prove is that scratch's dev entry.
 */
const idle = 'setInterval(() => {}, 1000)'

const spawnIdle = (args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const host = yield* Host
    return yield* spawner.spawn(
      ChildProcess.make(host.execPath, ['-e', idle, ...args], { detached: true, stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' }),
    )
  })

/** A scratch instance under `tmp` as `up` leaves it: state, lease, ownership row, an owner and a dev process group. */
const instance = (options: { readonly tmp: string; readonly ledger: string; readonly leaseAgeMs: number }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const layout = yield* Scratch.layout
    const dir = yield* fs.makeTempDirectory({ directory: options.tmp, prefix: 'maocode-verify-' })
    const home = path.join(dir, 'home')
    yield* fs.makeDirectory(home, { recursive: true })
    const owner = yield* spawnIdle(['maocode-test-owner'])
    const dev = yield* spawnIdle([layout.dev, '--port', '0', '--home', home])
    const ownerPid = Number(owner.pid)
    const devPid = Number(dev.pid)
    const recorded = yield* Scratch.ownerOf({ explicit: ownerPid })
    const now = yield* Clock.currentTimeMillis
    const state = {
      dir,
      home,
      project: dir,
      user: dir,
      scriptFile: dir,
      log: dir,
      evidence: dir,
      url: 'http://127.0.0.1:1',
      wsUrl: 'ws://127.0.0.1:1',
      devPid,
      startedAt: new Date(now).toISOString(),
      owner: recorded,
      leaseMs: 60_000,
    }
    yield* fs.writeFileString(path.join(dir, 'state.json'), JSON.stringify(state))
    yield* Scratch.renew({ dir, now: now - options.leaseAgeMs })
    yield* Scratch.recordOwnership({ dir, devPid, home: options.ledger })
    return { dir, owner, ownerPid, devPid }
  })

const runGc = (options: { readonly tmp: string; readonly ledger: string }) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const host = yield* Host
    const main = path.resolve(import.meta.dirname, '..', 'src', 'scratch', 'main.ts')
    const handle = yield* spawner.spawn(
      ChildProcess.make(host.execPath, [main, 'gc', '--tmp', options.tmp], {
        env: { NOTRECODE_HOME: options.ledger, NO_COLOR: '1', CI: '1' },
        extendEnv: true,
        stdin: 'ignore',
      }),
    )
    const [code, stdout, stderr] = yield* Effect.all(
      [handle.exitCode, Stream.mkString(Stream.decodeText(handle.stdout)), Stream.mkString(Stream.decodeText(handle.stderr))],
      { concurrency: 3 },
    )
    return { code: Number(code), stdout, stderr }
  }).pipe(Effect.scoped)

const fixture = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.realPath(yield* fs.makeTempDirectory({ prefix: 'maocode-reap-test-' }))
  yield* Effect.addFinalizer(() => fs.remove(root, { recursive: true }).pipe(Effect.ignore))
  const tmp = path.join(root, 'tmp')
  yield* fs.makeDirectory(tmp)
  return { tmp, ledger: path.join(root, 'installation') }
})

describe('scratch gc', () => {
  it.live(
    'keeps a live owner’s instance, then reaps it once the owner process is gone',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const host = yield* Host
        const { tmp, ledger } = yield* fixture
        const { dir, owner, ownerPid, devPid } = yield* instance({ tmp, ledger, leaseAgeMs: 0 })

        const kept = yield* runGc({ tmp, ledger })
        expect(kept.code, kept.stderr).toBe(0)
        expect(kept.stdout).toContain('nothing to reap')
        expect(yield* host.isGroupAlive(devPid)).toBe(true)

        // The helper crashes: only its own pid is killed, exactly.
        yield* host.signalGroup({ pid: ownerPid, signal: 'SIGKILL' })
        yield* owner.exitCode.pipe(Effect.ignore)

        const reaped = yield* runGc({ tmp, ledger })
        expect(reaped.code, reaped.stderr).toBe(0)
        expect(reaped.stdout).toContain(`reaped ${dir}`)
        expect(reaped.stdout).toContain(`owner ${ownerPid}`)
        expect(reaped.stdout).toContain(`process group ${devPid}`)
        expect(yield* host.isGroupAlive(devPid)).toBe(false)
        expect(yield* fs.exists(dir)).toBe(false)
        expect(yield* makeOwners({ fs, path, home: ledger }).list).toEqual([])
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // Justified: an owner, a dev stand-in and two scratch CLI processes on a loaded machine.
    60_000,
  )

  it.live(
    'reaps an instance whose lease expired though its owner still runs, and stops nothing else',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const host = yield* Host
        const { tmp, ledger } = yield* fixture
        const stale = yield* instance({ tmp, ledger, leaseAgeMs: 120_000 })
        const fresh = yield* instance({ tmp, ledger, leaseAgeMs: 0 })

        const result = yield* runGc({ tmp, ledger })
        expect(result.code, result.stderr).toBe(0)
        expect(result.stdout).toContain(`reaped ${stale.dir}`)
        expect(result.stdout).toContain('lease expired')
        expect(result.stdout).not.toContain(fresh.dir)
        expect(yield* host.isGroupAlive(stale.devPid)).toBe(false)
        expect(yield* fs.exists(stale.dir)).toBe(false)
        expect(yield* host.isGroupAlive(fresh.devPid)).toBe(true)
        expect(yield* host.isAlive(stale.ownerPid)).toBe(true)
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  )
})
