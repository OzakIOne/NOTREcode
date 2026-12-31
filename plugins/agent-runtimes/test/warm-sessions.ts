import { assert } from '@effect/vitest'
import { Effect, FileSystem, Option, Path } from 'effect'
import { KeeperClient } from '../src/keeper/client.ts'

/**
 * The warm Claude Code sessions of a scratch home. Closing a server leaves them to their keepers on purpose, so a test
 * that ran a `claude-code` turn ends them itself, another plugin's test too.
 */

/** The keeper records of this home's warm sessions. */
export const sessionsOf = (home: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const names = yield* fs.readDirectory(path.join(home, 'agent-runtimes', 'keepers')).pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))

    return names.filter(name => name.startsWith('session-') && name.endsWith('.json') && !name.endsWith('.wake.json'))
  })

/**
 * Stops every warm session this home still has once the case ends (golden rule 13): a warm keeper otherwise waits out its
 * idle time, minutes after the test. It stops them instead of reaping them: a keeper keeps its session from a reap while a
 * background task works. One that stays fails the case, so the test that left it is named.
 */
export const reapedAtEnd = (home: string) =>
  Effect.addFinalizer(() =>
    Effect.gen(function* () {
      const names = yield* sessionsOf(home)
      const left = yield* Effect.filter(
        names.map(name => name.slice(0, -'.json'.length)),
        runId =>
          Effect.gen(function* () {
            const record = yield* KeeperClient.find({ home, runId })
            if (Option.isNone(record)) return false
            yield* KeeperClient.stop(record.value).pipe(Effect.timeout('15 seconds'), Effect.ignore)
            yield* KeeperClient.waitLeft(record.value)

            return Option.isSome(yield* KeeperClient.find({ home, runId }))
          }),
      )
      assert.deepStrictEqual(left, [], 'every session this test started has ended')
    }).pipe(Effect.orDie),
  )
