import { assert, describe, it } from '@effect/vitest'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { contribute, definePlugin, makeKernel } from '@maocode/kernel'
import { Effect, FileSystem, Path } from 'effect'
import { type Process, processesCount, processesList, processesShutdown, processesStart } from '../src/contracts.ts'
import { processesPlugin } from '../src/index.ts'
import { readLogFrom, readLogTail } from '../src/log.ts'
import { portEnvironment } from '../src/supervisor/client.ts'
import { decideRestart } from '../src/supervisor/session.ts'
import { installation, kernelWith } from './harness.ts'

const restart = (policy: 'never' | 'on-failure' | 'always', maxRestarts = 3) => ({ policy, maxRestarts })

describe('restart policy', () => {
  it('restarts a clean exit only under `always`, and a nonzero exit under both retrying policies', () => {
    assert.deepStrictEqual(decideRestart({ restart: restart('always'), exitCode: 0, restarts: 0, gaveUpNote: 'gave up' }), { _tag: 'Restart' })
    assert.deepStrictEqual(decideRestart({ restart: restart('on-failure'), exitCode: 0, restarts: 0, gaveUpNote: 'gave up' }), {
      _tag: 'Finish',
      status: 'exited',
      note: 'Exited with code 0.',
    })
    assert.deepStrictEqual(decideRestart({ restart: restart('on-failure'), exitCode: 1, restarts: 0, gaveUpNote: 'gave up' }), { _tag: 'Restart' })
    assert.deepStrictEqual(decideRestart({ restart: restart('never'), exitCode: 1, restarts: 0, gaveUpNote: 'gave up' }), {
      _tag: 'Finish',
      status: 'failed',
      note: 'Exited with code 1.',
    })
  })

  it('stops restarting at maxRestarts, and `never` reports the exit code', () => {
    assert.deepStrictEqual(decideRestart({ restart: restart('always', 2), exitCode: 1, restarts: 2, gaveUpNote: 'gave up' }), {
      _tag: 'Finish',
      status: 'failed',
      note: 'gave up',
    })
    assert.deepStrictEqual(decideRestart({ restart: restart('never'), exitCode: 3, restarts: 0, gaveUpNote: 'gave up' }), {
      _tag: 'Finish',
      status: 'failed',
      note: 'Exited with code 3.',
    })
    assert.deepStrictEqual(decideRestart({ restart: restart('on-failure'), exitCode: 0, restarts: 0, gaveUpNote: 'gave up' }), {
      _tag: 'Finish',
      status: 'exited',
      note: 'Exited with code 0.',
    })
    assert.deepStrictEqual(decideRestart({ restart: restart('never'), exitCode: null, restarts: 0, gaveUpNote: 'gave up' }), {
      _tag: 'Finish',
      status: 'failed',
      note: 'Ended by a signal.',
    })
  })
})

describe('port environment', () => {
  it('exports one upper-case variable per named port, and leaves other environment alone', () => {
    assert.deepStrictEqual(portEnvironment({ app: 3000, apiServer: 4100 }), { NOTRECODE_PORT_APP: '3000', NOTRECODE_PORT_APISERVER: '4100' })
    assert.deepStrictEqual(portEnvironment({}), {})
  })
})

describe('log reading', () => {
  it.live('reads a bounded tail from the end, keeps whole lines, and reports the cursor and truncation', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const directory = yield* fs.makeTempDirectoryScoped()
      const file = path.join(directory, 'log.txt')
      yield* fs.writeFileString(file, 'one\ntwo\nthree\nfour\n')
      assert.deepStrictEqual(yield* readLogTail(fs, file, 2), { text: 'three\nfour\n', cursor: 19, truncated: true })
      assert.deepStrictEqual(yield* readLogTail(fs, file, 10), { text: 'one\ntwo\nthree\nfour\n', cursor: 19, truncated: false })
      // A missing log (a record whose first spawn never wrote one) reads as empty, not as an error.
      assert.deepStrictEqual(yield* readLogTail(fs, path.join(directory, 'missing.log'), 5), { text: '', cursor: 0, truncated: false })
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.live('reads only what was appended after a cursor, and restarts when the cursor is past the end', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const directory = yield* fs.makeTempDirectoryScoped()
      const file = path.join(directory, 'log.txt')
      yield* fs.writeFileString(file, 'one\n')
      assert.deepStrictEqual(yield* readLogFrom(fs, file, 0), { text: 'one\n', cursor: 4 })
      assert.isUndefined(yield* readLogFrom(fs, file, 4))
      yield* fs.writeFileString(file, 'two\n', { flag: 'a' })
      assert.deepStrictEqual(yield* readLogFrom(fs, file, 4), { text: 'two\n', cursor: 8 })
      assert.deepStrictEqual(yield* readLogFrom(fs, file, 99), { text: 'one\ntwo\n', cursor: 8 })
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})

describe('contract boundaries', () => {
  it.live(
    'rejects invalid input and a shutdown without confirm before any supervisor is started',
    () =>
      Effect.gen(function* () {
        const { home, path } = yield* installation
        const kernel = yield* kernelWith(home)
        assert.strictEqual((yield* Effect.flip(kernel.invokeEncoded('processes.start', { name: 'x' })))._tag, 'InvalidInput')
        assert.strictEqual((yield* Effect.flip(kernel.invokeEncoded('processes.stop', { name: '' })))._tag, 'InvalidInput')
        assert.strictEqual((yield* Effect.flip(kernel.invokeEncoded(processesShutdown.id, { confirm: false })))._tag, 'InvalidInput')
        // A start with a cwd that does not exist fails from the plugin, so no supervisor was spawned for it.
        const missing = yield* Effect.flip(kernel.invoke(processesStart, { name: 'bad', command: 'true', cwd: path.join(home, 'nope') }))
        assert.strictEqual(missing._tag, 'ProcessStartFailed')
        assert.isFalse(yield* (yield* FileSystem.FileSystem).exists(path.join(home, 'processes', 'supervisor.json')))
      }).pipe(Effect.provide(NodeServices.layer)),
    10_000,
  )
})

describe('processes.count', () => {
  const record = (name: string, status: Process['status']): Process => ({
    name,
    command: 'true',
    cwd: '/',
    thread: null,
    env: {},
    ports: {},
    restart: { policy: 'never', maxRestarts: 3 },
    status,
    pid: null,
    exitCode: null,
    restarts: 0,
    startedAt: 0,
    updatedAt: 0,
    log: '/dev/null',
    note: null,
    terminal: false,
  })

  it.live('counts the running and the failed processes the list holds, for the Processes pill', () =>
    Effect.gen(function* () {
      const { home } = yield* installation
      // The supervisor's table, as a second plugin answers it: the count reads `processes.list` through the kernel.
      const table = definePlugin({
        id: 'process-table',
        version: '0.0.0',
        setup: Effect.succeed([
          contribute(processesList).impl({
            name: 'table',
            strength: 'normal',
            run: () => Effect.succeed([record('web', 'running'), record('api', 'running'), record('worker', 'failed'), record('build', 'exited')]),
          }),
        ]),
      })
      const kernel = yield* makeKernel([processesPlugin({ home }), table])
      assert.deepStrictEqual(yield* kernel.invoke(processesCount, {}), { running: 2, failed: 1 })
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
