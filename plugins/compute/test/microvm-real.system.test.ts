import { assert, describe, it } from '@effect/vitest'
import { microvmComputePlugin, type MicrovmHost, microvmExposures, microvmProbe } from '@maocode/compute-microvm'
import { makeKernel } from '@maocode/kernel'
import { renderOutput } from '@maocode/runtime-contracts/render'
import { Config, Effect, FileSystem, Path } from 'effect'
import { platformLayer } from './harness.ts'

/**
 * The user's own hosts, probed read-only by the microvm provider over ssh: `uname`, `test` and `command -v` (plus
 * `docker info` only when runsc exists and `sudo -n true` only when firecracker and KVM do). Nothing is installed or
 * started. The periodic check `compute/microvm-real` (verification/src/checks/microvm.ts) sets these variables;
 * `pnpm test` never runs it. `NOTRECODE_VERIFY_MICROVM_HOSTS` is `name=user@host,…`.
 */
const settings = Config.all({
  enabled: Config.String('NOTRECODE_VERIFY_MICROVM').pipe(Config.withDefault('')),
  ssh: Config.String('NOTRECODE_SSH_PATH').pipe(Config.withDefault('/usr/bin/ssh')),
  hosts: Config.String('NOTRECODE_VERIFY_MICROVM_HOSTS').pipe(Config.withDefault('')),
  record: Config.String('NOTRECODE_SCREENSHOTS').pipe(Config.withDefault('')),
})

const parseHosts = (value: string): ReadonlyArray<MicrovmHost> =>
  value
    .split(',')
    .map(entry => entry.trim())
    .filter(entry => entry.includes('='))
    .map(entry => ({ name: entry.slice(0, entry.indexOf('=')), target: entry.slice(entry.indexOf('=') + 1) }))

describe('microvm provider on real hosts', () => {
  it.live(
    'probes each host read-only and reports the isolation provisioning would choose there',
    () =>
      Effect.gen(function* () {
        const env = yield* settings
        if (env.enabled !== '1') return
        const hosts = parseHosts(env.hosts)
        assert.isAbove(hosts.length, 0, 'NOTRECODE_VERIFY_MICROVM_HOSTS names at least one name=user@host')
        const kernel = yield* makeKernel([microvmComputePlugin({ sshPath: env.ssh, connectTimeoutSeconds: 5, hosts })])
        const probed = yield* kernel.invoke(microvmProbe, {})
        for (const entry of probed)
          yield* Effect.logInfo(
            `microvm-real ${entry.host}: reachable=${entry.reachable} os=${entry.os ?? '-'} arch=${entry.arch ?? '-'} kvm=${entry.kvm} engine=${entry.engine ?? 'refuse'} isolation=${entry.isolation === null ? '-' : entry.isolation.via} fork=${entry.canFork} microvm-needs=${entry.engines
              .filter(report => report.engine === 'firecracker' || report.engine === 'smolvm' || report.engine === 'microsandbox')
              .map(report => `${report.engine}: ${report.usable ? 'ok' : report.missing.join(', ')}`)
              .join(' | ')}`,
          )
        assert.strictEqual(probed.length, hosts.length)
        for (const entry of probed.filter(candidate => candidate.reachable)) assert.isTrue(entry.isolation !== null || entry.refusal !== null)

        const spec = microvmExposures[0]?._tag === 'Tool' ? microvmExposures[0].render : undefined
        if (env.record !== '1' || spec === undefined) return
        const lines = (renderOutput({ spec, output: probed, input: {} })?.lines ?? []).map(line => line.text)
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        yield* fs.writeFileString(
          path.resolve(import.meta.dirname, '..', '..', '..', 'apps', 'cli', 'artifacts', 'compute-microvm-probe-real.txt'),
          `$ mao compute microvm probe\n${lines.join('\n')}\n`,
        )
      }).pipe(Effect.scoped, Effect.provide(platformLayer)),
    // 60 s: one ssh round trip per host, ConnectTimeout 5 s, over a LAN or a tailnet.
    60_000,
  )
})
