import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { ChildProcess } from 'effect/process'
import { type ShellRunResult, shellRun } from '../src/contracts.ts'
import { workspace } from './harness.ts'

/**
 * The cgroup memory cap: a command that allocates past `sandbox.memoryCgroupMb` is killed by the OOM killer of its own
 * systemd scope, and the output names the setting that raises it. Real bubblewrap inside a real `systemd-run --user`
 * scope, and a real 256 MB allocation the kernel has to charge: nothing here is simulated. The cap cannot be proven
 * without a reachable user manager, so that case is asserted rather than skipped; a container that has none sets
 * `NOTRECODE_TEST_NO_USER_MANAGER=1`, the way CI declares `NOTRECODE_TEST_NETWORK_SANDBOX=refused`.
 */
const spawns = (count: number) => 20_000 + count * 4_000

const megabyte = 1_024 * 1_024

/** The paths `sandbox.ts` probes, then whatever `PATH` holds: a bubblewrap unpacked elsewhere still proves the cap. */
const which = (name: string, candidates: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const exists = (path: string) => fs.exists(path).pipe(Effect.orElseSucceed(() => false))
    const directories = (globalThis.process.env.PATH ?? '').split(':').filter(directory => directory !== '')
    for (const candidate of [...candidates, ...directories.map(directory => `${directory}/${name}`)]) {
      if (yield* exists(candidate)) return candidate
    }
    return undefined
  }).pipe(
    Effect.provide(NodeServices.layer),
    Effect.orElseSucceed((): string | undefined => undefined),
  )

const bwrap = await Effect.runPromise(which('bwrap', ['/usr/bin/bwrap', '/bin/bwrap', '/run/current-system/sw/bin/bwrap']))
const systemdRun = await Effect.runPromise(which('systemd-run', ['/usr/bin/systemd-run', '/bin/systemd-run', '/run/current-system/sw/bin/systemd-run']))

/** Whether `systemd-run --user` reaches a manager at all: the one preflight the cap itself cannot do without, once. */
const reachesUserManager =
  systemdRun !== undefined &&
  (await Effect.runPromise(
    Effect.gen(function* () {
      const handle = yield* ChildProcess.make(systemdRun, ['--user', '--scope', 'true'], { stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' })
      return Number(yield* handle.exitCode) === 0
    }).pipe(
      Effect.scoped,
      Effect.provide(NodeServices.layer),
      Effect.orElseSucceed(() => false),
    ),
  ))

/** A container that has no user manager says so once, here, instead of failing every cap case below. */
const declaresNoManager = globalThis.process.env.NOTRECODE_TEST_NO_USER_MANAGER === '1'

/** Both binaries exist, so the cap has something to run; a machine without them has no mechanism to prove. */
const capRunnable = bwrap !== undefined && systemdRun !== undefined && (reachesUserManager || declaresNoManager)

/**
 * A 256 MB buffer the process fills, so the kernel charges real pages to the scope: `Buffer.alloc` alone would reserve
 * address space the cgroup never sees.
 */
const allocate = (bytes: number) => `node -e "process.stdout.write(String(Buffer.alloc(${bytes}, 7).length))"`

/** The sandbox options every cap case shares: the bubblewrap this box has, wherever it lives. */
const capOptions = (memoryCgroupMb: number) => {
  if (bwrap === undefined) throw new Error('no bubblewrap on this box: the cases that need one skip before they call this')
  return { mode: 'enforce' as const, memoryCgroupMb, bwrap }
}

/** The one variant these tests read: a command that ran to completion, not a background job. */
const output = (result: ShellRunResult) => {
  if (result._tag !== 'Completed') throw new Error('expected the command to finish, got a background job')
  return result
}

/**
 * A workspace root under `/var/tmp`: the sandbox mounts a private `/tmp`, so a `/tmp` root would simply not exist
 * inside it. Fresh per case, so two cases never share one.
 */
const roots = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'shell-cgroup-', directory: '/var/tmp' })
  return { fs, path, root }
})

describe.skipIf(globalThis.process.platform !== 'linux')('shell.run under a cgroup memory cap', () => {
  it.live(
    'this box reaches a systemd user manager, which a cgroup cap needs before it runs anything',
    () =>
      Effect.sync(() => {
        assert.isDefined(systemdRun, 'no `systemd-run` on this Linux box: install systemd (or its `systemd-run` package) so the cap has a mechanism')
        assert.isTrue(
          reachesUserManager,
          `\`${systemdRun} --user --scope true\` failed: no user manager is reachable, so no cgroup cap can be proven here. Start one (log in, or \`systemctl --user start dbus\`), or declare this machine has none with NOTRECODE_TEST_NO_USER_MANAGER=1`,
        )
      }),
    spawns(1),
  )

  it.live.skipIf(!capRunnable)(
    'a 64 MB cap kills a 256 MB allocation, and the output names the setting that raises it',
    () =>
      Effect.gen(function* () {
        const context = yield* roots
        const bound = yield* workspace({ root: context.root, tools: { sandbox: capOptions(64) } })
        const killed = output(yield* bound.kernel.invoke(shellRun, { command: allocate(256 * megabyte) }))
        assert.notStrictEqual(killed.exitCode, 0, 'the command was stopped, not completed')
        assert.include(killed.stderr, 'killed: memory cap 64 MB')
        assert.include(killed.stderr, 'tools.sandbox')
        assert.notInclude(killed.stdout, String(256 * megabyte))
      }).pipe(Effect.provide(NodeServices.layer)),
    spawns(1),
  )

  it.live.skipIf(!capRunnable)(
    'a 512 MB cap lets the same 256 MB allocation finish, and the scope prints nothing of its own',
    () =>
      Effect.gen(function* () {
        const context = yield* roots
        const bound = yield* workspace({ root: context.root, tools: { sandbox: capOptions(512) } })
        const finished = output(yield* bound.kernel.invoke(shellRun, { command: allocate(256 * megabyte) }))
        assert.strictEqual(finished.exitCode, 0)
        assert.strictEqual(finished.stdout, String(256 * megabyte))
        assert.notInclude(finished.stderr, 'Running as unit')
      }).pipe(Effect.provide(NodeServices.layer)),
    spawns(1),
  )

  it.live.skipIf(!capRunnable)(
    'with no user manager reachable the call refuses and names the address-space fallback, instead of running uncapped',
    () =>
      Effect.gen(function* () {
        const context = yield* roots
        const marker = context.path.join(context.root, 'ran.txt')
        const bound = yield* workspace({
          root: context.root,
          tools: {
            sandbox: capOptions(64),
            // The environment the child starts from: no `XDG_RUNTIME_DIR`, so `systemd-run --user` finds no manager.
            shell: { environment: { PATH: '/usr/bin:/bin', HOME: context.root } },
          },
        })
        const error = yield* Effect.flip(bound.kernel.invoke(shellRun, { command: `printf ran > ${marker}` }))
        assert.strictEqual(error._tag, 'ShellFailure')
        if (error._tag !== 'ShellFailure') return
        assert.include(error.message, 'memoryCgroupMb')
        assert.include(error.hint, 'memoryMb')
        assert.isFalse(yield* context.fs.exists(marker), 'the command never ran uncapped')
      }).pipe(Effect.provide(NodeServices.layer)),
    spawns(1),
  )
})
