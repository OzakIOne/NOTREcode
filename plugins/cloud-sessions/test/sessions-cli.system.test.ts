import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { runCliIn } from '@notrecode/cli-testing'
import { recordOutput } from '@notrecode/cli-testing/recording'
import { scratch } from '@notrecode/cli-testing/scratch'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { Effect, Stream } from 'effect'
import { SqlClient } from 'effect/sql'
import { followCodex } from '../src/codex-follow.ts'
import { makeCloudRecords } from '../src/records.ts'

const remote = '0199a213-81c0-7800-8aa1-bbab2a035a53'
const start = {
  id: 'cloud-1',
  provider: 'codex',
  account: 'codex-1',
  environment: 'env-1',
  origin: { host: 'github.com', repository: 'someone/app' },
  branch: 'main',
  commit: 'a'.repeat(40),
  thread: null,
  run: null,
} as const

/**
 * `notre cloud sessions` and `notre cloud check` as a person runs them. The session is written into the scratch database
 * from lines made by hand after the public Codex source: no CLI of a provider runs. `NOTRECODE_SCREENSHOTS=1` records it
 * in `plugins/cloud-sessions/artifacts/cloud-sessions.txt`.
 */
describe('notre cloud sessions', () => {
  it.live(
    'shows an unsure session with its check, and records what the person saw',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const notre = (...args: ReadonlyArray<string>) =>
          Effect.gen(function* () {
            const result = yield* runCliIn({ home: dirs.home, project: dirs.project, args, columns: 120 })
            assert.isTrue(result.success, `${args.join(' ')}\n${result.output}${result.failure?.message ?? ''}`)

            return result.output
          })
        yield* notre('plugins', 'enable', 'cloud-sessions')
        assert.include(yield* notre('cloud', 'sessions'), 'No cloud session is recorded here.')

        yield* Effect.gen(function* () {
          const records = makeCloudRecords(yield* SqlClient.SqlClient)
          yield* records.begin(start)
          yield* followCodex(
            records,
            { id: start.id, turn: 1 },
            {
              lines: Stream.make(`{"type":"thread.started","thread_id":"${remote}"}`),
              errors: Effect.succeed(`Error: Check Cloud thread ${remote} (message 0199a213-9f00-7c11-9d1e-5a4f3c2b1a00) before retrying submission\n`),
              exitCode: Effect.succeed(1),
            },
          )
        }).pipe(Effect.provide(SqlitePlatform.node({ filename: `${dirs.home}/data/notrecode.sqlite` })))

        const listed = yield* notre('cloud', 'sessions')
        for (const text of [
          'cloud-1 · codex · unsure · account codex-1',
          `session ${remote}`,
          'tokens unknown',
          'Check first',
          'Nothing is sent again by itself',
        ])
          assert.include(listed, text)
        yield* recordOutput({
          directory: 'plugins/cloud-sessions/artifacts',
          name: 'cloud-sessions',
          command: 'notre cloud sessions',
          text: listed,
          replace: [],
        })

        const settled = yield* notre('cloud', 'check', 'cloud-1', '--found', 'not-there')
        assert.include(settled, 'cloud-1 · codex · not-sent')
        assert.include(settled, 'The account codex-1 is not on this installation any more')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // Four commands, each booting the CLI runtime in-process.
    60_000,
  )
})
