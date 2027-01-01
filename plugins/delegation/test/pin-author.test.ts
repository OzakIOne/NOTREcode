import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import { contribute } from '@notrecode/kernel/contribution'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { runsPlugin } from '@notrecode/runs'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { threadsPlugin } from '@notrecode/threads'
import { Effect, Layer, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import type { SpentStop } from '../src/spent-children.ts'
import { SpentSweep } from '../src/spent-sweep.ts'

/**
 * A pin a person set holds a stopped child: the sweep waits for the person. A pin an agent set (`accounts.useForThread`
 * called from an agent's turn) holds nothing, so the sweep moves the child on. Only the pin's author decides this; the
 * account it names does not.
 */

/** The account read of the accounts plugin, as the sweep asks it: one pin, its author given by the test. */
const accountsThread = defineOperation({
  id: 'accounts.thread',
  kind: 'query',
  description: 'Fixture: the account pins of one thread.',
  input: Schema.Struct({ thread: Schema.String }),
  output: Schema.Json,
})

const stopped: SpentStop = {
  runId: 'stopped-run',
  id: 'stopped-run-stop',
  ran: { agent: 'claude-code', model: 'claude-code/sonnet' },
  resetAt: null,
}

/** The turn that stopped: a plain run with no account choice in its input, as a child's own turn keeps it. */
const stoppedTurn = (sql: SqlClient.SqlClient) =>
  sql`INSERT INTO runs ${sql.insert({
    run_id: stopped.runId,
    kind: 'agent.external.claude-code',
    thread_id: 'child',
    input: '{}',
    snapshot: JSON.stringify({ value: 'completed', context: { runId: stopped.runId, pendingApproval: null, approvalRequests: 0, reason: null } }),
    state: 'completed',
    pin_identity: 'pin',
    pin_plugins: '[]',
    created_at: 0,
    updated_at: 0,
    last_activity_at: 0,
  })}`

const unused = (): never => {
  throw new Error('the pin check reads neither the report nor the delivery')
}

/** Whether the sweep holds `child` for a person, with one pin on its thread set by `setBy`. */
const holdsFor = (setBy: 'person' | 'agent') =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const kernel = yield* makeKernelWithBus([
      threadsPlugin,
      runsPlugin(),
      definePlugin({
        id: 'pin-author-fixture',
        version: '1.0.0',
        operations: [accountsThread],
        setup: Effect.succeed([
          contribute(accountsThread).impl({
            name: 'one-pin',
            run: () => Effect.succeed({ accounts: [{ kind: 'claude', account: 'claude-one', pinned: true, setBy }] }),
          }),
        ]),
      }),
    ])
    yield* stoppedTurn(sql)
    // The sweep with the parts the pin check never reads stubbed out.
    const sweep = new SpentSweep({
      sql,
      stagger: {
        enabled: false,
        releaseOn: 'first-response',
        track: () => Effect.void,
        waitFor: () => Effect.void,
        forget: () => Effect.void,
        responded: () => Effect.void,
      },
      handedOver: Effect.succeed(false),
      reportTrigger: unused,
      deliver: unused,
      wakeReader: unused,
      goesOnWith: [],
    })

    return yield* sweep.personPicked('child', stopped).pipe(Effect.provideService(Kernel, kernel))
  }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(SqlitePlatform.node({ filename: ':memory:' }), NodeServices.layer)))

describe('who set a stopped child’s account pin', () => {
  it.effect('an agent-set pin does not hold the stopped child: the sweep moves it on', () =>
    Effect.gen(function* () {
      assert.isFalse(yield* holdsFor('agent'))
    }),
  )

  it.effect('a pin a person set holds the stopped child for the person', () =>
    Effect.gen(function* () {
      assert.isTrue(yield* holdsFor('person'))
    }),
  )
})
