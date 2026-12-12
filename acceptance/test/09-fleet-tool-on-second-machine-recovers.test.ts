import { assert, describe, it } from '@effect/vitest'
import { Effect, Fiber, Path, Schema } from 'effect'
import { spawnLongRunning, succeeded } from './support/processes.ts'
import { buildCli, freePort, installation, mao, maoOk, platform } from './support/installation.ts'

/** Four test files that print their name; each takes ~300 ms in its own process, so a shard is in flight when its worker dies. */
const testFiles = ['a', 'b', 'c', 'd'].map(name => ({
  path: `${name}.test.mjs`,
  source: `await new Promise(resolve => setTimeout(resolve, 300))\nconsole.log('${name} passed')\n`,
}))

const RunOutput = Schema.Struct({
  placement: Schema.Struct({ chosen: Schema.String, reason: Schema.String }),
  results: Schema.Array(Schema.Struct({ path: Schema.String, exitCode: Schema.Number, ranOn: Schema.String })),
  rescheduledShards: Schema.Number,
  ranLocallyAfterLoss: Schema.Number,
})

const token = 'fleet-token-71c9'
const secret = { NOTRECODE_SECRET_FLEET: token }

/** The `mao worker join <url> --token <t>` line `mao fleet enroll` prints. */
const joinCommandOf = (stdout: string) => {
  const line = stdout
    .trim()
    .split('\n')
    .find(candidate => candidate.startsWith('mao worker join '))
  assert.isDefined(line, `fleet enroll printed a join command:\n${stdout}`)
  const [, , , url, , enrollmentToken] = (line ?? '').split(' ')
  assert.isDefined(url)
  assert.isDefined(enrollmentToken)
  return { url: url ?? '', token: enrollmentToken ?? '' }
}

describe('criterion 9: a tool runs on a second machine, and a disconnected worker is recovered from', () => {
  it.live(
    'a server installation with fleet.enabled plus two separate `mao worker join` processes: `mao tests run --remote` runs on them; SIGKILL mid-shard reschedules after the lease expires',
    () =>
      Effect.gen(function* () {
        const path = yield* Path.Path
        const cli = yield* buildCli
        const where = yield* installation()
        const workspace = path.join(where.root, 'workspace')
        yield* Effect.forEach(testFiles, file => where.writeText(path.join(workspace, file.path), file.source), { discard: true })

        // The coordinator lives in `mao serve`; heartbeat 50 ms vs lease 600 ms: only a dead worker misses 12 in a row.
        const port = yield* freePort
        yield* where.writeConfig({
          server: { host: '127.0.0.1', port, tokens: [{ token: 'secret:FLEET', participant: { id: 'alice', kind: 'human' } }] },
          fleet: { enabled: true, listen: { host: '127.0.0.1', port: 0 }, leaseTtlMs: 600, heartbeatMs: 50 },
        })
        const served = yield* spawnLongRunning('node', [cli, 'serve'], { cwd: where.project, env: { ...where.env, ...secret } })
        const url = yield* served.waitFor(/^http:\/\//)

        // What a person runs to hand the other machine a short-lived token.
        const enrolled = yield* maoOk(cli, where, ['fleet', 'enroll', '--remote-url', url], secret)
        const join = joinCommandOf(enrolled.stdout)

        const joinWorker = (workerId: string) =>
          spawnLongRunning(
            'node',
            [cli, 'worker', 'join', join.url, '--token', join.token, '--id', workerId, '--slots', '1', '--home', path.join(where.root, workerId)],
            { cwd: where.root, env: where.env },
          )
        const worker1 = yield* joinWorker('worker-1')
        const worker2 = yield* joinWorker('worker-2')
        yield* worker1.waitFor(/^joined /)
        yield* worker2.waitFor(/^joined /)

        const listed = yield* maoOk(cli, where, ['fleet', 'workers', '--remote-url', url], secret)
        assert.include(listed.stdout, 'worker-1')
        assert.include(listed.stdout, 'worker-2')

        // A tool on the second machine: `--remote` forces worker placement, so the snapshot ships and the files run there.
        // `--json`: `mao tests run` renders a line per file for a person; the object below is its --json answer.
        const runArgs = ['tests', 'run', ...testFiles.map(file => file.path), '--remote', '--workspace', workspace, '--remote-url', url, '--json']
        const first = yield* maoOk(cli, where, runArgs, secret)
        const firstRun = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(RunOutput))(first.stdout.trim())
        assert.strictEqual(firstRun.placement.chosen, 'remote')
        assert.deepStrictEqual(
          firstRun.results.map(result => [result.path, result.exitCode]),
          testFiles.map(file => [file.path, 0]),
        )
        assert.isTrue(
          firstRun.results.every(result => result.ranOn === 'worker-1' || result.ranOn === 'worker-2'),
          'every file ran on a worker',
        )
        assert.deepStrictEqual([...new Set(firstRun.results.map(result => result.ranOn))].sort(), ['worker-1', 'worker-2'], 'both OS processes took work')

        // Recovery: kill worker-1 while it runs a shard; its lease expires and worker-2 runs the shard again.
        // Status lines (`lease …`) go to stderr, so count both streams before waiting on the next one.
        const leasesSeen = (yield* worker1.stderr).split('\n').filter(line => line.startsWith('lease ')).length
        const running = yield* Effect.forkChild(mao(cli, where, runArgs, secret))
        yield* worker1.waitFor(/^lease /, leasesSeen + 1)
        yield* worker1.kill('SIGKILL')
        const second = yield* succeeded(yield* Fiber.join(running), 'mao tests run after the worker was killed')
        const secondRun = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(RunOutput))(second.stdout.trim())
        assert.isAtLeast(secondRun.rescheduledShards, 1, 'the lost shard was rescheduled')
        assert.strictEqual(secondRun.ranLocallyAfterLoss, 0, 'the surviving worker took the shard; nothing fell back here')
        assert.deepStrictEqual(
          secondRun.results.map(result => [result.path, result.exitCode, result.ranOn]).sort(),
          testFiles.map(file => [file.path, 0, 'worker-2']).sort(),
        )
        assert.deepStrictEqual([...new Set(secondRun.results.map(result => result.ranOn))], ['worker-2'], 'the surviving worker ran every file once')

        // The coordinator saw worker-1 leave and lists only the live worker.
        const stillLive = yield* maoOk(cli, where, ['fleet', 'workers', '--remote-url', url], secret)
        assert.include(stillLive.stdout, 'worker-2')
        assert.notInclude(stillLive.stdout, 'worker-1')
      }).pipe(Effect.scoped, Effect.provide(platform)),
    // Two worker OS processes, a server boot, a snapshot sync and one lease expiry (600 ms).
    30_000,
  )
})
