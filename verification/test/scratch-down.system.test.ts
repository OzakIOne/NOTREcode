import * as NodeServices from '@effect/platform-node/NodeServices'
import { describe, expect, it } from '@effect/vitest'
import { Host } from '@maocode/host'
import { makeOwners } from '@maocode/leftovers'
import { Effect, FileSystem, Path, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { Scratch } from '../src/scratch/instance.ts'

/**
 * `down` as an agent runs it, through `bash -c "… down --dir <dir>"` (whose own command line names the dir), on an
 * instance stood in by an idle detached Node process: no Vite or Chromium is needed to prove the leftover scan.
 *
 * The stand-in carries the real dev entry's command line, because `down` proves the recorded leader is still this
 * scratch's dev entry before it signals anything.
 */
const idle = 'setInterval(() => {}, 1000)'

const instance = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const host = yield* Host
  const layout = yield* Scratch.layout
  const root = yield* fs.realPath(yield* fs.makeTempDirectory({ prefix: 'maocode-verify-test-' }))
  yield* Effect.addFinalizer(() => fs.remove(root, { recursive: true }).pipe(Effect.ignore))
  const dir = path.join(root, 'scratch')
  const home = path.join(dir, 'home')
  // Outside the scratch dir: a retained retry state is only provable if the ledger row survives it.
  const ledger = path.join(root, 'installation')
  yield* fs.makeDirectory(home, { recursive: true })
  const spawnIdle = spawner.spawn(
    ChildProcess.make(host.execPath, ['-e', idle, layout.dev, '--port', '0', '--home', home], {
      detached: true,
      stdin: 'ignore',
      stdout: 'ignore',
      stderr: 'ignore',
    }),
  )
  const dev = yield* spawnIdle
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
    devPid: Number(dev.pid),
    startedAt: '',
  }
  yield* fs.writeFileString(path.join(dir, 'state.json'), JSON.stringify(state))
  return { root, dir, ledger, spawnIdle, devPid: state.devPid }
})

/** The scratch CLI as the harness runs it, on a temporary installation ledger instead of the user's. */
const runScratch = (options: { readonly args: ReadonlyArray<string>; readonly ledger: string }) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const host = yield* Host
    const main = path.resolve(import.meta.dirname, '..', 'src', 'scratch', 'main.ts')
    const handle = yield* spawner.spawn(
      ChildProcess.make(host.execPath, [main, ...options.args], {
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

/** `down` through a shell whose own command line names the dir, which the leftover scan has to see past. */
const downThroughBash = (options: { readonly dir: string; readonly ledger: string }) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const host = yield* Host
    const main = path.resolve(import.meta.dirname, '..', 'src', 'scratch', 'main.ts')
    const handle = yield* spawner.spawn(
      ChildProcess.make('bash', ['-c', `"${host.execPath}" "${main}" down --dir "${options.dir}"`], {
        env: { NOTRECODE_HOME: options.ledger, NO_COLOR: '1', CI: '1' },
        extendEnv: true,
        stdin: 'ignore',
      }),
    )
    const [code, stdout, stderr] = yield* Effect.all(
      [handle.exitCode, Stream.mkString(Stream.decodeText(handle.stdout)), Stream.mkString(Stream.decodeText(handle.stderr))],
      {
        concurrency: 3,
      },
    )
    return { code: Number(code), stdout, stderr }
  }).pipe(Effect.scoped)

describe('scratch down', () => {
  it.effect(
    'reports 0 processes when the instance stopped, though its own bash -c names the dir',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const { dir, ledger } = yield* instance
        const result = yield* downThroughBash({ dir, ledger })
        expect(result.stderr).toBe('')
        expect(result.code).toBe(0)
        expect(result.stdout).toContain('0 processes name it')
        expect(yield* fs.exists(dir)).toBe(false)
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // Justified: two Node processes and a bash on a loaded machine.
    30_000,
  )

  it.effect(
    'refuses on a survivor, keeps the retry state, and takes it down on the second run',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const host = yield* Host
        const { dir, ledger, spawnIdle, devPid } = yield* instance
        yield* Scratch.recordOwnership({ dir, devPid, home: ledger })
        const owners = makeOwners({ fs, path, home: ledger })
        // Its own process group, so signalling the instance's group does not reach it: a genuine leftover.
        const planted = yield* spawnIdle
        const pid = Number(planted.pid)
        const first = yield* downThroughBash({ dir, ledger })
        expect(first.code).toBe(1)
        expect(first.stderr).toContain('teardown left 1 process(es)')
        expect(first.stderr).toContain(`${pid} `)
        expect(first.stderr).toContain(`down --dir ${dir}`)
        // A refused teardown is retryable: the state it needs and the ledger row that names it both stay.
        expect(yield* fs.exists(path.join(dir, 'state.json'))).toBe(true)
        expect((yield* owners.list).map(record => record.id)).toEqual([Scratch.scratchOwnershipId(dir)])
        // End only the fixture child, by its exact pid: nothing else is signalled, by pattern or by scan.
        yield* host.signalGroup({ pid, signal: 'SIGKILL' })
        yield* planted.exitCode.pipe(Effect.ignore)
        expect(yield* host.isAlive(pid)).toBe(false)
        const second = yield* downThroughBash({ dir, ledger })
        expect(second.code, second.stderr).toBe(0)
        expect(second.stdout).toContain('0 processes name it')
        expect(yield* fs.exists(dir)).toBe(false)
        expect(yield* owners.list).toEqual([])
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // Justified: as above, plus the planted process and two teardowns.
    60_000,
  )

  it.effect(
    'a start whose ownership record cannot be written stops the process it spawned and leaves no instance',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const host = yield* Host
        const root = yield* fs.realPath(yield* fs.makeTempDirectory({ prefix: 'maocode-verify-start-' }))
        yield* Effect.addFinalizer(() => fs.remove(root, { recursive: true }).pipe(Effect.ignore))
        const evidence = path.join(root, 'evidence')
        // Not a directory: an installation ledger that cannot be created, so publication fails after READY.
        const ledger = path.join(root, 'installation')
        yield* fs.writeFileString(ledger, 'not a ledger home\n')
        const result = yield* runScratch({ args: ['up', '--evidence', evidence], ledger })
        expect(result.code, result.stderr).toBe(1)
        // No success receipt: `up` printed no state, so nothing points at a half-made instance.
        expect(result.stdout).not.toContain('"devPid"')
        expect(result.stderr).toContain('ownership ledger')
        // The exact spawned handle: named by the failure, and gone along with the directory it ran in.
        const rolledBack = /process group (\d+) stopped, (\S+) removed/u.exec(result.stderr)
        expect(rolledBack).not.toBeNull()
        const pid = Number(rolledBack?.[1] ?? -1)
        const dir = rolledBack?.[2] ?? ''
        expect(pid).toBeGreaterThan(0)
        expect(dir).toContain('maocode-verify-')
        expect(yield* host.isAlive(pid)).toBe(false)
        expect(yield* host.isGroupAlive(pid)).toBe(false)
        expect(yield* fs.exists(dir)).toBe(false)
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // Justified: a real Vite cold start (READY), then the refused publication and its rollback.
    180_000,
  )
})
