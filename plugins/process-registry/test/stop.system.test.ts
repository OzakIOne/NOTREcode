import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Host, makeProcessTable } from '@maocode/host'
import { makeKernel } from '@maocode/kernel'
import { Clock, Effect, FileSystem, Path } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { processRegistryList, processRegistryStop } from '../src/index.ts'
import { processRegistryPlugin } from '../src/plugin.ts'

describe('processRegistry.stop across processes', () => {
  // Starts a Node child and waits for it to exit after SIGTERM: process startup alone can pass 2 s on a loaded host.
  it.live(
    'stops a registered child and its registered grandchild after the preview, and keeps their records as ended',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const host = yield* Host
          const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-registry-' })
          const spawn = () => ChildProcess.make(host.execPath, ['-e', 'setInterval(() => {}, 1e9)'], { stdin: 'ignore' })
          const parent = yield* spawn()
          const child = yield* spawn()
          const table = makeProcessTable({ fs, spawner: yield* ChildProcessSpawner.ChildProcessSpawner, platform: host.platform })
          const entries = yield* table.read([parent.pid, child.pid])
          const idOf = (pid: number) => {
            const entry = entries.find(each => each.pid === pid)
            return { id: `${pid}-${entry?.startTime}`, pid, startTime: entry?.startTime ?? '' }
          }
          const now = yield* Clock.currentTimeMillis
          const write = (identity: ReturnType<typeof idOf>, parentId: string | null) =>
            fs.writeFileString(
              path.join(directory, 'procs', `${identity.id}.json`),
              JSON.stringify({
                schema: 1,
                ...identity,
                kind: parentId === null ? 'serve' : 'keeper',
                home: null,
                scratch: true,
                owner: { kind: 'test', id: String(host.pid), label: 'stop test' },
                parent: parentId,
                build: null,
                address: null,
                cwd: null,
                command: 'node -e',
                startedAt: now,
                heartbeatAt: now,
                heartbeatEvery: 30_000,
                idleSince: null,
                keep: false,
              }),
            )
          yield* fs.makeDirectory(path.join(directory, 'procs'), { recursive: true })
          yield* write(idOf(parent.pid), null)
          yield* write(idOf(child.pid), idOf(parent.pid).id)
          const kernel = yield* makeKernel([processRegistryPlugin({ directory })], {})

          const preview = yield* kernel.invoke(processRegistryStop, { ids: [idOf(parent.pid).id] })
          assert.deepStrictEqual(
            preview.items.map(item => [item.id, item.outcome, item.children]),
            [
              [idOf(parent.pid).id, 'would-stop', [idOf(child.pid).id]],
              [idOf(child.pid).id, 'would-stop', []],
            ],
          )
          assert.isTrue(yield* host.isAlive(parent.pid))

          const stopped = yield* kernel.invoke(processRegistryStop, { ids: [idOf(parent.pid).id], confirm: true, graceMs: 5000 })
          assert.isTrue(stopped.applied)
          assert.deepStrictEqual(
            stopped.items.map(item => item.outcome),
            ['stopped', 'stopped'],
          )
          yield* parent.exitCode.pipe(Effect.ignore)
          yield* child.exitCode.pipe(Effect.ignore)
          assert.isFalse(yield* host.isAlive(parent.pid))
          const all = yield* kernel.invoke(processRegistryList, { all: true })
          assert.sameMembers(
            all.entries.filter(entry => entry.state === 'gone').map(entry => entry.id),
            [idOf(parent.pid).id, idOf(child.pid).id],
          )
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
    20_000,
  )
})
