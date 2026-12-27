import { assert, describe, it } from '@effect/vitest'
import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import { contribute } from '@notrecode/kernel/contribution'
import { withInvocation } from '@notrecode/kernel/invocation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { Effect } from 'effect'
import type { Thread } from '../src/contracts.ts'
import { emptyFacts, type ThreadCounts, threadsCounts, threadsPlacementFacts } from '../src/facts-contracts.ts'
import { threadsPlugin } from '../src/index.ts'
import { ThreadTally } from '../src/thread-counts.ts'
import { maxActiveSubagents, ThreadSections } from '../src/thread-sections.ts'
import { alice, createThread, database, send } from './harness.ts'

type CountsOver = Omit<Partial<ThreadCounts>, 'sections'> & { readonly sections?: Partial<ThreadCounts['sections']> }

const counts = (over: CountsOver = {}): ThreadCounts => {
  const sections = { 'needs-you': 0, pinned: 0, active: 0, waiting: 0, failed: 0, idle: 0, done: 0, ...over.sections }

  return {
    all: 0,
    archived: 0,
    pinned: 0,
    done: 0,
    unread: 0,
    answered: 0,
    working: 0,
    inLine: 0,
    waiting: 0,
    elsewhere: [],
    attention: 0,
    settleAfter: 1_000,
    waitingAfter: 2 * 60_000,
    activeSubagents: [],
    runningThreads: [],
    subagents: [],
    ...over,
    sections,
    needsYou: over.needsYou ?? ThreadSections.needsYouOf(sections),
  }
}

describe('ThreadTally', () => {
  it('adds every count but what works and waits, which stays by server, and keeps the settle delay of the server that draws the list', () => {
    const sections = { 'needs-you': 1, pinned: 1, active: 1, waiting: 0, failed: 1, idle: 1, done: 1 }
    const one = counts({ all: 6, archived: 2, pinned: 1, done: 1, unread: 3, answered: 2, working: 1, inLine: 2, waiting: 3, attention: 1, sections })
    const quiet = { ...one, working: 0, inLine: 0, waiting: 0 }
    const merged = ThreadTally.merge(one, [
      { name: 'build-box', counts: { ...one, settleAfter: 9 } },
      { name: 'quiet-box', counts: quiet },
    ])

    const mergedSections = { 'needs-you': 3, pinned: 3, active: 3, failed: 3, idle: 3, done: 3 }
    assert.deepStrictEqual(merged, {
      ...counts({
        all: 18,
        archived: 6,
        pinned: 3,
        done: 3,
        unread: 9,
        answered: 6,
        working: 1,
        inLine: 2,
        waiting: 3,
        attention: 3,
        sections: mergedSections,
      }),
      elsewhere: [{ name: 'build-box', working: 1, inLine: 2, waiting: 3 }],
    })
    assert.strictEqual(merged.needsYou, 6)
    assert.strictEqual(ThreadTally.merge(one, []), one)
  })

  it('adds each paired server’s needs-you and failed into needsYou', () => {
    const own = counts({ sections: { 'needs-you': 2, failed: 1 } })
    const paired = counts({ sections: { 'needs-you': 1, failed: 4 } })
    const merged = ThreadTally.merge(own, [{ name: 'build-box', counts: paired }])

    assert.strictEqual(merged.needsYou, 8)
    assert.strictEqual(merged.needsYou, merged.sections['needs-you'] + merged.sections.failed)
  })

  it('counts a shared thread list’s needs-you and failed rows into needsYou', () => {
    const sharedThread = (id: string): Thread => ({
      id,
      title: id,
      project: null,
      createdBy: { id: 'bob', kind: 'human', installation: null },
      createdAt: 1,
      updatedAt: 10,
      archivedAt: null,
      forkedFrom: null,
      importedFrom: null,
    })
    const shared = ThreadTally.ofShared({
      threads: [sharedThread('a'), sharedThread('b')],
      facts: [
        { ...emptyFacts('a'), state: 'waiting', waitingOn: 'question' },
        { ...emptyFacts('b'), state: 'failed' },
      ],
      open: [],
      now: 20,
      settleAfter: 1_000_000,
      waitingAfter: 2 * 60_000,
    })

    assert.strictEqual(shared.sections['needs-you'], 1)
    assert.strictEqual(shared.sections.failed, 1)
    assert.strictEqual(shared.needsYou, 2)
  })

  it.effect('threads.counts sums its own needs-you and failed sections into needsYou', () =>
    Effect.gen(function* () {
      let waitingThread = ''
      const fixture = definePlugin({
        id: 'fixture-needs-you',
        version: '1.0.0',
        setup: Effect.succeed([
          contribute(threadsPlacementFacts).finalize({
            name: 'fixture-needs-you',
            map: output =>
              Effect.succeed({
                facts: output.facts.map(fact =>
                  fact.thread === waitingThread ? { ...fact, state: 'waiting' as const, waitingOn: 'question' } : { ...fact, state: 'failed' as const },
                ),
              }),
          }),
        ]),
      })
      const kernel = yield* makeKernelWithBus([threadsPlugin, fixture])
      const asks = yield* createThread(kernel, { title: 'Asks' })
      const broke = yield* createThread(kernel, { title: 'Broke' })
      waitingThread = asks.id
      yield* send(kernel, asks.id, 'waiting on you')
      yield* send(kernel, broke.id, 'last turn failed')

      const counted = yield* kernel.invoke(threadsCounts, {}).pipe(withInvocation(alice))
      assert.strictEqual(counted.sections['needs-you'], 1)
      assert.strictEqual(counted.sections.failed, 1)
      assert.strictEqual(counted.needsYou, 2)
    }).pipe(Effect.provide(database)),
  )

  it('names at most as many active subagents as one server does', () => {
    const many = Array.from({ length: 80 }, (_, index) => ({ thread: `t${index}`, ancestors: [] }))
    const merged = ThreadTally.merge(counts({ activeSubagents: many }), [{ name: 'build-box', counts: counts({ activeSubagents: many }) }])
    assert.strictEqual(merged.activeSubagents.length, maxActiveSubagents)
    const running = ThreadTally.merge(counts({ runningThreads: many }), [{ name: 'build-box', counts: counts({ runningThreads: many }) }])
    assert.strictEqual(running.runningThreads.length, maxActiveSubagents)
  })
})
