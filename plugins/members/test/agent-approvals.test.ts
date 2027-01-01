import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { type Invocation, withInvocation } from '@notrecode/kernel/invocation'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { exposeTools, toolsExposed } from '@notrecode/runtime-contracts/exposure'
import { threadsPlugin } from '@notrecode/threads'
import type { NotificationEvent } from '@notrecode/runtime-contracts/notifications'
import { personGateStandIn } from '@notrecode/runtime-contracts/person-only-testing'
import { Effect, Exit, Ref, Schema } from 'effect'
import { type ApprovalPolicy, membersAdd, orgsCreate, type Right, threadsAccess, threadsApprovalsSet, threadsShare, threadsUnshare } from '../src/contracts.ts'
import { makeMembersPlugin } from '../src/plugin.ts'
import { alice, bob, createThread, database, root } from './harness.ts'

/**
 * Multiplayer permission modes (plans/work/multiplayer.md D48): the person who shares a thread keeps full access, as
 * locally; a workspace change an agent makes in a turn someone else started asks first, by the thread's policy —
 * `everyone` (the default since the round 40 council: every other person's turn asks), `by-role` (a turn asks unless its
 * person may approve it themselves) or `nobody`.
 */

/** A workspace-changing tool, by the id the approval policy guards (tools-core's `fs.write`). */
const fsWrite = defineOperation({
  id: 'fs.write',
  kind: 'mutation',
  input: Schema.Struct({ path: Schema.String, content: Schema.String }),
  output: Schema.Struct({ written: Schema.Boolean }),
})

/** Another plugin's tool, known only by what it declares. */
const exportNotes = defineOperation({
  id: 'notes.export',
  kind: 'mutation',
  changesFiles: 'folder',
  input: Schema.Struct({ folder: Schema.String }),
  output: Schema.Struct({ files: Schema.Number }),
})
const summarizeNotes = defineOperation({
  id: 'notes.summarize',
  kind: 'mutation',
  changesFiles: { field: 'writeTo', onlyWhenNamed: true },
  input: Schema.Struct({ writeTo: Schema.optionalKey(Schema.String) }),
  output: Schema.Struct({ words: Schema.Number }),
})
const publishNotes = defineOperation({
  id: 'notes.publish',
  kind: 'mutation',
  asksAs: 'publishes notes',
  input: Schema.Struct({ site: Schema.String }),
  output: Schema.Struct({ pages: Schema.Number }),
})
const shareNotes = defineOperation({
  id: 'notes.share',
  kind: 'mutation',
  asksAs: { does: 'sends notes to another installation', elsewhere: 'to' },
  input: Schema.Struct({ to: Schema.String }),
  output: Schema.Struct({ shared: Schema.Number }),
})
/** Names a run: the thread it works in may be another installation's. */
const nudgeRun = defineOperation({
  id: 'notes.nudge',
  kind: 'mutation',
  asksAs: { does: 'writes to a run of another installation', elsewhere: 'runId' },
  input: Schema.Struct({ runId: Schema.String }),
  output: Schema.Struct({ nudged: Schema.Boolean }),
})
const notes = definePlugin({
  id: 'fixture-notes',
  version: '1.0.0',
  operations: [exportNotes, summarizeNotes, publishNotes, shareNotes, nudgeRun],
  setup: Effect.succeed([
    contribute(exportNotes).impl({ name: 'fixture', run: () => Effect.succeed({ files: 3 }) }),
    contribute(summarizeNotes).impl({ name: 'fixture', run: () => Effect.succeed({ words: 9 }) }),
    contribute(publishNotes).impl({ name: 'fixture', run: () => Effect.succeed({ pages: 2 }) }),
    contribute(shareNotes).impl({ name: 'fixture', run: () => Effect.succeed({ shared: 5 }) }),
    contribute(nudgeRun).impl({ name: 'fixture', run: () => Effect.succeed({ nudged: true }) }),
  ]),
})

class StoreClosed extends Schema.TaggedError<StoreClosed>()('StoreClosed', { message: Schema.String }) {}

/** Stands in for the runs plugin: kinds of runs, each with the operation that normally starts it. */
const runsStart = defineOperation({
  id: 'runs.start',
  kind: 'mutation',
  input: Schema.Struct({ kind: Schema.String, threadId: Schema.String }),
  output: Schema.Struct({ started: Schema.Boolean }),
})
const runsKinds = defineOperation({
  id: 'runs.kinds',
  kind: 'query',
  input: Schema.Struct({}),
  output: Schema.Array(Schema.Struct({ kind: Schema.String, startOperation: Schema.optionalKey(Schema.NullOr(Schema.String)) })),
})
const runsGet = defineOperation({
  id: 'runs.get',
  kind: 'query',
  input: Schema.Struct({ runId: Schema.String }),
  output: Schema.Struct({ runId: Schema.String, kind: Schema.String, threadId: Schema.String, input: Schema.Struct({}) }),
  error: StoreClosed,
})
const runsRetry = defineOperation({
  id: 'runs.retry',
  kind: 'mutation',
  input: Schema.Struct({ runId: Schema.String }),
  output: Schema.Struct({ started: Schema.Boolean }),
})
const runs = definePlugin({
  id: 'fixture-runs',
  version: '1.0.0',
  operations: [runsStart, runsRetry, runsKinds, runsGet],
  setup: Effect.succeed([
    contribute(runsStart).impl({ name: 'fixture', run: () => Effect.succeed({ started: true }) }),
    contribute(runsRetry).impl({ name: 'fixture', run: () => Effect.succeed({ started: true }) }),
    // A run is named `<kind>@<thread>`.
    contribute(runsGet).impl({
      name: 'fixture',
      run: ({ runId }) => {
        if (runId === 'run_unread') return Effect.fail(new StoreClosed({ message: 'the store is closed' }))
        const [kind = '', threadId = runId === 'run_there' ? 'notre://zThere/thread/t9' : 't2'] = runId.split('@')

        return Effect.succeed({ runId, kind, input: {}, threadId })
      },
    }),
    contribute(runsKinds).impl({
      name: 'fixture',
      run: () =>
        Effect.succeed([
          { kind: 'publishing', startOperation: 'notes.publish' },
          { kind: 'waiting', startOperation: null },
        ]),
    }),
  ]),
})

/** A tool of a plugin that says nothing of what it changes, and one the list of what asks nobody names. */
const labelTool = <const Id extends string>(id: Id) =>
  defineOperation({ id, kind: 'mutation', input: Schema.Struct({ name: Schema.String }), output: Schema.Struct({ done: Schema.Boolean }) })
const addLabel = labelTool('labels.add')
const writeTodos = labelTool('todos.write')
const labels = definePlugin({
  id: 'fixture-labels',
  version: '1.0.0',
  operations: [toolsExposed, addLabel, writeTodos],
  setup: Effect.succeed([
    contribute(toolsExposed).impl({ name: 'base', strength: 'default', run: () => Effect.succeed([]) }),
    exposeTools({ name: 'labels', entries: [addLabel, writeTodos].map(({ id }) => ({ _tag: 'Tool', operation: id })) }),
    ...[addLabel, writeTodos].map(operation => contribute(operation).impl({ name: 'fixture', run: () => Effect.succeed({ done: true }) })),
  ]),
})

const fixtureTools = definePlugin({
  id: 'fixture-fs',
  version: '1.0.0',
  operations: [fsWrite],
  setup: Effect.succeed([contribute(fsWrite).impl({ name: 'fixture', run: () => Effect.succeed({ written: true }) })]),
})

/** The agent's call in a turn `person` started on `thread`, as the agent loop makes it. */
const agentFor = (person: Invocation, thread: string): Invocation => ({
  participant: { id: 'agent:builder', kind: 'agent', onBehalfOf: person.participant },
  scope: { thread },
  correlationId: `turn-${person.participant.id}`,
})

/** The same call through the MCP server, from the command-line agent that carries `person`'s turn. */
const cliFor = (person: Invocation, thread: string): Invocation => ({
  participant: { id: 'mcp:claude-code', kind: 'mcp', onBehalfOf: person.participant },
  scope: { thread },
  correlationId: `cli-${person.participant.id}`,
})

/** Profiles as `participants.resolve` names them: the guest who joined as Lee. */
const participantsResolve = defineOperation({
  id: 'participants.resolve',
  kind: 'query',
  input: Schema.Struct({ ids: Schema.Array(Schema.String) }),
  output: Schema.Struct({ profiles: Schema.Array(Schema.Struct({ participant: Schema.String, name: Schema.String })) }),
})
const namedGuests = definePlugin({
  id: 'fixture-participants',
  version: '1.0.0',
  operations: [participantsResolve],
  setup: Effect.succeed([
    contribute(participantsResolve).impl({
      name: 'fixture',
      run: input => Effect.succeed({ profiles: input.ids.flatMap(id => (id === 'guest:inv_m:1' ? [{ participant: id, name: 'Lee' }] : [])) }),
    }),
  ]),
})

/** The sentence the card shows under the change: why it asks. */
const reasonOf = (exit: Exit.Exit<unknown, unknown>) => {
  const text = JSON.stringify(Exit.isFailure(exit) ? exit.cause : null)
  const found = /"reason":"([^"]*)"/u.exec(text)
  return found?.[1] ?? text
}

const human = (id: string): Invocation => ({ participant: { id, kind: 'human' }, scope: {}, correlationId: `corr-${id}` })
const pair = human('guest:inv_m:1')
const reviewer = human('guest:inv_r:1')

const write = (kernel: KernelShape, who: Invocation) => Effect.exit(kernel.invoke(fsWrite, { path: 'notes.txt', content: 'plan' }).pipe(withInvocation(who)))

const asked = (exit: Exit.Exit<unknown, unknown>) => Exit.isFailure(exit) && JSON.stringify(exit.cause).includes('ApprovalRequired')

const share = (kernel: KernelShape, thread: string, rights: ReadonlyArray<Right>, with_: string) =>
  kernel.invoke(threadsShare, { thread, with: with_, rights }).pipe(withInvocation(root))

const setUp = Effect.gen(function* () {
  const kernel = yield* makeKernelWithBus([threadsPlugin, fixtureTools, makeMembersPlugin({ owners: ['root'] })])
  const thread = (yield* createThread(kernel, root, 'Retries')).id
  yield* share(kernel, thread, ['read', 'queue', 'steer'], 'guest:inv_m:*')
  yield* share(kernel, thread, ['read', 'queue', 'steer', 'approve'], 'guest:inv_r:*')

  const setPolicy = (policy: ApprovalPolicy) => kernel.invoke(threadsApprovalsSet, { thread, policy }).pipe(withInvocation(root))
  return { kernel, thread, setPolicy }
})

describe('who must approve agent changes in a shared thread (multiplayer D48)', () => {
  it.effect('by role: a pair who cannot approve is asked, a reviewer who can is not, the sharer never', () =>
    Effect.gen(function* () {
      const { kernel, thread, setPolicy } = yield* setUp
      yield* setPolicy('by-role')
      assert.isTrue(asked(yield* write(kernel, agentFor(pair, thread))), "the pair's turn asks before it writes")
      assert.isTrue(Exit.isSuccess(yield* write(kernel, agentFor(reviewer, thread))), "the reviewer's turn writes: they could approve it themselves")
      assert.isTrue(Exit.isSuccess(yield* write(kernel, agentFor(root, thread))), "the sharer's turn writes as it would locally")
      assert.isTrue(Exit.isSuccess(yield* write(kernel, root)), 'a person calling the tool directly is not an agent change')
    }).pipe(Effect.provide(database)),
  )

  it.effect('a command-line agent’s call asks by whose turn it serves, as the native agent’s does', () =>
    Effect.gen(function* () {
      const { kernel, thread, setPolicy } = yield* setUp
      assert.isTrue(asked(yield* write(kernel, cliFor(pair, thread))))
      assert.isTrue(asked(yield* write(kernel, cliFor(human('unknown:turn-person'), thread))), 'a person nobody can name is another person')
      assert.isTrue(Exit.isSuccess(yield* write(kernel, cliFor(root, thread))), 'the sharer’s own turn runs')
      yield* setPolicy('by-role')
      assert.isTrue(asked(yield* write(kernel, cliFor(pair, thread))))
      assert.isTrue(Exit.isSuccess(yield* write(kernel, cliFor(reviewer, thread))))
    }).pipe(Effect.provide(database)),
  )

  it.effect('everyone, the default: every other person’s turn asks, the sharer’s still runs', () =>
    Effect.gen(function* () {
      const { kernel, thread } = yield* setUp
      assert.strictEqual((yield* kernel.invoke(threadsAccess, { thread }).pipe(withInvocation(root))).approvals, 'everyone')
      assert.isTrue(asked(yield* write(kernel, agentFor(pair, thread))))
      assert.isTrue(asked(yield* write(kernel, agentFor(reviewer, thread))), 'an approver’s own turn asks too')
      assert.isTrue(Exit.isSuccess(yield* write(kernel, agentFor(root, thread))), 'the sharer keeps full access')
    }).pipe(Effect.provide(database)),
  )

  it.effect('a tool of another plugin that declares it changes files asks too, and the question says so', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([threadsPlugin, notes, namedGuests, makeMembersPlugin({ owners: ['root'] })])
      const thread = (yield* createThread(kernel, root, 'Retries')).id
      yield* share(kernel, thread, ['read', 'queue', 'steer'], 'guest:inv_m:*')
      const run = (who: Invocation) => Effect.exit(kernel.invoke(exportNotes, { folder: 'out' }).pipe(withInvocation(who)))
      assert.strictEqual(reasonOf(yield* run(agentFor(pair, thread))), 'Lee started this turn. This thread asks before anyone else’s agent changes files.')
      assert.isTrue(Exit.isSuccess(yield* run(agentFor(root, thread))), 'the sharer keeps full access')
    }).pipe(Effect.provide(database)),
  )

  it.effect('a tool that says what it asks as asks in another person’s turn, one that writes only where it is told when it is told', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([threadsPlugin, notes, namedGuests, makeMembersPlugin({ owners: ['root'] })])
      const thread = (yield* createThread(kernel, root, 'Retries')).id
      yield* share(kernel, thread, ['read', 'queue', 'steer'], 'guest:inv_m:*')
      const publish = (who: Invocation) => Effect.exit(kernel.invoke(publishNotes, { site: 'blog' }).pipe(withInvocation(who)))
      assert.strictEqual(
        reasonOf(yield* publish(agentFor(pair, thread))),
        'Lee started this turn. This thread asks before anyone else’s agent publishes notes.',
      )
      assert.isTrue(Exit.isSuccess(yield* publish(agentFor(root, thread))), 'the sharer keeps full access')
      const shareWith = (to: string, who: Invocation) => Effect.exit(kernel.invoke(shareNotes, { to }).pipe(withInvocation(who)))
      assert.strictEqual(
        reasonOf(yield* shareWith('notre://zThere/agent/reviewer', agentFor(pair, thread))),
        'Lee started this turn. This thread asks before anyone else’s agent sends notes to another installation.',
      )
      assert.isTrue(Exit.isSuccess(yield* shareWith('agent:reviewer', agentFor(pair, thread))), 'an agent here is no other installation')
      assert.isTrue(Exit.isSuccess(yield* shareWith('notre://zThere/agent/reviewer', agentFor(root, thread))), 'the sharer keeps full access')
      const summarize = (input: typeof summarizeNotes.input.Type) =>
        Effect.exit(kernel.invoke(summarizeNotes, input).pipe(withInvocation(agentFor(pair, thread))))
      assert.isTrue(Exit.isSuccess(yield* summarize({})), 'it writes no file')
      assert.strictEqual(reasonOf(yield* summarize({ writeTo: 'out.md' })), 'Lee started this turn. This thread asks before anyone else’s agent changes files.')
    }).pipe(Effect.provide(database)),
  )

  it.effect('a run that works in a thread of another installation asks in another person’s turn, a run here does not', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([threadsPlugin, notes, runs, namedGuests, makeMembersPlugin({ owners: ['root'] })])
      const thread = (yield* createThread(kernel, root, 'Retries')).id
      yield* share(kernel, thread, ['read', 'queue', 'steer'], 'guest:inv_m:*')
      const nudge = (runId: string, who: Invocation) => Effect.exit(kernel.invoke(nudgeRun, { runId }).pipe(withInvocation(who)))
      for (const run of ['run_there', 'run_unread'])
        assert.strictEqual(
          reasonOf(yield* nudge(run, agentFor(pair, thread))),
          'Lee started this turn. This thread asks before anyone else’s agent writes to a run of another installation.',
          run,
        )
      assert.isTrue(Exit.isSuccess(yield* nudge('run_here', agentFor(pair, thread))))
      assert.isTrue(Exit.isSuccess(yield* nudge('run_there', agentFor(root, thread))), 'the sharer keeps full access')
    }).pipe(Effect.provide(database)),
  )

  it.effect('a run an agent starts or retries in another person’s turn asks like the operation that starts its kind', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([threadsPlugin, notes, runs, namedGuests, makeMembersPlugin({ owners: ['root'] })])
      const thread = (yield* createThread(kernel, root, 'Retries')).id
      yield* share(kernel, thread, ['read', 'queue', 'steer'], 'guest:inv_m:*')
      const start = (kind: string, who: Invocation) => Effect.exit(kernel.invoke(runsStart, { kind, threadId: thread }).pipe(withInvocation(who)))
      assert.strictEqual(
        reasonOf(yield* start('publishing', agentFor(pair, thread))),
        'Lee started this turn. This thread asks before anyone else’s agent starts a run that publishes notes.',
      )
      assert.isTrue(Exit.isSuccess(yield* start('waiting', agentFor(pair, thread))), 'nothing asks before this kind')
      assert.isTrue(Exit.isSuccess(yield* start('publishing', agentFor(root, thread))), 'the sharer keeps full access')

      const other = (yield* createThread(kernel, root, 'Notes')).id
      yield* share(kernel, other, ['read', 'queue', 'steer'], 'guest:inv_m:*')
      const retry = (kind: string, who: Invocation, where = other) =>
        Effect.exit(kernel.invoke(runsRetry, { runId: `${kind}@${where}` }).pipe(withInvocation(who)))
      assert.strictEqual(
        reasonOf(yield* retry('publishing', agentFor(pair, thread))),
        'Lee started this turn. This thread asks before anyone else’s agent goes on with a run that publishes notes.',
      )
      assert.isTrue(Exit.isSuccess(yield* retry('waiting', agentFor(pair, thread))), 'nothing asks before this kind')
      assert.isTrue(Exit.isSuccess(yield* retry('publishing', agentFor(pair, thread), thread)), 'a run of the turn’s own thread')
      assert.isTrue(Exit.isSuccess(yield* retry('publishing', agentFor(root, thread))), 'the sharer keeps full access')
    }).pipe(Effect.provide(database)),
  )

  it.effect('a tool that says nothing of what it changes asks in another person’s turn, one the list names does not', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([threadsPlugin, labels, namedGuests, makeMembersPlugin({ owners: ['root'] })])
      const thread = (yield* createThread(kernel, root, 'Retries')).id
      yield* share(kernel, thread, ['read', 'queue', 'steer'], 'guest:inv_m:*')
      const add = (who: Invocation) => Effect.exit(kernel.invoke(addLabel, { name: 'red' }).pipe(withInvocation(who)))
      assert.strictEqual(
        reasonOf(yield* add(agentFor(pair, thread))),
        'Lee started this turn. This thread asks before anyone else’s agent uses a tool that changes something.',
      )
      assert.isTrue(Exit.isSuccess(yield* add(agentFor(root, thread))), 'the sharer keeps full access')
      const plan = yield* Effect.exit(kernel.invoke(writeTodos, { name: 'red' }).pipe(withInvocation(agentFor(pair, thread))))
      assert.isFalse(asked(plan), 'an agent plans its own work unasked')
    }).pipe(Effect.provide(database)),
  )

  // Owner round 44: the card's why names the person and what the agent wants in plain words, never an operation id.
  it.effect('the reason names whose turn it is and what it would change, in plain words', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([threadsPlugin, fixtureTools, namedGuests, makeMembersPlugin({ owners: ['root'] })])
      const thread = (yield* createThread(kernel, root, 'Retries')).id
      yield* share(kernel, thread, ['read', 'queue', 'steer'], 'guest:inv_m:*')
      yield* share(kernel, thread, ['read', 'queue', 'steer'], 'guest:inv_x:*')
      const lee = reasonOf(yield* write(kernel, agentFor(pair, thread)))
      assert.strictEqual(lee, 'Lee started this turn. This thread asks before anyone else’s agent changes files.')
      // Nobody's profile: the person stays unnamed rather than shown as an id.
      const unnamed = reasonOf(yield* write(kernel, agentFor(human('guest:inv_x:1'), thread)))
      assert.strictEqual(unnamed, 'Someone else started this turn. This thread asks before anyone else’s agent changes files.')
      yield* kernel.invoke(threadsApprovalsSet, { thread, policy: 'by-role' }).pipe(withInvocation(root))
      assert.strictEqual(
        reasonOf(yield* write(kernel, agentFor(pair, thread))),
        'Lee started this turn. This thread asks before the agent of someone who cannot approve changes files.',
      )
    }).pipe(Effect.provide(database)),
  )

  it.effect('nobody: everyone’s turn runs like the sharer’s', () =>
    Effect.gen(function* () {
      const { kernel, thread, setPolicy } = yield* setUp
      yield* setPolicy('nobody')
      assert.isTrue(Exit.isSuccess(yield* write(kernel, agentFor(pair, thread))))
      assert.isTrue(Exit.isSuccess(yield* write(kernel, agentFor(reviewer, thread))))
    }).pipe(Effect.provide(database)),
  )

  it.effect('in an organization, the member who created the thread is its sharer; a teammate who cannot approve is asked', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([threadsPlugin, fixtureTools, makeMembersPlugin({ owners: ['root'] })])
      yield* kernel.invoke(orgsCreate, { id: 'acme' }).pipe(withInvocation(root))
      yield* kernel.invoke(membersAdd, { org: 'acme', participant: 'alice', role: 'member' }).pipe(withInvocation(root))
      yield* kernel.invoke(membersAdd, { org: 'acme', participant: 'bob', role: 'member' }).pipe(withInvocation(root))
      const thread = (yield* createThread(kernel, alice, 'Deploy')).id
      // Private, so bob's member role adds nothing: his grant alone decides what he may do there.
      yield* kernel.invoke(threadsUnshare, { thread }).pipe(withInvocation(alice))
      yield* kernel.invoke(threadsShare, { thread, with: 'bob', rights: ['read', 'queue', 'steer'] }).pipe(withInvocation(alice))
      assert.isTrue(Exit.isSuccess(yield* write(kernel, agentFor(alice, thread))), 'the creator shares it and keeps full access')
      assert.isTrue(asked(yield* write(kernel, agentFor(bob, thread))), 'bob’s grant has no approve: his turn asks')
    }).pipe(Effect.provide(database)),
  )

  it.effect('the sharer’s own agent in full access changes the policy, and the sharer is told', () =>
    Effect.gen(function* () {
      const told = yield* Ref.make<ReadonlyArray<NotificationEvent>>([])
      const kernel = yield* makeKernelWithBus([
        threadsPlugin,
        fixtureTools,
        makeMembersPlugin({ owners: ['root'] }),
        personGateStandIn(true, event => Ref.update(told, notices => [...notices, event])),
      ])
      const thread = (yield* createThread(kernel, root, 'Retries')).id
      yield* kernel.invoke(threadsApprovalsSet, { thread, policy: 'nobody' }).pipe(withInvocation(agentFor(root, thread)))
      assert.strictEqual((yield* kernel.invoke(threadsAccess, { thread }).pipe(withInvocation(root))).approvals, 'nobody')
      assert.deepStrictEqual(
        (yield* Ref.get(told)).map(notice => notice.title),
        ['Your agent ran threads.approvals.set in full access'],
      )
    }).pipe(Effect.provide(database)),
  )

  it.effect('only a person who manages the thread changes its policy, never an agent', () =>
    Effect.gen(function* () {
      const { kernel, thread } = yield* setUp
      const byGuest = yield* Effect.exit(kernel.invoke(threadsApprovalsSet, { thread, policy: 'nobody' }).pipe(withInvocation(reviewer)))
      assert.isTrue(Exit.isFailure(byGuest), 'a guest without manage is refused')
      const byAgent = yield* Effect.exit(kernel.invoke(threadsApprovalsSet, { thread, policy: 'nobody' }).pipe(withInvocation(agentFor(root, thread))))
      assert.isTrue(Exit.isFailure(byAgent), 'an agent acting for the sharer is refused outside full access: a person decides who approves')
      const relayed = { ...root, participant: { ...root.participant, onBehalfOf: alice.participant } }
      const forAlice = yield* Effect.exit(kernel.invoke(threadsApprovalsSet, { thread, policy: 'nobody' }).pipe(withInvocation(relayed)))
      assert.isTrue(Exit.isFailure(forAlice), 'a person acting for another is refused as well')
      assert.strictEqual((yield* kernel.invoke(threadsAccess, { thread }).pipe(withInvocation(bob))).approvals, 'everyone')
    }).pipe(Effect.provide(database)),
  )
})
