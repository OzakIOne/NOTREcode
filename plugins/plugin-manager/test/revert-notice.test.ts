import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { Effect, Schema } from 'effect'
import { announcePluginOutcome, type RevertedOutcome } from '../src/notification.ts'
import { scratch, session } from './harness.ts'

/** Each test boots the runtime once per `session` (SQLite, built-ins, the plugin host): seconds each. */
const boots = 60_000

/** What `inbox.list` says about one row, as far as this reads it: the words and the notice behind them. */
const Listed = Schema.Struct({
  items: Schema.Array(
    Schema.Struct({
      title: Schema.String,
      body: Schema.String,
      notification: Schema.optionalKey(Schema.NullOr(Schema.Struct({ kind: Schema.String }))),
    }),
  ),
})
const decodeListed = Schema.decodeUnknownEffect(Listed)

/** The revert the plugin host publishes after a version kept throwing defects during its probation. */
const reverted: RevertedOutcome = {
  _tag: 'Reverted',
  from: 2,
  entry: 3,
  generation: 1,
  reason: '3 defects in demo during probation',
  plugins: ['demo'],
}

/**
 * A revert is actionable: the version that served is gone, and a person has to fix the plugin or serve another version.
 * It reaches the Inbox once per revert, with both ways back in its words, and the same revert announced again (the host
 * replays its recent outcomes to every new subscriber) is that same row, not a second one.
 */
describe('a plugin revert reaches the Inbox', () => {
  it.live(
    'one notice per revert, with what to come back to, and a repeat adds none',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const listed = yield* session({
          home: dirs.home,
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            // The outcome the host publishes, then the same one again: a new subscriber is replayed the recent ones.
            yield* announcePluginOutcome({ seq: 1, outcome: reverted }).pipe(Effect.provideService(Kernel, kernel))
            yield* announcePluginOutcome({ seq: 1, outcome: reverted }).pipe(Effect.provideService(Kernel, kernel))
            // A version that loaded or did not change is history, never a notice.
            yield* announcePluginOutcome({ seq: 2, outcome: { _tag: 'Unchanged' } }).pipe(Effect.provideService(Kernel, kernel))

            return yield* kernel.invokeEncoded('inbox.list', {})
          }),
        })

        const notices = (yield* decodeListed(listed)).items.filter(item => item.notification?.kind === 'plugins.reverted')
        assert.lengthOf(notices, 1)
        const [notice] = notices
        assert.isDefined(notice)
        if (notice === undefined) return
        assert.strictEqual(notice.title, 'Reverted demo to version 3')
        assert.include(notice.body, '3 defects in demo during probation')
        assert.include(notice.body, '`notre plugins revert`')
        assert.include(notice.body, '`notre plugins history`')
      }).pipe(Effect.provide(NodeServices.layer)),
    boots,
  )
})
