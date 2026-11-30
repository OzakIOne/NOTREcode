import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { contribute, defineOperation, definePlugin, Kernel } from '@maocode/kernel'
import { runsGet, runsMovePark, runsMoveResume } from '@maocode/runs/contracts'
import { type MessagePart, messagesList, messagesSend, threadsCreate } from '@maocode/threads/contracts'
import { Deferred, Effect, Ref, Schema } from 'effect'
import { agentRun } from '../src/index.ts'
import { scratch, session, settled } from './harness.ts'

/**
 * HH6, the native half (`plugins/agent-loop`): a durable agent turn declares the safe point it can be continued from
 * after each committed receipt — a model answer, then its tool results — so a machine move parks the turn there and
 * resumes it with the same run id. The declaration names the receipt the journal already holds, so a resumed turn
 * replays it instead of calling the model or the tool again.
 */

const fixtureGate = defineOperation({
  id: 'fixture.gate',
  kind: 'query',
  description: 'Waits until the test releases it, and counts how many times it really ran.',
  input: Schema.Struct({}),
  output: Schema.Struct({ waited: Schema.Boolean }),
})

/** The gate tool the turn calls: it counts each real call and blocks until the test releases it. */
const gateTool = (gates: { readonly reached: Deferred.Deferred<void>; readonly release: Deferred.Deferred<void>; readonly calls: Ref.Ref<number> }) =>
  definePlugin({
    id: 'fixture-gate',
    version: '1.0.0',
    operations: [fixtureGate],
    setup: Effect.succeed([
      contribute(fixtureGate).impl({
        name: 'gate',
        run: () =>
          Effect.andThen(
            Ref.update(gates.calls, count => count + 1),
            Effect.andThen(Deferred.succeed(gates.reached, undefined), Effect.andThen(Deferred.await(gates.release), Effect.succeed({ waited: true }))),
          ),
      }),
    ]),
  })

/** Two scripted steps: the model calls the gate, then answers once the call returned. */
const gatedTurn = {
  turns: [{ text: ['before the gate '], toolCalls: [{ name: 'fixture_gate', params: {} }] }, { text: ['after the gate'] }],
  agentLoop: { agents: [{ id: 'default', model: 'scripted/default', tools: ['fixture.gate'], approvalMode: 'inherit' as const }] },
}

const textsOf = (messages: ReadonlyArray<{ readonly parts: ReadonlyArray<MessagePart> }>) =>
  messages.flatMap(message => message.parts.flatMap(part => (part._tag === 'Text' ? [part.text] : [])))

describe('a native turn at its move safe point', () => {
  it.live('the turn declares its last committed receipt, parks there, and the resume continues it once', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const calls = yield* Ref.make(0)
      const gates = { reached: yield* Deferred.make<void>(), release: yield* Deferred.make<void>(), calls }
      yield* session(
        { ...gatedTurn, home: dirs.home, workspace: dirs.workspace, plugins: [gateTool(gates)] },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const thread = yield* kernel.invoke(threadsCreate, { title: 'move' })
          yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: 'Call the gate, then answer.' }] })
          const started = yield* kernel.invoke(agentRun, { threadId: thread.id, wait: false })
          const runId = started.runId

          // The gate is open: step 1's model answer committed and its call is in flight, so that receipt is the safe point.
          yield* Deferred.await(gates.reached)

          // A park requested mid-call cuts nothing and starts nothing: the run keeps going until the call's receipt commits.
          const park = yield* kernel.invoke(runsMovePark, { runId, moveId: 'mv-1' })
          assert.isFalse(park.parked, 'an in-flight tool call is not a safe point')
          assert.strictEqual((yield* kernel.invoke(runsGet, { runId })).state, 'running')

          yield* Deferred.succeed(gates.release, undefined)
          yield* settled(runId)
          const parked = yield* kernel.invoke(runsGet, { runId })
          assert.strictEqual(parked.state, 'paused')
          assert.strictEqual(parked.move?.phase, 'parked')
          assert.strictEqual(parked.move?.stage, 'receipt')
          assert.strictEqual(parked.move?.continuation?.lastReceipt, 'step:1:tool:0:fixture.gate', 'the tool receipt, not the model answer')
          // The committed continuation is the interpreter's, not just its journal: step 1 and the thread position it read.
          assert.strictEqual(parked.move?.continuation?.turn?.step, 1)
          assert.isNumber(parked.move?.continuation?.turn?.promptThrough)
          assert.isFalse(
            parked.activities.some(activity => activity.name === 'step:2:model'),
            'the next model call never started: the park landed between receipts',
          )

          const resumed = yield* kernel.invoke(runsMoveResume, { runId, moveId: 'mv-1' })
          assert.isTrue(resumed.resumed)
          const done = yield* kernel.invoke(runsGet, { runId })
          assert.strictEqual(done.state, 'completed', 'the same run id finished, not a new run')
          assert.strictEqual(done.redrives, 0, 'a planned move is not a restart redrive')
          assert.strictEqual(yield* Ref.get(calls), 1, 'the resumed turn replayed the tool receipt instead of calling the tool again')
          assert.strictEqual(done.activities.filter(activity => activity.name === 'step:2:model').length, 1)

          const page = yield* kernel.invoke(messagesList, { thread: thread.id, limit: 100 })
          assert.strictEqual(textsOf(page.messages).filter(text => text.includes('after the gate')).length, 1, 'the answer was posted once')
        }),
      )
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
