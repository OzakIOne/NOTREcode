import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { type AccountView, accountsList } from '@notrecode/ai-accounts/contracts'
import { contribute } from '@notrecode/kernel/contribution'
import { CallerGrant, withInvocation } from '@notrecode/kernel/invocation'
import { makeKernel } from '@notrecode/kernel/kernel'
import { definePlugin } from '@notrecode/kernel/plugin'
import { migrate } from '@notrecode/storage'
import { personOnlyPlugin } from '@notrecode/runtime-contracts/person-only'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { workspaceRoot } from '@notrecode/tools-core/contracts'
import { Deferred, Effect, FileSystem, Path, Stream } from 'effect'
import { SqlClient } from 'effect/sql'
import { TestClock } from 'effect/testing'
import { type CodexOutput, followCodex } from '../src/codex-follow.ts'
import { cloudCheck, type CloudSession, cloudSessions } from '../src/contracts.ts'
import { cloudSessionsPlugin } from '../src/index.ts'
import { nextStep } from '../src/next-step.ts'
import { type CloudSessionStart, makeCloudRecords, migrations } from '../src/records.ts'

/**
 * The lines below are written by hand from the public Codex source (openai/codex rust-v0.180.0, `codex-rs/exec/src`:
 * `exec_events.rs`, `lib.rs`, `remote.rs`). None comes from a real session or a real account.
 */
const remote = '0199a213-81c0-7800-8aa1-bbab2a035a53'
const message = '0199a213-9f00-7c11-9d1e-5a4f3c2b1a00'
const line = {
  thread: `{"type":"thread.started","thread_id":"${remote}"}`,
  turn: '{"type":"turn.started"}',
  answer: '{"type":"item.completed","item":{"id":"item_0","type":"agent_message","text":"Done."}}',
  noUsage:
    '{"type":"turn.completed","usage":{"input_tokens":0,"cached_input_tokens":0,"cache_write_input_tokens":0,"output_tokens":0,"reasoning_output_tokens":0}}',
  usage:
    '{"type":"turn.completed","usage":{"input_tokens":120,"cached_input_tokens":20,"cache_write_input_tokens":0,"output_tokens":7,"reasoning_output_tokens":0}}',
  failed: '{"type":"turn.failed","error":{"message":"the model stopped"}}',
  retry: '{"type":"error","message":"Reconnecting... 1/5"}',
}
const said = {
  unsure: `Error: Check Cloud thread ${remote} (message ${message}) before retrying submission\n\nCaused by:\n    connection closed\n`,
  waiting: `Error: Cloud thread ${remote} is waiting for approval or user input. Open it in an interactive client to continue.\n`,
  lost: 'Error: app-server stream disconnected: connection reset\n',
  noReply: 'Error: Could not recover the Cloud reply: timed out\n',
}

const start: CloudSessionStart = {
  id: 'cloud-1',
  provider: 'codex',
  account: 'codex-1',
  environment: 'env-1',
  origin: { host: 'github.com', repository: 'someone/app' },
  branch: 'main',
  commit: 'a'.repeat(40),
  thread: 'thread-1',
  run: 'run-1',
}
const first = { id: start.id, turn: 1 }

const codex = (lines: ReadonlyArray<string>, errors = '', exitCode = errors === '' ? 0 : 1): CodexOutput<never, never> => ({
  lines: Stream.fromIterable(lines),
  errors: Effect.succeed(errors),
  exitCode: Effect.succeed(exitCode),
})

const recordsHere = Effect.gen(function* () {
  yield* migrate({ plugin: 'cloud-sessions', migrations })

  return makeCloudRecords(yield* SqlClient.SqlClient)
})

const inDatabase = <A, E>(body: Effect.Effect<A, E, SqlClient.SqlClient>) => body.pipe(Effect.provide(SqlitePlatform.node({ filename: ':memory:' })))

/** One message of a new session, followed to the end of its process. */
const followed = (output: CodexOutput<unknown, never>) =>
  inDatabase(
    Effect.gen(function* () {
      const records = yield* recordsHere
      yield* records.begin(start)
      yield* followCodex(records, first, output)

      return (yield* records.list(10))[0]
    }),
  )

describe('what Codex’s output proves', () => {
  it.effect('a whole turn: finished, with the session id; zero tokens are unknown, not free', () =>
    Effect.gen(function* () {
      const session = yield* followed(codex([line.thread, line.turn, line.answer, line.noUsage]))
      assert.include(session, { state: 'finished', remote, usage: null, detail: null, account: 'codex-1', commit: start.commit })
      const counted = yield* followed(codex([line.thread, line.turn, line.usage]))
      assert.deepStrictEqual(counted?.usage, { inputTokens: 120, outputTokens: 7, cachedTokens: 20 })
    }),
  )

  it.effect('a send that may have arrived keeps both ids and is unsure', () =>
    Effect.gen(function* () {
      const session = yield* followed(codex([line.thread], said.unsure))
      assert.include(session, { state: 'unsure', remote, message })
    }),
  )

  it.effect('a lost connection: unfollowed once the turn began, unsure before', () =>
    Effect.gen(function* () {
      assert.include(yield* followed(codex([line.thread, line.turn], said.lost)), { state: 'unfollowed', remote })
      assert.include(yield* followed(codex([line.thread], said.lost)), { state: 'unsure', remote })
      assert.include(yield* followed(codex([line.thread, line.turn, line.retry])), { state: 'unfollowed', detail: 'Reconnecting... 1/5' })
    }),
  )

  it.effect('only a seen end without a session id proves that nothing was sent', () =>
    Effect.gen(function* () {
      assert.include(yield* followed(codex([], 'Error: not signed in\n')), { state: 'not-sent', remote: null, detail: 'Error: not signed in' })
      const unread: CodexOutput<string, never> = { ...codex([], 'Error: not signed in\n'), lines: Stream.fail('the pipe broke') }
      assert.include(yield* followed(unread), { state: 'unsure' })
      assert.include(yield* followed({ ...codex([]), exitCode: Effect.fail('gone') }), { state: 'unsure' })
    }),
  )

  it.effect('waiting for a person, a failed turn, a retry that went on, and an answer that could not be read', () =>
    Effect.gen(function* () {
      assert.include(yield* followed(codex([line.thread, line.turn], said.waiting)), { state: 'waiting' })
      assert.include(yield* followed(codex([line.thread, line.turn, line.failed], 'Error: failed\n')), { state: 'failed', detail: 'the model stopped' })
      assert.include(yield* followed(codex([line.thread, line.turn, line.retry, line.usage])), { state: 'finished', detail: null })
      assert.include(yield* followed(codex([line.thread, line.turn], said.noReply)), { state: 'finished' })
    }),
  )
})

describe('the record', () => {
  it.effect('a session whose process is gone is unsure after a restart, and nothing sends it again', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const database = SqlitePlatform.node({ filename: path.join(yield* fs.makeTempDirectoryScoped(), 'cloud.db') })
      yield* Effect.flatMap(recordsHere, records => records.begin(start)).pipe(Effect.provide(database))

      yield* Effect.gen(function* () {
        const records = yield* recordsHere
        // Another process that opens the database while the first one still follows must not call the session lost.
        assert.strictEqual((yield* records.list(10))[0]?.state, 'sending')
        yield* TestClock.adjust('61 seconds')
        assert.strictEqual((yield* records.list(10))[0]?.state, 'unsure')
        assert.strictEqual((yield* Effect.flip(records.claimNext(start.id)))._tag, 'CloudSessionRefused')
        assert.strictEqual((yield* Effect.flip(records.begin(start)))._tag, 'CloudSessionRefused')
        assert.include((yield* records.list(10))[0], { state: 'unsure', turn: 1 })
      }).pipe(Effect.provide(database))
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('a follower keeps its session alive for as long as it follows', () =>
    inDatabase(
      Effect.gen(function* () {
        const records = yield* recordsHere
        yield* records.begin(start)
        const started = yield* Deferred.make<void>()
        const lines = Stream.concat(
          Stream.fromIterable([line.thread, line.turn]),
          Stream.fromEffectDrain(Effect.andThen(Deferred.succeed(started, undefined), Effect.never)),
        )
        const follower = yield* Effect.forkChild(followCodex(records, first, { ...codex([]), lines, exitCode: Effect.never }))
        yield* Deferred.await(started)
        for (let minute = 0; minute < 6; minute++) yield* TestClock.adjust('20 seconds')
        assert.include((yield* records.list(10))[0], { state: 'running', remote })
        follower.interruptUnsafe()
      }),
    ),
  )

  it.effect('of two callers one gets the next message, and the follower of the older one changes nothing any more', () =>
    inDatabase(
      Effect.gen(function* () {
        const records = yield* recordsHere
        yield* records.begin(start)
        yield* followCodex(records, first, codex([line.thread, line.turn, line.noUsage]))
        const claims = yield* Effect.all([Effect.result(records.claimNext(start.id)), Effect.result(records.claimNext(start.id))], { concurrency: 2 })
        assert.deepStrictEqual(claims.map(each => each._tag).sort(), ['Failure', 'Success'])
        yield* records.learn(start.id, 1, { event: 'failed', detail: 'late' })
        assert.include((yield* records.list(10))[0], { state: 'sending', turn: 2, detail: null })
      }),
    ),
  )

  it.effect('a stop stays "asked" when Codex ends without confirming it', () =>
    inDatabase(
      Effect.gen(function* () {
        const records = yield* recordsHere
        yield* records.begin(start)
        yield* records.learn(start.id, 1, { event: 'accepted' })
        yield* records.learn(start.id, 1, { event: 'stopAsked' })
        yield* followCodex(records, first, codex([line.thread], 'Error: interrupted\n'))
        assert.strictEqual((yield* records.list(10))[0]?.state, 'stop-asked')
        assert.strictEqual((yield* Effect.flip(records.claimNext(start.id)))._tag, 'CloudSessionRefused')
      }),
    ),
  )
})

const account = (change: { readonly id?: string; readonly enabled?: boolean; readonly state?: 'authenticated' | 'unauthenticated' }): AccountView => {
  const id = change.id ?? 'codex-1'
  return {
    account: {
      id,
      kind: 'codex',
      displayName: 'One',
      host: 'local',
      profileDir: null,
      secret: null,
      provider: null,
      priority: 0,
      labels: [],
      allowExtraUsage: false,
      enabled: change.enabled ?? true,
      createdAt: 0,
    },
    auth: { account: id, state: change.state ?? 'authenticated', method: null, detail: '', checkedAt: 0 },
    quota: null,
    readDueAt: null,
  }
}

describe('the next step', () => {
  const session: CloudSession = {
    ...start,
    remote,
    message: null,
    url: null,
    state: 'finished',
    detail: null,
    usage: null,
    turn: 1,
    createdAt: 0,
    updatedAt: 0,
  }

  it('a missing, signed-out or turned-off account stops the next message; another account never replaces it', () => {
    assert.isTrue(nextStep(session, [account({})]).canSend)
    for (const accounts of [null, [], [account({ id: 'codex-2' })], [account({ state: 'unauthenticated' })], [account({ enabled: false })]]) {
      const { canSend, next } = nextStep(session, accounts)
      assert.isFalse(canSend)
      assert.include(next, 'codex-1')
      assert.notInclude(next, 'codex-2')
    }
  })

  it('an unsure message offers the check and nothing else', () => {
    const { canSend, next } = nextStep({ ...session, state: 'unsure', message }, [account({})])
    assert.isFalse(canSend)
    assert.match(next, /^Check first/u)
    assert.include(next, `codex resume ${remote} --cloud`)
    assert.include(next, 'notre cloud check cloud-1 --found <running|ended|not-there>')
  })
})

describe('cloud.sessions and cloud.check', () => {
  const as = (kind: 'agent' | 'human') => withInvocation({ participant: { id: `${kind}-1`, kind }, scope: {}, correlationId: 'test' })

  it.effect('a person settles an unsure message once; an agent cannot, and a restricted caller reads nothing', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([
        personOnlyPlugin,
        definePlugin({
          id: 'test-reads',
          version: '0.0.0',
          operations: [workspaceRoot, accountsList],
          setup: Effect.succeed([
            contribute(workspaceRoot).impl({ name: 'scratch', run: () => Effect.succeed({ root: '/' }) }),
            contribute(accountsList).impl({ name: 'one', run: () => Effect.succeed([account({})]) }),
          ]),
        }),
        cloudSessionsPlugin({ expose: false }),
      ])
      const records = yield* recordsHere
      yield* records.begin(start)
      yield* followCodex(records, first, codex([line.thread], said.unsure))

      const { sessions } = yield* kernel.invoke(cloudSessions, {}).pipe(as('agent'))
      assert.include(sessions[0], { state: 'unsure', remote, message, canSend: false })
      yield* kernel.invoke(cloudSessions, {}).pipe(as('human'), Effect.provideService(CallerGrant, new Set([cloudSessions.id])), Effect.flip)

      const settle = kernel.invoke(cloudCheck, { session: start.id, found: 'not-there' })
      yield* settle.pipe(as('agent'), Effect.flip)
      assert.strictEqual((yield* records.list(10))[0]?.state, 'unsure')
      assert.include(yield* settle.pipe(as('human')), { state: 'not-sent', canSend: true })
      const again = yield* settle.pipe(as('human'), Effect.flip)
      assert.strictEqual(again._tag, 'CloudSessionRefused')
    }).pipe(Effect.scoped, Effect.provide(SqlitePlatform.node({ filename: ':memory:' })), Effect.provide(NodeServices.layer)),
  )
})
