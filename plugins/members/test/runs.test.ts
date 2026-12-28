import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import { assert, describe, it } from '@effect/vitest'
import { type Invocation, withInvocation } from '@notrecode/kernel/invocation'
import type { KernelShape } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { human } from '@notrecode/kernel-test/invocation'
import { awaitApproval, runKind, runsApprove, runsDecideMany, runsGet, runsList, runsPlugin, runsReject, runsStart } from '@notrecode/runs'
import { threadsPlugin } from '@notrecode/threads'
import { Effect, Schema } from 'effect'
import { membersAdd, orgsCreate, threadsShare, threadsUnshare } from '../src/contracts.ts'
import { makeMembersPlugin } from '../src/plugin.ts'
import { alice, bob, carol, createThread, database, dave, root } from './harness.ts'

const approvalKind = definePlugin({
  id: 'fixture-approval',
  version: '1.0.0',
  setup: Effect.succeed(
    runKind({
      kind: 'fixture.approval',
      description: 'Waits for a human approval, then completes.',
      input: Schema.Struct({ label: Schema.String }),
      output: Schema.Struct({ label: Schema.String }),
      run: input => Effect.as(awaitApproval(`approve ${input.label}`), input),
    }),
  ),
})

const guest = human('guest:inv_a:1')

/** Two threads of alice, one shared with everybody and a guest, one hers alone, each with a run that waits for a yes. */
const waiting = Effect.gen(function* () {
  const kernel = yield* makeKernelWithBus([threadsPlugin, runsPlugin(), approvalKind, makeMembersPlugin({ owners: ['root'] })])
  const runIn = (title: string) =>
    Effect.gen(function* () {
      const thread = yield* createThread(kernel, alice, title)
      const run = yield* kernel.invoke(runsStart, { kind: 'fixture.approval', input: { label: title }, threadId: thread.id }).pipe(withInvocation(alice))

      return { thread: thread.id, run: run.runId }
    })

  return { kernel, shared: yield* runIn('Shared'), secret: yield* runIn('Secret') }
})

const organized = Effect.gen(function* () {
  const made = yield* waiting
  const { kernel, shared, secret } = made
  yield* kernel.invoke(orgsCreate, { id: 'acme' }).pipe(withInvocation(root))
  for (const [participant, role] of [
    ['alice', 'member'],
    ['dave', 'member'],
    ['bob', 'viewer'],
  ] as const)
    yield* kernel.invoke(membersAdd, { org: 'acme', participant, role }).pipe(withInvocation(root))
  yield* kernel.invoke(threadsUnshare, { thread: secret.thread }).pipe(withInvocation(alice))
  yield* kernel.invoke(threadsShare, { thread: shared.thread, with: 'guest:inv_a:*', rights: ['read'] }).pipe(withInvocation(root))

  return made
})

const stateOf = (kernel: KernelShape, run: string) => Effect.map(kernel.invoke(runsGet, { runId: run }).pipe(withInvocation(root)), ({ state }) => state)

/** What answering these runs at once says: how each was answered, or the words of the refusal. */
const answers = (kernel: KernelShape, who: Invocation, runs: ReadonlyArray<string>, kind: 'approve' | 'reject' = 'approve') =>
  kernel.invoke(runsDecideMany, { decisions: runs.map(runId => ({ runId, kind })) }).pipe(
    withInvocation(who),
    Effect.match({
      onSuccess: ({ outcomes }) => outcomes.map(({ _tag }) => _tag).join(' '),
      onFailure: error => (error._tag === 'OperationDenied' ? error.reason : error._tag),
    }),
  )

const hidden = (run: string) => `there is no run ${run} you may name here; \`notre runs list\` shows the ones you read`

describe('members on runs', () => {
  it.live('several approvals are answered by who may approve in the thread of each', () =>
    Effect.gen(function* () {
      const { kernel, shared, secret } = yield* organized
      const both = [shared.run, secret.run]

      for (const kind of ['approve', 'reject'] as const) {
        assert.include(yield* answers(kernel, bob, [shared.run], kind), 'role viewer in acme does not allow runs.approve', 'a viewer reads it')
        assert.include(yield* answers(kernel, guest, [shared.run], kind), 'has no approve grant on that thread', 'a guest reads it')
        for (const who of [bob, dave, guest, carol]) {
          assert.strictEqual(yield* answers(kernel, who, [secret.run], kind), hidden(secret.run), who.participant.id)
          assert.strictEqual(yield* answers(kernel, who, ['nobody'], kind), hidden('nobody'), who.participant.id)
        }
        // One of them the caller may not answer, and none is.
        assert.strictEqual(yield* answers(kernel, dave, both, kind), hidden(secret.run))
      }
      for (const run of both) assert.strictEqual(yield* stateOf(kernel, run), 'waitingApproval')

      yield* kernel.invoke(threadsShare, { thread: shared.thread, with: 'guest:inv_a:*', rights: ['read', 'approve'] }).pipe(withInvocation(root))
      assert.strictEqual(yield* answers(kernel, guest, both), hidden(secret.run))
      assert.strictEqual(yield* answers(kernel, guest, [shared.run]), 'Answered')
      assert.strictEqual(yield* stateOf(kernel, shared.run), 'completed')
      assert.strictEqual(yield* answers(kernel, alice, [secret.run], 'reject'), 'Answered', 'the thread is hers')
    }).pipe(Effect.provide(database)),
  )

  it.live('one approval is answered by its name, and by who may approve in its thread', () =>
    Effect.gen(function* () {
      const { kernel, shared, secret } = yield* organized
      const said = <A, E extends { readonly _tag: string }, R>(asked: Effect.Effect<A, E, R>, who: Invocation) =>
        asked.pipe(
          withInvocation(who),
          Effect.match({ onSuccess: () => 'done', onFailure: error => ('reason' in error && typeof error.reason === 'string' ? error.reason : error._tag) }),
        )
      for (const who of [bob, dave, guest, carol])
        for (const answered of [kernel.invoke(runsApprove, { runId: secret.run }), kernel.invoke(runsReject, { runId: secret.run })])
          assert.notStrictEqual(yield* said(answered, who), 'done', who.participant.id)
      yield* kernel.invoke(runsApprove, { runId: shared.run }).pipe(withInvocation(dave))

      // One run waits now, in a thread dave cannot read.
      assert.strictEqual(yield* said(kernel.invoke(runsApprove, {}), dave), 'name the run you answer; `notre runs list` shows the ones you read')
      for (const who of [bob, guest, carol]) assert.notStrictEqual(yield* said(kernel.invoke(runsApprove, {}), who), 'done', who.participant.id)
      assert.strictEqual(yield* stateOf(kernel, secret.run), 'waitingApproval')
      assert.strictEqual(yield* said(kernel.invoke(runsApprove, {}), root), 'done', 'the owner of the installation reads every run')
      assert.strictEqual(yield* stateOf(kernel, secret.run), 'completed')
    }).pipe(Effect.provide(database)),
  )

  it.live('without an organization, approvals are open to the people of the installation, and to a guest by its thread', () =>
    Effect.gen(function* () {
      const { kernel, shared, secret } = yield* waiting
      assert.strictEqual(yield* answers(kernel, guest, [shared.run]), hidden(shared.run))
      yield* kernel.invoke(threadsShare, { thread: shared.thread, with: 'guest:inv_a:*', rights: ['read', 'approve'] }).pipe(withInvocation(root))
      assert.strictEqual(yield* answers(kernel, guest, [secret.run, shared.run]), hidden(secret.run))
      assert.strictEqual(yield* answers(kernel, guest, [shared.run]), 'Answered')
      assert.strictEqual(yield* answers(kernel, carol, [secret.run]), 'Answered')
    }).pipe(Effect.provide(database)),
  )

  it.live('a viewer follows a run but cannot approve it; a non-member cannot see it', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([threadsPlugin, runsPlugin(), approvalKind, makeMembersPlugin({ owners: ['root'] })])
      yield* kernel.invoke(orgsCreate, { id: 'acme' }).pipe(withInvocation(root))
      yield* kernel.invoke(membersAdd, { org: 'acme', participant: 'alice', role: 'member' }).pipe(withInvocation(root))
      yield* kernel.invoke(membersAdd, { org: 'acme', participant: 'bob', role: 'viewer' }).pipe(withInvocation(root))
      const thread = yield* createThread(kernel, alice)
      const run = yield* kernel.invoke(runsStart, { kind: 'fixture.approval', input: { label: 'ship' }, threadId: thread.id }).pipe(withInvocation(alice))
      assert.strictEqual(run.state, 'waitingApproval')

      assert.strictEqual((yield* kernel.invoke(runsGet, { runId: run.runId }).pipe(withInvocation(bob))).state, 'waitingApproval', 'the viewer reads the run')
      const refused = yield* Effect.flip(kernel.invoke(runsApprove, { runId: run.runId }).pipe(withInvocation(bob)))
      assert.isTrue(refused._tag === 'OperationDenied' && refused.reason.includes('role viewer in acme does not allow runs.approve'), JSON.stringify(refused))
      const hidden = yield* Effect.flip(kernel.invoke(runsGet, { runId: run.runId }).pipe(withInvocation(carol)))
      assert.strictEqual(hidden._tag, 'OperationDenied')
      assert.lengthOf(yield* kernel.invoke(runsList, {}).pipe(withInvocation(carol)), 0, 'the run list leaves out runs of threads carol cannot read')

      const approved = yield* kernel.invoke(runsApprove, { runId: run.runId }).pipe(withInvocation(alice))
      assert.isTrue(approved.recorded)
    }).pipe(Effect.provide(database)),
  )
})
