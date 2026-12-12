import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Shell } from '@maocode/compute/shell'
import { Effect, FileSystem, Path } from 'effect'
import { ChildProcess } from 'effect/process'

/**
 * `guest/maocode-guest-init.sh` outside a VM: a fake `curl` serves the MMDS document from files, a fake `mao` reports
 * each start and stop through a FIFO, a fake `ip` logs its arguments. A new document (what the host PUTs into a VM
 * restored from a snapshot) must stop the inherited worker, move eth0 and start a worker with the new token.
 */
describe('guest init', () => {
  it.live(
    'starts the worker from MMDS, and on a new document stops it, moves eth0 and starts the new machine’s worker',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-guest-init-' })
        const bin = path.join(dir, 'bin')
        const doc = path.join(dir, 'doc')
        const events = path.join(dir, 'events')
        const ipLog = path.join(dir, 'ip.log')
        yield* fs.makeDirectory(bin)
        yield* fs.makeDirectory(doc)
        const made = yield* Shell.run({ command: '/usr/bin/mkfifo', args: [events], timeoutMs: 10_000, what: 'mkfifo', hint: 'needs /usr/bin/mkfifo' })
        yield* Shell.requireSuccess(made, 'mkfifo', 'needs /usr/bin/mkfifo')
        const tool = (name: string, body: string) =>
          Effect.andThen(fs.writeFileString(path.join(bin, name), `#!/bin/sh\n${body}\n`), fs.chmod(path.join(bin, name), 0o755))
        // `curl … -X PUT …/latest/api/token` opens a session; `curl … …/maocode/<key>` prints doc/<key> (404 when absent).
        yield* tool(
          'curl',
          [
            `url=''; for arg; do case "$arg" in http*) url=$arg;; esac; done`,
            'case "$url" in',
            '  */latest/api/token) printf session;;',
            `  */maocode/*) key=\${url##*/}; if [ -f '${doc}'/"$key" ]; then cat '${doc}'/"$key"; else exit 22; fi;;`,
            '  *) exit 22;;',
            'esac',
          ].join('\n'),
        )
        yield* tool(
          'mao',
          [
            'id=$5',
            `printf '%s\\n' "$$" > ${dir}/pid-"$id"`,
            `printf 'start %s %s\\n' "$NOTRECODE_ENROLLMENT_TOKEN" "$*" > ${events}`,
            // Same pid: killing the worker kills this sleep, nothing is left behind.
            'exec /bin/sleep 600',
          ].join('\n'),
        )
        yield* tool('ip', `printf '%s\\n' "$*" >> ${ipLog}`)
        const publish = (values: Readonly<Record<string, string>>) =>
          Effect.gen(function* () {
            for (const [key, value] of Object.entries(values)) if (key !== 'token') yield* fs.writeFileString(path.join(doc, key), value)
            // The token last, by rename: the init reacts to a new token and must then see the rest of the new document.
            yield* fs.writeFileString(path.join(doc, 'token.next'), values['token'] ?? '')
            yield* fs.rename(path.join(doc, 'token.next'), path.join(doc, 'token'))
          })
        const nextEvent = fs.readFileString(events).pipe(Effect.map(text => text.trim()))

        yield* publish({ machineId: 'm1', coordinatorUrl: 'ws://172.30.0.1:4000', slots: '1', tools: 'node', labels: 'gpu', network: '', token: 'tok1' })
        const init = path.resolve(import.meta.dirname, '..', 'guest', 'maocode-guest-init.sh')
        yield* ChildProcess.make('/bin/sh', [init], {
          env: { NOTRECODE_GUEST_PATH: bin, NOTRECODE_MMDS_URL: 'http://mmds', NOTRECODE_MMDS_POLL_SECONDS: '0.05' },
          extendEnv: true,
          stdin: 'ignore',
          stdout: 'inherit',
          stderr: 'inherit',
        })
        assert.strictEqual(
          yield* nextEvent,
          'start tok1 worker join ws://172.30.0.1:4000 --id m1 --home /tmp/maocode-worker --slots 1 --tools node --labels gpu',
        )

        yield* publish({
          machineId: 'm2',
          coordinatorUrl: 'ws://172.30.0.1:4001',
          slots: '2',
          tools: 'node',
          labels: '',
          network: '172.30.7.2/24 172.30.7.1',
          token: 'tok2',
        })
        assert.strictEqual(yield* nextEvent, 'start tok2 worker join ws://172.30.0.1:4001 --id m2 --home /tmp/maocode-worker --slots 2 --tools node')
        // The inherited worker was killed before the new one started.
        const inherited = (yield* fs.readFileString(path.join(dir, 'pid-m1'))).trim()
        const alive = yield* Shell.run({ command: '/bin/kill', args: ['-0', inherited], timeoutMs: 10_000, what: 'kill -0', hint: 'none' })
        assert.notStrictEqual(alive.exitCode, 0)
        const ip = yield* fs.readFileString(ipLog)
        assert.include(
          ip,
          'neigh flush dev eth0\naddr flush dev eth0\naddr add 172.30.7.2/24 dev eth0\nroute add default via 172.30.7.1 dev eth0\nroute add 169.254.169.254 dev eth0',
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // 20 s: a shell polling a fake MMDS every 50 ms and two fake worker starts, on a heavily loaded machine.
    20_000,
  )
})
