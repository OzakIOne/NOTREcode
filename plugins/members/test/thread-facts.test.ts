import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { CallerGrant, type Invocation, withInvocation } from '@notrecode/kernel/invocation'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { threadsPlugin } from '@notrecode/threads'
import { threadsArchive, threadsCreate, threadsFork, threadsList } from '@notrecode/threads/contracts'
import { threadsAtWork, threadsCounts, threadsCountsWatch, threadsFacts, threadsPlacementFacts, threadsReadable } from '@notrecode/threads/facts'
import { Effect, Stream } from 'effect'
import { membersAdd, membersRemove, orgsCreate, threadsShare, threadsUnshare } from '../src/contracts.ts'
import { makeMembersPlugin } from '../src/plugin.ts'
import { alice, bob, carol, createThread, database, dave, open, root, send } from './harness.ts'

const agentOf = (person: Invocation): Invocation => ({
  participant: { id: 'agent:default', kind: 'agent', onBehalfOf: person.participant },
  scope: {},
  correlationId: 'turn',
})
const guest: Invocation = { participant: { id: 'guest:inv_a:1', kind: 'human' }, scope: {}, correlationId: 'guest' }
const job: Invocation = { participant: { id: 'automation:questions-sweep', kind: 'automation' }, scope: {}, correlationId: 'sweep' }

/** Every thread works, as the agent loop would say of one with a running turn. */
const allWork = definePlugin({
  id: 'fixture-work',
  version: '1.0.0',
  setup: Effect.succeed([
    contribute(threadsFacts).finalize({
      name: 'work',
      map: output => Effect.succeed({ facts: output.facts.map(facts => ({ ...facts, state: 'working' as const })) }),
    }),
    contribute(threadsPlacementFacts).finalize({
      name: 'work',
      map: output => Effect.succeed({ facts: output.facts.map(facts => ({ ...facts, state: 'working' as const })) }),
    }),
  ]),
})

const kernelOf = makeKernelWithBus([threadsPlugin, makeMembersPlugin({ owners: ['root'] }), allWork])

const child = (kernel: KernelShape, parent: string, title: string) =>
  kernel.invoke(threadsCreate, { title, parent }).pipe(
    withInvocation(alice),
    Effect.tap(thread => send(kernel, thread.id, alice)),
  )

/**
 * Alice's threads: `Private` with a shared child, `Shared` with a private child and a shared one, and an archived private
 * one. Dave is a member with a thread of his own, bob a viewer; carol is in no organization.
 */
const threadsOf = (kernel: KernelShape) =>
  Effect.gen(function* () {
    const secret = yield* createThread(kernel, alice, 'Private')
    const shared = yield* createThread(kernel, alice, 'Shared')
    const old = yield* createThread(kernel, alice, 'Old')
    const daves = yield* createThread(kernel, dave, 'Dave’s')
    yield* Effect.forEach([secret, shared, old], thread => send(kernel, thread.id, alice))
    yield* send(kernel, daves.id, dave)
    const fromSecret = yield* child(kernel, secret.id, 'From private')
    const hidden = yield* child(kernel, shared.id, 'Private child')
    const seen = yield* child(kernel, shared.id, 'Shared child')
    yield* kernel.invoke(threadsArchive, { thread: old.id }).pipe(withInvocation(alice))

    return { secret: secret.id, shared: shared.id, old: old.id, daves: daves.id, fromSecret: fromSecret.id, hidden: hidden.id, seen: seen.id }
  })

const acme = Effect.gen(function* () {
  const kernel = yield* kernelOf
  yield* kernel.invoke(orgsCreate, { id: 'acme', name: 'Acme' }).pipe(withInvocation(root))
  for (const [participant, role] of [
    ['alice', 'member'],
    ['dave', 'member'],
    ['bob', 'viewer'],
  ] as const)
    yield* kernel.invoke(membersAdd, { org: 'acme', participant, role }).pipe(withInvocation(root))
  const ids = yield* threadsOf(kernel)
  yield* Effect.forEach([ids.secret, ids.old, ids.hidden], thread => kernel.invoke(threadsUnshare, { thread }).pipe(withInvocation(alice)))
  // A child is as private as the thread it was made from until somebody shares it.
  yield* kernel.invoke(threadsShare, { thread: ids.fromSecret }).pipe(withInvocation(alice))

  return { kernel, ids }
})

const sorted = (threads: ReadonlyArray<string>) => threads.toSorted()

/** What `who` reads of these threads through each read, and what the list shows them. */
const reads = (kernel: KernelShape, who: Invocation, ids: Readonly<Record<string, string>>) =>
  Effect.gen(function* () {
    const listed = yield* kernel.invoke(threadsList, {})
    const facts = yield* kernel.invoke(threadsFacts, { threads: Object.values(ids) })
    const placed = yield* kernel.invoke(threadsPlacementFacts, {})
    const counts = yield* kernel.invoke(threadsCounts, {})
    const work = yield* kernel.invoke(threadsAtWork, {})

    return { listed: sorted(listed.threads.map(thread => thread.id)), facts: facts.facts, placed: placed.facts, counts, work: JSON.stringify(work) }
  }).pipe(withInvocation(who))

describe('the facts and counts of threads follow the right to read the thread', () => {
  it.effect('a thread nobody chose for goes by the one it was made from, as in the list, also when that one is made private later', () =>
    Effect.gen(function* () {
      const { kernel, ids } = yield* acme
      const made = [yield* child(kernel, ids.secret, 'Of the private one'), yield* child(kernel, ids.shared, 'Of the shared one')]
      const named = Object.fromEntries(made.map(thread => [thread.id, thread.id]))
      const sees = (who: Invocation) =>
        Effect.map(reads(kernel, who, named), ({ listed, facts }) => ({
          listed: made.map(thread => listed.includes(thread.id)),
          facts: made.map(thread => facts.some(row => row.thread === thread.id)),
        }))
      assert.deepStrictEqual(yield* sees(dave), { listed: [false, true], facts: [false, true] })
      assert.deepStrictEqual(yield* sees(alice), { listed: [true, true], facts: [true, true] })
      yield* kernel.invoke(threadsUnshare, { thread: ids.shared }).pipe(withInvocation(alice))
      assert.deepStrictEqual(yield* sees(dave), { listed: [false, false], facts: [false, false] })
    }).pipe(Effect.provide(database)),
  )

  it.effect('each caller gets the rows and the counts of the threads their list shows', () =>
    Effect.gen(function* () {
      const { kernel, ids } = yield* acme
      yield* kernel.invoke(threadsShare, { thread: ids.shared, with: 'guest:inv_a:*', rights: ['read'] }).pipe(withInvocation(root))
      const all = [ids.secret, ids.shared, ids.daves, ids.fromSecret, ids.hidden, ids.seen]
      const members = [ids.shared, ids.daves, ids.fromSecret, ids.seen]
      const cases = [
        { name: 'owner', who: root, expected: all, archived: 1 },
        { name: 'creator', who: alice, expected: all, archived: 1 },
        { name: 'member', who: dave, expected: members, archived: 0 },
        { name: 'viewer', who: bob, expected: members, archived: 0 },
        { name: 'agent of a member', who: agentOf(dave), expected: members, archived: 0 },
        { name: 'no organization', who: carol, expected: [], archived: 0 },
        { name: 'guest', who: guest, expected: [ids.shared], archived: 0 },
      ]
      for (const { archived, expected, name, who } of cases) {
        const read = yield* reads(kernel, who, ids)
        assert.deepStrictEqual(read.listed, sorted(expected), `${name}: the list`)
        assert.deepStrictEqual(sorted(read.facts.map(row => row.thread)), sorted(archived === 1 ? [...expected, ids.old] : expected), `${name}: threads.facts`)
        assert.deepStrictEqual(sorted(read.placed.map(row => row.thread)), sorted(expected), `${name}: threads.placementFacts`)
        assert.deepStrictEqual(
          { all: read.counts.all, archived: read.counts.archived, working: read.counts.working },
          { all: expected.length, archived, working: expected.length },
          `${name}: threads.counts`,
        )
        for (const thread of all) assert.strictEqual(read.work.includes(thread), expected.includes(thread), `${name}: threads.atWork`)
      }
    }).pipe(Effect.provide(database)),
  )

  it.effect('a row names its parent and counts its subagents only as far as the caller reads them', () =>
    Effect.gen(function* () {
      const { kernel, ids } = yield* acme
      const rowOf = (read: Effect.Success<ReturnType<typeof reads>>, thread: string) => ({
        parent: read.facts.find(row => row.thread === thread)?.parent,
        placed: read.placed.find(row => row.thread === thread)?.parent,
        subagents: read.facts.find(row => row.thread === thread)?.subagents,
      })
      const mine = yield* reads(kernel, alice, ids)
      assert.deepStrictEqual(rowOf(mine, ids.fromSecret), { parent: ids.secret, placed: ids.secret, subagents: 0 })
      assert.deepStrictEqual(rowOf(mine, ids.shared), { parent: null, placed: null, subagents: 2 })
      const theirs = yield* reads(kernel, dave, ids)
      assert.deepStrictEqual(rowOf(theirs, ids.fromSecret), { parent: null, placed: null, subagents: 0 })
      assert.deepStrictEqual(rowOf(theirs, ids.seen), { parent: ids.shared, placed: ids.shared, subagents: 0 })
      assert.deepStrictEqual(rowOf(theirs, ids.shared), { parent: null, placed: null, subagents: 1 })
      assert.notInclude(JSON.stringify(theirs), ids.secret)
      assert.notInclude(JSON.stringify(theirs), ids.hidden)
    }).pipe(Effect.provide(database)),
  )

  it.effect('a child and a fork somebody has read already go with the thread they were made from', () =>
    Effect.gen(function* () {
      const { kernel, ids } = yield* acme
      const { id: fork } = yield* kernel.invoke(threadsFork, { threadId: ids.shared }).pipe(withInvocation(alice))
      const made = { child: ids.seen, fork }
      const seen = (who: Invocation) =>
        Effect.gen(function* () {
          const read = yield* reads(kernel, who, made)
          const { threads } = yield* kernel.invoke(threadsReadable, { threads: Object.values(made) }).pipe(withInvocation(who))
          const placed = read.placed.filter(row => Object.values(made).includes(row.thread))

          return [read.facts.length, placed.length, threads.length, Object.values(made).filter(thread => read.work.includes(thread)).length]
        })
      assert.deepStrictEqual(yield* seen(dave), [2, 2, 2, 2])
      yield* kernel.invoke(threadsUnshare, { thread: ids.shared }).pipe(withInvocation(alice))
      assert.deepStrictEqual(yield* seen(dave), [0, 0, 0, 0])
      assert.deepStrictEqual(yield* seen(alice), [2, 2, 2, 2], 'the person who made them keeps them')
      yield* kernel.invoke(threadsShare, { thread: ids.shared }).pipe(withInvocation(alice))
      assert.deepStrictEqual(yield* seen(dave), [2, 2, 2, 2], 'open again with it')
    }).pipe(Effect.provide(database)),
  )

  it.effect('without an organization the owner and everyone else read every thread, as before', () =>
    Effect.gen(function* () {
      const kernel = yield* kernelOf
      const ids = yield* threadsOf(kernel)
      for (const who of [root, dave]) {
        const read = yield* reads(kernel, who, ids)
        assert.lengthOf(read.facts, 7)
        assert.lengthOf(read.placed, 6)
        assert.deepStrictEqual([read.counts.all, read.counts.archived], [6, 1])
        assert.strictEqual(read.facts.find(row => row.thread === ids.shared)?.subagents, 2)
      }
    }).pipe(Effect.provide(database)),
  )

  it.effect('a server job that acts for nobody places every thread; one that acts for a person, that person’s', () =>
    Effect.gen(function* () {
      const { kernel, ids } = yield* acme
      const placed = (who: Invocation) =>
        kernel.invoke(threadsPlacementFacts, {}).pipe(
          withInvocation(who),
          Effect.map(read => read.facts.length),
        )
      assert.strictEqual(yield* placed(job), 6)
      assert.strictEqual(yield* placed({ ...job, participant: { ...job.participant, onBehalfOf: dave.participant } }), 4)
      assert.strictEqual(
        yield* placed(job).pipe(Effect.provideService(CallerGrant, new Set<string>())),
        0,
        'a token is no server job, whatever it calls itself',
      )
      const elsewhere = 'notre://z6MkpTHR8VNsBxYAAWHut2Geadd9jSwuBV8xRoAnwWsdvktH/thread/shared-with-us'
      const kept = yield* kernel.invoke(threadsReadable, { threads: [elsewhere, 'no-such-thread', ids.secret, ids.shared] }).pipe(withInvocation(dave))
      assert.deepStrictEqual(kept.threads, [elsewhere, ids.shared])
    }).pipe(Effect.provide(database)),
  )

  // Real time: the counts gather changes for a quarter of a second before they count again.
  it.live('live counts start with the caller’s threads and follow each change of a thread or of a right', () =>
    Effect.gen(function* () {
      const { kernel, ids } = yield* acme
      const counts = yield* open(kernel.stream(threadsCountsWatch, {}).pipe(Stream.map(read => read.all)), dave)
      assert.strictEqual(yield* counts.take, 4, 'the first state')
      const added = yield* createThread(kernel, alice, 'Another')
      assert.strictEqual(yield* counts.take, 5, 'a shared thread made')
      yield* kernel.invoke(threadsUnshare, { thread: added.id }).pipe(withInvocation(alice))
      assert.strictEqual(yield* counts.take, 4, 'made private')
      yield* kernel.invoke(threadsShare, { thread: ids.secret, with: 'dave', rights: ['read'] }).pipe(withInvocation(alice))
      assert.strictEqual(yield* counts.take, 5, 'a right given')
      yield* kernel.invoke(threadsUnshare, { thread: ids.secret, with: 'dave' }).pipe(withInvocation(alice))
      assert.strictEqual(yield* counts.take, 4, 'a right taken away')
      yield* kernel.invoke(membersRemove, { org: 'acme', participant: 'dave', confirm: true }).pipe(withInvocation(root))
      assert.isBelow(yield* counts.take, 4, 'no member any more')
    }).pipe(Effect.provide(database)),
  )
})
