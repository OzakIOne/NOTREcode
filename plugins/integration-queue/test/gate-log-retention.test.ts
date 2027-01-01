import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Clock, Duration, Effect, FileSystem, Path } from 'effect'
import { dropOldGateLogs } from '../src/gate-log-retention.ts'
import { LedgerFormat } from '../src/landing-ledger.ts'

describe('gate logs kept on the queue host', () => {
  it.live('drops the folders of gates older than a week and nothing else', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const folder = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-gate-logs-' })
      const now = yield* Clock.currentTimeMillis
      const gate = (days: number, branch: string) =>
        `${LedgerFormat.time(now - Duration.toMillis(Duration.days(days)))
          .replaceAll(/[-:]/gu, '')
          .replace(' ', '-')}-${branch}`
      const old = [gate(8, 'l-old'), gate(30, 'l-older-ready')]
      const stays = [gate(0, 'l-new'), gate(6, 'l-six-days'), 'notes', '20200101']
      // Every folder was just written, as after a copy: only the name tells the age.
      for (const name of [...old, ...stays]) {
        yield* fs.makeDirectory(path.join(folder, name, 'shards'), { recursive: true })
        yield* fs.writeFileString(path.join(folder, name, 'shards', 'm.log'), 'output')
      }
      yield* dropOldGateLogs({ fs, path, folder })
      assert.deepStrictEqual((yield* fs.readDirectory(folder)).sort(), stays.sort())
      assert.strictEqual(yield* fs.readFileString(path.join(folder, 'notes', 'shards', 'm.log')), 'output')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('does nothing when no gate has left logs yet', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      yield* dropOldGateLogs({ fs, path, folder: '/nowhere/gate-logs' })
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
