import { assert, describe, it } from '@effect/vitest'
import { sshComputePlugin } from '@maocode/compute-ssh'
import { fleetRun, fleetWorkers } from '@maocode/fleet'
import { Config, Effect, Schedule } from 'effect'
import { computeGet, computeRelease } from '../src/index.ts'
import { Shell } from '../src/shell.ts'
import { boot, platformLayer, scratch } from './harness.ts'
import { makeTestCoordinator } from '@maocode/fleet/testing'

/**
 * A real remote host over ssh (the user's Raspberry Pi or VPS): `fleet.run { placement: "remote", labels }` with no
 * worker connected provisions one there over ssh, the run reaches the cloned scratch payload, and the idle reaper
 * releases the machine and removes its directory on the host. The periodic check `compute/ssh-real`
 * (verification/src/checks/compute.ts, ledger CP2) probes the host, uploads a bundled worker under a unique attempt
 * root it also cleans up, and sets these variables; `pnpm test` never runs it.
 */
const settings = Config.all({
  enabled: Config.String('NOTRECODE_VERIFY_SSH').pipe(Config.withDefault('')),
  ssh: Config.String('NOTRECODE_SSH_PATH').pipe(Config.withDefault('/usr/bin/ssh')),
  target: Config.String('NOTRECODE_VERIFY_SSH_TARGET').pipe(Config.withDefault('')),
  /** The address the host reaches this machine at (what it sees in $SSH_CLIENT). */
  callbackHost: Config.String('NOTRECODE_VERIFY_SSH_CALLBACK_HOST').pipe(Config.withDefault('')),
  node: Config.String('NOTRECODE_VERIFY_SSH_NODE').pipe(Config.withDefault('')),
  worker: Config.String('NOTRECODE_VERIFY_SSH_WORKER').pipe(Config.withDefault('')),
  /** The run's own root on the host: the uploaded worker lives here and the machine directories nest inside it. */
  root: Config.String('NOTRECODE_VERIFY_SSH_ROOT').pipe(Config.withDefault('')),
})

/** The idle TTL and reap interval this proof uses: short enough to watch a release, long enough not to race the run. */
const idleTtlMs = 3_000
const idleCheckMs = 250

/** How long the proof waits for the idle reaper to release the machine, and how often it looks at the real state. */
const releaseWaitMs = 60_000
const releasePollMs = 200

describe('compute-ssh on a real host', () => {
  it.live(
    // The name is what plugins/compute-ssh/features.json cites as its system proof.
    'a worker started over ssh joins from the host, runs a command there and is removed on release',
    () =>
      Effect.gen(function* () {
        const env = yield* settings
        if (env.enabled !== '1') return
        const dir = yield* scratch
        const fleet = yield* makeTestCoordinator({ host: '0.0.0.0', leaseTtlMs: 10_000, heartbeatMs: 1_000 })
        // The coordinator listens on every interface; the host dials the address it reached us from.
        const coordinator = { ...fleet, url: fleet.url.replace('0.0.0.0', env.callbackHost) }
        // One root per attempt, and the machine directory nested inside it: the check removes exactly this root.
        const root = env.root === '' ? '.maocode-verify' : env.root
        const machines = `${root}/machines`
        const kernel = yield* boot({
          dir,
          coordinator,
          compute: {
            enrollTimeoutMs: 60_000,
            idleTtlMs,
            idleCheckMs,
            // On demand only: nothing is provisioned until a run demands a worker carrying the labels.
            onDemand: { enabled: true, provider: 'ssh', spec: { labels: ['remote'], idleTtlMs } },
          },
          adapters: [
            sshComputePlugin({
              sshPath: env.ssh,
              connectTimeoutSeconds: 10,
              hosts: [
                {
                  name: 'real',
                  target: env.target,
                  homeRoot: machines,
                  workerCommand: [env.node, env.worker, '--url', '{url}'],
                },
              ],
            }),
          ],
        })
        /** `test ! -e` on the host: the one assertion only the host itself can make about a directory it removed. */
        const absentOnHost = (machineId: string) =>
          Shell.run({
            command: env.ssh,
            args: [
              '-o',
              'BatchMode=yes',
              '-o',
              'ConnectTimeout=10',
              env.target,
              `test ! -e ${Shell.quote(`${machines}/${machineId}`)} && printf 'absent=%s\\n' ${Shell.quote(`${machines}/${machineId}`)}`,
            ],
            timeoutMs: 60_000,
            what: `ssh ${env.target}: check the machine directory is gone`,
            hint: `Look for ${machines}/${machineId} on ${env.target}; a directory left behind means the release did not clean up.`,
          })
        // Zero workers: the demand itself has to provision one, over ssh, on the host.
        assert.deepStrictEqual(yield* kernel.invoke(fleetWorkers, {}), [])
        const ran = yield* kernel.invoke(fleetRun, {
          command: 'IFS= read -r line < hello.txt; printf \'%s:%s\\n\' "$line" "$(uname -m)"',
          placement: 'remote',
          labels: ['remote'],
          workspace: dir.workspace,
        })
        assert.deepStrictEqual([ran.placement.chosen, ran.placement.reason], ['remote', 'provisioned-worker'])
        const machineId = ran.placement.workerId
        assert.isDefined(machineId)
        // The provisioned worker is the one that ran it, and the file it read is the workspace we cloned.
        assert.strictEqual(ran.result.ranOn, machineId)
        assert.match(ran.result.stdout, /^hello from the workspace:(aarch64|x86_64)\n$/u)
        const machine = yield* kernel.invoke(computeGet, { machineId })
        assert.deepStrictEqual([machine.state, machine.workerId], ['ready', machineId])
        // Printed so the periodic report records where it ran and that the host-side cleanup was checked.
        yield* Effect.log(`ssh-real ran on ${ran.result.ranOn}`)

        // The rest is watched on the real state: the idle reaper releases the machine, and only then can the host be
        // asked whether the directory is gone. A finalizer releases and removes the directory on any assertion failure.
        return yield* Effect.gen(function* () {
          const released = yield* kernel.invoke(computeGet, { machineId }).pipe(
            Effect.repeat({
              until: current => current.state === 'released',
              schedule: Schedule.spaced(`${releasePollMs} millis`),
              times: Math.ceil(releaseWaitMs / releasePollMs),
            }),
          )
          assert.strictEqual(released.state, 'released')
          assert.isFalse((yield* kernel.invoke(fleetWorkers, {})).some(worker => worker.id === machineId))
          const absence = yield* absentOnHost(machineId)
          assert.strictEqual(absence.exitCode, 0, `the host still holds ${machines}/${machineId}: ${absence.stderr}`)
          assert.strictEqual(absence.stdout.trim(), `absent=${machines}/${machineId}`)
          yield* Effect.log(`ssh-real cleaned up ${machines}/${machineId} (${absence.stdout.trim()})`)
        }).pipe(
          // A failed assertion still leaves the host clean: the release destroys the machine and its directory, and
          // releasing a machine that is already released is a no-op.
          Effect.onExit(() => kernel.invoke(computeRelease, { machineId, confirm: true }).pipe(Effect.ignore)),
        )
      }).pipe(Effect.scoped, Effect.provide(platformLayer)),
    // 300 s: an ssh round trip to create the directory, a Node boot on the host, a snapshot sync, an idle TTL and a
    // release that itself round-trips over ssh.
    300_000,
  )
})
