import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { agentRun } from '@notrecode/agent-loop'
import { turnPerson } from '@notrecode/agent-loop/own-turn'
import { contribute } from '@notrecode/kernel/contribution'
import { type Participant, withInvocation } from '@notrecode/kernel/invocation'
import { makeKernel } from '@notrecode/kernel/kernel'
import { definePlugin } from '@notrecode/kernel/plugin'
import { runsGet } from '@notrecode/runs'
import { runsKinds, runsList, type RunSummary } from '@notrecode/runs/contracts'
import { agentTurnPerson, agentTurnVouches } from '@notrecode/runtime-contracts/turn-admission'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { type Message, messagesList } from '@notrecode/threads/contracts'
import { Effect, Layer } from 'effect'
import { SqlClient } from 'effect/sql'
import { BriefRuns, maxVouchHops, vouchContribution } from '../src/vouch.ts'

const platform = Layer.merge(NodeServices.layer, SqlitePlatform.node({ filename: ':memory:' }))

/** The owner, and an agent of another thread whose mail starts a turn of the coordinator that runs for the owner too. */
const owner: Participant = { id: 'local', kind: 'human' }
const mail: Participant = { id: 'agent:mailer', kind: 'agent' }
const coordinator: Participant = { id: 'agent:claude-code', kind: 'agent' }

const asOwner = withInvocation({ participant: owner, scope: {}, correlationId: 'test' })

interface Run {
  readonly runId: string
  readonly threadId: string
  readonly createdAt: number
  readonly state: RunSummary['state']
  readonly user: Participant
}

/**
 * Threads, their turns and messages in memory, answered by the agent loop's own `agent.turn.person` and delegation's own
 * `agent.turn.vouches` over a real database. Times are whole numbers: each step happens after the one before.
 */
const world = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  yield* sql`CREATE TABLE delegations (parent_thread TEXT NOT NULL, child_thread TEXT NOT NULL)`
  yield* BriefRuns.create(sql)
  const runs: Array<Run> = []
  const messages: Array<Message> = []
  const summary = (run: Run): RunSummary => ({
    runId: run.runId,
    kind: 'agent',
    threadId: run.threadId,
    state: run.state,
    reason: null,
    pendingApproval: null,
    pendingWait: null,
    createdAt: run.createdAt,
    updatedAt: run.createdAt,
  })
  const stand = definePlugin({
    id: 'turns-in-memory',
    version: '1.0.0',
    operations: [runsKinds, runsList, runsGet, messagesList, agentTurnPerson, agentTurnVouches],
    setup: Effect.succeed([
      vouchContribution(sql),
      contribute(agentTurnPerson).impl({ name: 'thread-turn', run: turnPerson }),
      contribute(runsKinds).impl({ name: 'memory', run: () => Effect.succeed([{ kind: 'agent', description: 'A turn.', startOperation: agentRun.id }]) }),
      contribute(runsList).impl({
        name: 'memory',
        run: ({ threadId, limit }) =>
          Effect.succeed(
            runs
              .filter(run => run.threadId === threadId)
              .toSorted((one, other) => other.createdAt - one.createdAt)
              .slice(0, limit)
              .map(summary),
          ),
      }),
      contribute(runsGet).impl({
        name: 'memory',
        run: ({ runId }) => {
          const run = runs.find(each => each.runId === runId)
          return run === undefined
            ? Effect.die(`no run ${runId}`)
            : Effect.succeed({
                ...summary(run),
                input: { user: { id: run.user.id, kind: run.user.kind } },
                output: null,
                pin: { identity: 'memory', plugins: [] },
                redrives: 0,
                activities: [],
              })
        },
      }),
      contribute(messagesList).impl({
        name: 'memory',
        run: ({ thread }) =>
          Effect.succeed({ messages: messages.filter(message => message.thread === thread).toSorted((one, other) => other.seq - one.seq), next: null }),
      }),
    ]),
  })
  const kernel = yield* makeKernel([stand])
  const post = (thread: string, at: number, author: Participant, correlationId: string): Message => {
    const message: Message = {
      id: `m${messages.length + 1}`,
      thread,
      seq: messages.filter(each => each.thread === thread).length + 1,
      parts: [{ _tag: 'Text', text: '…' }],
      author: { id: author.id, kind: author.kind, installation: null },
      onBehalfOf: author.onBehalfOf === undefined ? null : { id: author.onBehalfOf.id, kind: author.onBehalfOf.kind, installation: null },
      correlationId,
      at,
    }
    messages.push(message)
    return message
  }

  return {
    /** `writer` writes in the thread, then a turn for the owner reads it and answers: the owner writes to start one, a mail another. */
    turn: (input: { readonly thread: string; readonly runId: string; readonly at: number; readonly writer: Participant }) =>
      Effect.sync(() => {
        post(input.thread, input.at, input.writer, `send-${input.runId}`)
        runs.push({ runId: input.runId, threadId: input.thread, createdAt: input.at + 1, state: 'completed', user: owner })
        post(input.thread, input.at + 2, coordinator, input.runId)
      }),
    /** The run `from` of `parent`'s coordinator hands `child` a brief, as the delegation; `child`'s turn `runId` reads it. */
    brief: (input: { readonly parent: string; readonly child: string; readonly from: string | null; readonly at: number; readonly runId: string }) =>
      Effect.gen(function* () {
        yield* sql`INSERT INTO delegations (parent_thread, child_thread) VALUES (${input.parent}, ${input.child})`
        const message = post(input.child, input.at, { id: `delegation:${input.parent}`, kind: 'automation', onBehalfOf: coordinator }, `brief-${input.at}`)
        yield* BriefRuns.record(sql, { message, parent: input.parent, parentRun: input.from })
        runs.push({ runId: input.runId, threadId: input.child, createdAt: input.at + 1, state: 'running', user: owner })

        return message
      }),
    /** Whether the turn that serves `thread` now reads the owner's words alone, as the agent loop answers it. */
    ownersAlone: (thread: string) =>
      Effect.map(kernel.invoke(agentTurnPerson, { threadId: thread }).pipe(asOwner), turn => turn._tag === 'Person' && turn.onlyPerson),
    vouches: (input: { readonly thread: string; readonly writer: Participant; readonly messageId: string; readonly person?: Participant }) =>
      Effect.map(
        kernel
          .invoke(agentTurnVouches, { threadId: input.thread, writer: input.writer, person: input.person ?? owner, messageId: input.messageId })
          .pipe(asOwner),
        answer => answer.vouched,
      ),
  }
})

const delegation = (parent: string): Participant => ({ id: `delegation:${parent}`, kind: 'automation', onBehalfOf: coordinator })

describe('a helper’s brief passes on the coordinator’s run that posted it', () => {
  it.effect('a mail turn starts the helper, then the owner writes to the coordinator: the brief stays the mail’s', () =>
    Effect.gen(function* () {
      const { turn, brief, ownersAlone } = yield* world
      yield* turn({ thread: 'p', runId: 'p-mail', at: 10, writer: mail })
      yield* brief({ parent: 'p', child: 'c', from: 'p-mail', at: 12, runId: 'c-1' })
      yield* turn({ thread: 'p', runId: 'p-owner', at: 20, writer: owner })
      assert.isTrue(yield* ownersAlone('p'), 'the coordinator’s newest turn is the owner’s alone')
      assert.isFalse(yield* ownersAlone('c'))
    }).pipe(Effect.provide(platform)),
  )

  it.effect('an owner turn starts the helper, then a mail turn runs on the coordinator: the brief stays the owner’s', () =>
    Effect.gen(function* () {
      const { turn, brief, ownersAlone } = yield* world
      yield* turn({ thread: 'p', runId: 'p-owner', at: 10, writer: owner })
      yield* brief({ parent: 'p', child: 'c', from: 'p-owner', at: 12, runId: 'c-1' })
      yield* turn({ thread: 'p', runId: 'p-mail', at: 20, writer: mail })
      assert.isFalse(yield* ownersAlone('p'), 'the coordinator’s newest turn read the mail')
      assert.isTrue(yield* ownersAlone('c'))
    }).pipe(Effect.provide(platform)),
  )

  it.effect('a helper an owner turn started gets a later brief from a mail turn: that brief is refused', () =>
    Effect.gen(function* () {
      const { turn, brief, ownersAlone, vouches } = yield* world
      yield* turn({ thread: 'p', runId: 'p-owner', at: 10, writer: owner })
      const first = yield* brief({ parent: 'p', child: 'c', from: 'p-owner', at: 12, runId: 'c-1' })
      yield* turn({ thread: 'p', runId: 'p-mail', at: 20, writer: mail })
      const later = yield* brief({ parent: 'p', child: 'c', from: 'p-mail', at: 23, runId: 'c-2' })
      yield* turn({ thread: 'p', runId: 'p-owner-2', at: 30, writer: owner })
      assert.isTrue(yield* ownersAlone('p'), 'the coordinator’s newest turn is the owner’s alone again')
      assert.isTrue(yield* vouches({ thread: 'c', writer: delegation('p'), messageId: first.id }))
      assert.isFalse(yield* vouches({ thread: 'c', writer: delegation('p'), messageId: later.id }))
      assert.isFalse(yield* ownersAlone('c'), 'the helper’s turn reads both briefs')
    }).pipe(Effect.provide(platform)),
  )

  it.effect('never for a brief whose run is not known, without its delegation row, for another writer or another person', () =>
    Effect.gen(function* () {
      const { turn, brief, ownersAlone, vouches } = yield* world
      yield* turn({ thread: 'p', runId: 'p-owner', at: 10, writer: owner })
      const unknown = yield* brief({ parent: 'p', child: 'c', from: null, at: 12, runId: 'c-1' })
      assert.isFalse(yield* ownersAlone('c'))
      const elsewhere = yield* brief({ parent: 'p', child: 'c2', from: 'c-1', at: 14, runId: 'c2-1' })
      assert.isFalse(yield* vouches({ thread: 'c2', writer: delegation('p'), messageId: elsewhere.id }), 'a run of another thread')
      const known = yield* brief({ parent: 'p', child: 'c3', from: 'p-owner', at: 16, runId: 'c3-1' })
      assert.isTrue(yield* vouches({ thread: 'c3', writer: delegation('p'), messageId: known.id }))
      assert.isFalse(yield* vouches({ thread: 'c3', writer: delegation('p'), messageId: unknown.id }), 'a brief of another helper')
      assert.isFalse(yield* vouches({ thread: 'c3', writer: { id: 'delegation:p', kind: 'agent' }, messageId: known.id }))
      assert.isFalse(yield* vouches({ thread: 'c3', writer: delegation('q'), messageId: known.id }))
      assert.isFalse(yield* vouches({ thread: 'c3', writer: delegation('p'), messageId: known.id, person: { id: 'guest', kind: 'human' } }))
    }).pipe(Effect.provide(platform)),
  )

  it.effect(`follows a chain of helpers, judging each brief by its own run, and stops after ${maxVouchHops} hops`, () =>
    Effect.gen(function* () {
      const { turn, brief, ownersAlone } = yield* world
      yield* turn({ thread: 't0', runId: 't0-run', at: 10, writer: owner })
      for (let at = 1; at <= maxVouchHops + 1; at += 1)
        yield* brief({ parent: `t${at - 1}`, child: `t${at}`, from: `t${at - 1}-run`, at: 10 + at * 10, runId: `t${at}-run` })
      assert.isTrue(yield* ownersAlone('t1'))
      assert.isTrue(yield* ownersAlone(`t${maxVouchHops}`))
      assert.isFalse(yield* ownersAlone(`t${maxVouchHops + 1}`))
    }).pipe(Effect.provide(platform)),
  )
})
