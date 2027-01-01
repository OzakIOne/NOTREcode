import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { withInvocation } from '@notrecode/kernel/invocation'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { Effect, Option, Queue, Schema } from 'effect'
import { shellKill, shellRun } from '../src/contracts.ts'
import { agentIn, workspace } from './harness.ts'

/**
 * A background job outlives the call that started it, so it is exactly what the ownership ledger exists for: the job a
 * thread asked for keeps running after that thread is archived, and nothing else would ever name it. The shell records
 * the job through the ledger's own operations by id (`leftovers.own` / `leftovers.disown`, `@notrecode/leftovers`), so this
 * package never imports that plugin: an installation without it starts and stops jobs exactly as before.
 *
 * The two operations below are that seam, captured rather than stored: the test proves the call a job makes and the
 * fields it carries, with no ledger file and no home.
 */
const RecordedOwnership = Schema.Struct({
  kind: Schema.String,
  key: Schema.String,
  title: Schema.String,
  detail: Schema.String,
  owner: Schema.Struct({
    thread: Schema.NullOr(Schema.String),
    by: Schema.NullOr(Schema.Struct({ id: Schema.String, kind: Schema.String })),
    test: Schema.Boolean,
    pid: Schema.NullOr(Schema.Int),
    since: Schema.Int,
  }),
  pid: Schema.optionalKey(Schema.NullOr(Schema.Int)),
})
type RecordedOwnership = typeof RecordedOwnership.Type

const leftoverOwn = defineOperation({
  id: 'leftovers.own',
  kind: 'mutation',
  input: RecordedOwnership,
  output: Schema.Struct({ id: Schema.String }),
})

const leftoverDisown = defineOperation({
  id: 'leftovers.disown',
  kind: 'mutation',
  input: Schema.Struct({ id: Schema.String }),
  output: Schema.Struct({ id: Schema.String, removed: Schema.Boolean }),
})

type LedgerCall = { readonly call: 'own'; readonly input: RecordedOwnership } | { readonly call: 'disown'; readonly input: { readonly id: string } }

/** The ledger's two write operations, recording what they are handed in the order they are called. */
const ledgerCapture = (calls: Queue.Queue<LedgerCall>) =>
  definePlugin({
    id: 'ledger-capture',
    version: '0.1.0',
    operations: [leftoverOwn, leftoverDisown],
    setup: Effect.succeed([
      contribute(leftoverOwn).impl({
        name: 'capture',
        strength: 'default',
        run: input => Effect.as(Queue.offer(calls, { call: 'own', input }), { id: input.key }),
      }),
      contribute(leftoverDisown).impl({
        name: 'capture',
        strength: 'default',
        run: input => Effect.as(Queue.offer(calls, { call: 'disown', input }), { id: input.id, removed: true }),
      }),
    ]),
  })

/** The next ledger call, or none once the deadline passes: a missing call fails an assertion, it never hangs the suite. */
const nextCall = (calls: Queue.Queue<LedgerCall>) => Queue.take(calls).pipe(Effect.timeoutOption('5 seconds'))

describe('a background job and the ownership ledger', () => {
  it.live(
    'records the job under the thread that asked for it, then drops the record when the job is killed',
    () =>
      Effect.gen(function* () {
        const calls = yield* Queue.unbounded<LedgerCall>()
        const { kernel, root } = yield* workspace({ plugins: [ledgerCapture(calls)] })
        const started = yield* kernel.invoke(shellRun, { command: '/bin/sleep 30', background: true }).pipe(withInvocation(agentIn('thread-7', root)))
        if (started._tag !== 'Started') return assert.fail('expected a job id')

        // The record names the job, the command a person would look for in a process list, and the thread it serves.
        const first = yield* nextCall(calls)
        if (Option.isNone(first)) return assert.fail('a background job records itself in the ownership ledger; nothing was recorded')
        const owned = first.value
        assert.strictEqual(owned.call, 'own')
        if (owned.call !== 'own') return assert.fail('expected the job to record itself first')
        assert.strictEqual(owned.input.kind, 'process')
        assert.strictEqual(owned.input.title, `background command ${started.jobId}`)
        assert.strictEqual(owned.input.detail, `/bin/sleep 30 in ${root}`)
        assert.strictEqual(owned.input.pid, null, 'a job this process runs carries no pid of its own')
        assert.deepInclude(owned.input.owner, { thread: 'thread-7', test: false, pid: null })
        assert.deepInclude(owned.input.owner.by, { id: 'claude', kind: 'agent' })
        // One job is one record: the key names the job and the moment it started, so two installations never collide.
        assert.match(owned.input.key, new RegExp(`^${started.jobId}@\\d+$`, 'u'))

        yield* kernel.invoke(shellKill, { jobId: started.jobId })

        // Nothing outlives its owner here any more: the record goes with the job it named.
        const second = yield* nextCall(calls)
        if (Option.isNone(second)) return assert.fail('a killed job drops its record; it stayed')
        const dropped = second.value
        assert.strictEqual(dropped.call, 'disown')
        if (dropped.call !== 'disown') return assert.fail('expected the kill to drop the record')
        assert.deepInclude(dropped.input, { id: `owned:process/${owned.input.key}` })
        assert.strictEqual(yield* Queue.size(calls), 0, 'the record is dropped once, not on every kill')
      }),
    20_000,
  )
})
