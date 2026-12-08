import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Host, makeProcessTable, type ProcessEntry } from '@maocode/host'
import { makeKernel } from '@maocode/kernel'
import { Clock, Effect, Exit, FileSystem, Option, Path, Scope } from 'effect'
import { TestClock } from 'effect/testing'
import { ChildProcessSpawner } from 'effect/process'
import type { ProcessRecord } from '../src/contracts.ts'
import { processRegistryList, processRegistryReap, processRegistryStop } from '../src/index.ts'
import { processRegistryPlugin } from '../src/plugin.ts'
import { defaultThresholds, RegistryRules } from '../src/classify.ts'
import { register } from '../src/registry.ts'

const minute = 60_000

const record = (overrides: Partial<ProcessRecord> & { readonly pid: number; readonly startTime: string }): ProcessRecord => ({
  schema: 1,
  id: `${overrides.pid}-${overrides.startTime}`,
  kind: 'serve',
  home: '/scratch/home',
  scratch: true,
  owner: null,
  parent: null,
  build: null,
  address: null,
  cwd: null,
  command: 'mao serve',
  startedAt: 0,
  heartbeatAt: 0,
  heartbeatEvery: 30_000,
  idleSince: null,
  keep: false,
  ...overrides,
})

const table = (...entries: ReadonlyArray<readonly [number, string, string?]>): ReadonlyArray<ProcessEntry> =>
  entries.map(([pid, startTime, command]) => ({ pid, startTime, command: command ?? 'node' }))

const judge = (records: ReadonlyArray<ProcessRecord>, processes: ReadonlyArray<ProcessEntry>, now: number, ownersGone: ReadonlySet<string> = new Set()) =>
  RegistryRules.classify({ records, table: processes, ownersGone, now, thresholds: defaultThresholds, self: 1 })

describe('classify: what a reader makes of the records', () => {
  it('confirms a record by pid and start time, and calls a reused pid gone', () => {
    const result = judge(
      [record({ pid: 10, startTime: '100' }), record({ pid: 11, startTime: '100' }), record({ pid: 12, startTime: '100' })],
      table([10, '100'], [11, '999']),
      0,
    )
    assert.deepStrictEqual(
      result.live.map(entry => [entry.id, entry.state]),
      [['10-100', 'running']],
    )
    assert.deepStrictEqual(
      result.gone.map(entry => entry.id),
      ['11-100', '12-100'],
    )
  })

  it('reads a process past two missed beats as unresponsive, and as a leftover after the stale threshold', () => {
    const late = judge([record({ pid: 10, startTime: '1', heartbeatAt: 0 })], table([10, '1']), 61_000)
    assert.strictEqual(late.live[0]?.state, 'unresponsive')
    assert.isNull(late.live[0]?.leftover ?? null)
    const stale = judge([record({ pid: 10, startTime: '1', heartbeatAt: 0 })], table([10, '1']), 14 * minute)
    assert.strictEqual(stale.live[0]?.leftover, 'no heartbeat for 14 min')
  })

  it('calls a process a leftover when its test owner, its parent or its thread is gone', () => {
    const result = judge(
      [
        record({ pid: 10, startTime: '1', owner: { kind: 'test', id: '77', label: 'vitest' } }),
        record({ pid: 11, startTime: '1', kind: 'keeper', parent: '50-5' }),
        record({ pid: 12, startTime: '1', owner: { kind: 'thread', id: 't1', label: null } }),
        record({ pid: 13, startTime: '1', owner: { kind: 'test', id: '78', label: null }, parent: '51-5' }),
      ],
      table([10, '1'], [11, '1'], [12, '1'], [13, '1'], [78, '3'], [51, '5']),
      0,
      new Set(['thread:t1']),
    )
    assert.deepStrictEqual(
      result.live.map(entry => entry.leftover),
      ['owner test vitest is gone', 'parent 50-5 is gone', 'owner thread t1 is gone', null],
    )
  })

  it('calls an idle keeper a leftover, never a kept one or a person’s by age', () => {
    const now = 40 * minute
    const result = judge(
      [
        record({ pid: 10, startTime: '1', kind: 'keeper', heartbeatAt: now, idleSince: 0 }),
        record({ pid: 11, startTime: '1', kind: 'keeper', heartbeatAt: now, idleSince: 20 * minute }),
        record({ pid: 12, startTime: '1', heartbeatAt: 0, keep: true }),
        record({ pid: 13, startTime: '1', heartbeatAt: 0, owner: { kind: 'person', id: 'pat', label: null } }),
      ],
      table([10, '1'], [11, '1'], [12, '1'], [13, '1']),
      now,
    )
    assert.deepStrictEqual(
      result.live.map(entry => entry.leftover),
      ['idle for 40 min', null, null, null],
    )
  })

  it('lists a long-running maocode process with no record as unregistered, but not a one-shot command or the reader', () => {
    const result = judge(
      [record({ pid: 10, startTime: '1' })],
      table([10, '1', 'mao serve :7340'], [20, '2', 'mao keeper run-1 for /h'], [21, '2', 'mao threads list'], [1, '2', 'mao serve :1'], [22, '2', 'vim']),
      0,
    )
    assert.deepStrictEqual(
      result.live.map(entry => [entry.id, entry.kind, entry.state]),
      [
        ['10-1', 'serve', 'running'],
        ['20-2', 'keeper', 'unregistered'],
      ],
    )
  })
})

/** This test process's own identity, as every reader on this host sees it. */
const selfIdentity = Effect.gen(function* () {
  const host = yield* Host
  const tableOfHost = makeProcessTable({ fs: yield* FileSystem.FileSystem, spawner: yield* ChildProcessSpawner.ChildProcessSpawner, platform: host.platform })
  const [self] = yield* tableOfHost.read([host.pid])
  return `${self?.pid}-${self?.startTime}`
})

describe('the registry on disk', () => {
  it.layer(NodeServices.layer)(it => {
    it.effect('writes the record under its identity, beats on schedule and deletes it when its scope closes', () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-registry-' })
          const scope = yield* Scope.make()
          const registration = yield* register({ kind: 'test-server', command: 'mao serve', directory, heartbeatEvery: 30_000 }).pipe(Scope.provide(scope))
          const { id, update } = Option.getOrThrow(registration)
          assert.strictEqual(id, yield* selfIdentity)
          const file = path.join(directory, 'procs', `${id}.json`)
          assert.strictEqual(JSON.parse(yield* fs.readFileString(file)).heartbeatAt, 0)
          yield* TestClock.adjust('31 seconds')
          yield* Effect.yieldNow
          // The beat stamps the record before it writes it; an update writes that same record and waits for the write.
          yield* update({ address: 'http://127.0.0.1:1' })
          const beaten = JSON.parse(yield* fs.readFileString(file))
          assert.deepStrictEqual([beaten.heartbeatAt, beaten.address], [30_000, 'http://127.0.0.1:1'])
          yield* Scope.close(scope, Exit.void)
          assert.isFalse(yield* fs.exists(file))
        }),
      ),
    )

    it.effect('lists this process, moves a dead record aside, and previews a stop without signalling anything', () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-registry-' })
          const self = Option.getOrThrow(yield* register({ kind: 'serve', command: 'mao serve', directory, owner: { kind: 'person', id: 'pat', label: null } }))
          const host = yield* Host
          const dead = record({ pid: host.pid, startTime: '1', kind: 'keeper' })
          yield* fs.writeFileString(path.join(directory, 'procs', `${dead.id}.json`), JSON.stringify(dead))
          const kernel = yield* makeKernel([processRegistryPlugin({ directory })], {})

          const now = yield* Clock.currentTimeMillis
          const listed = yield* kernel.invoke(processRegistryList, {})
          assert.strictEqual(listed.directory, directory)
          assert.deepStrictEqual(
            listed.entries.filter(entry => entry.state !== 'unregistered').map(entry => [entry.id, entry.state]),
            [[self.id, 'running']],
          )
          assert.isFalse(yield* fs.exists(path.join(directory, 'procs', `${dead.id}.json`)), 'a gone record leaves procs/')
          const all = yield* kernel.invoke(processRegistryList, { all: true })
          assert.deepStrictEqual(
            all.entries.filter(entry => entry.state === 'gone').map(entry => [entry.id, entry.endedAt]),
            [[dead.id, now]],
          )

          const preview = yield* kernel.invoke(processRegistryStop, { ids: [self.id, 'nope'] })
          assert.isFalse(preview.applied)
          assert.deepStrictEqual(
            preview.items.map(item => [item.id, item.outcome]),
            [
              [self.id, 'would-stop'],
              ['nope', 'not-found'],
            ],
          )
          assert.isTrue(yield* host.isAlive(host.pid))
          const reap = yield* kernel.invoke(processRegistryReap, {})
          assert.deepStrictEqual(reap.items, [], 'a person’s process is no leftover by age')
        }),
      ),
    )
  })
})
