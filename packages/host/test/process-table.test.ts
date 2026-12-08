import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem } from 'effect'
import { ChildProcessSpawner } from 'effect/process'
import { nodeHost } from '../src/node.ts'
import { makeProcessTable, parsePs } from '../src/process-table.ts'

/** Above every platform's pid limit (Linux 2^22, macOS 99998): never a running process. */
const neverAPid = 4_194_305

describe('the process table', () => {
  it('reads pid, start time in epoch seconds and the whole command from `ps`', () => {
    const entries = parsePs(
      ['    1 Sun Dec  6 22:30:32 2026     /sbin/launchd', '69786 Tue Dec  8 09:51:58 2026     mao serve :7340 draining', 'garbage'].join('\n'),
    )
    assert.deepStrictEqual(entries, [
      { pid: 1, startTime: String(Date.UTC(2026, 11, 6, 22, 30, 32) / 1000), command: '/sbin/launchd' },
      { pid: 69786, startTime: String(Date.UTC(2026, 11, 8, 9, 51, 58) / 1000), command: 'mao serve :7340 draining' },
    ])
  })

  it.layer(NodeServices.layer)(it => {
    it.effect('names this process with a start time that stays the same, and leaves out a pid nothing runs', () =>
      Effect.gen(function* () {
        const table = makeProcessTable({
          fs: yield* FileSystem.FileSystem,
          spawner: yield* ChildProcessSpawner.ChildProcessSpawner,
          platform: nodeHost.platform,
        })
        const [first] = yield* table.read([nodeHost.pid, neverAPid])
        const [second] = yield* table.read([nodeHost.pid])
        assert.strictEqual(first?.pid, nodeHost.pid)
        assert.match(first?.startTime ?? '', /^\d+$/u)
        assert.strictEqual(second?.startTime, first?.startTime)
        assert.isAbove(first?.command.length ?? 0, 0)
        const all = yield* table.all
        assert.deepStrictEqual(
          all.find(entry => entry.pid === nodeHost.pid),
          first,
        )
        assert.isUndefined(all.find(entry => entry.pid === neverAPid))
      }),
    )
  })
})
