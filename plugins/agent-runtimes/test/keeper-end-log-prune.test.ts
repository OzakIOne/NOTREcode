import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { makeKernel } from '@notrecode/kernel/kernel'
import { definePlugin } from '@notrecode/kernel/plugin'
import { leftoversReap, leftoversScan } from '@notrecode/runtime-contracts/leftovers'
import { keeperLeftovers } from '../src/keeper-leftovers.ts'
import { KeeperClient } from '../src/keeper/client.ts'

/** A keeper's end log is diagnostic only: the keepers folder's sweep keeps a week of it, never an unbounded pile. */
describe('keeper end logs', () => {
  it.live('prunes end logs older than 7 days and leaves the records, spools and fresh end logs alone', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const home = yield* fs.makeTempDirectoryScoped({ prefix: 'keeper-end-logs-' })
      const directory = path.dirname(KeeperClient.recordOf({ path, home, runId: 'any' }))
      yield* fs.makeDirectory(directory, { recursive: true })
      const write = (file: string) => fs.writeFileString(path.join(directory, file), 'x\n')
      yield* write('session-old.end.jsonl')
      yield* write('session-new.end.jsonl')
      yield* write('session-old.spool.jsonl')
      yield* write('session-old.json')
      const kernel = yield* makeKernel([
        definePlugin({
          id: 'fixture',
          version: '1.0.0',
          operations: [leftoversScan, leftoversReap],
          setup: Effect.succeed(keeperLeftovers({ home, fs, path, gone: undefined, kind: 'fixture.turn' })),
        }),
      ])
      const criteria = { kind: 'keeper-log', project: null, olderThanDays: 7 }
      const prune = Effect.gen(function* () {
        const ids = (yield* kernel.invoke(leftoversScan, criteria)).items.map(item => item.id)
        yield* kernel.invoke(leftoversReap, { ...criteria, ids })
      })
      yield* fs.utimes(path.join(directory, 'session-old.end.jsonl'), 1000, 1000)
      yield* prune
      const left = yield* fs.readDirectory(directory)
      assert.include(left, 'session-old.spool.jsonl', 'a spool is evidence until its run settles')
      assert.include(left, 'session-old.json', 'a record is the keeper itself')
      assert.notInclude(left, 'session-old.end.jsonl', 'an end log older than a week is pruned')
      assert.include(left, 'session-new.end.jsonl')
      yield* fs.utimes(path.join(directory, 'session-new.end.jsonl'), 1000, 1000)
      yield* prune
      const after = yield* fs.readDirectory(directory)
      assert.notInclude(after, 'session-new.end.jsonl', 'a week later the fresh one is pruned too')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
