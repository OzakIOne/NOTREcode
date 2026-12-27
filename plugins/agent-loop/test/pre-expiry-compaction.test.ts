import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { agent, human } from '@notrecode/kernel-test/invocation'
import type { ModelRequest } from '@notrecode/models/contracts'
import { messagesSend, threadsCreate } from '@notrecode/threads/contracts'
import { Deferred, Duration, Effect, type Scope } from 'effect'
import { TestClock } from 'effect/testing'
import { makePreExpiryCompactor, PreExpiryCache } from '../src/pre-expiry-compaction.ts'
import { agentRun } from '../src/index.ts'
import type { AgentLoopSettings } from '../src/settings-contracts.ts'
import { resolveSettings } from '../src/settings.ts'
import { scratch, session } from './harness.ts'

const model = 'scripted/default'
const alice = human('alice')
/** The thread's own agent, posting seeded answers without running a turn. */
const coder = agent('agent:default', { onBehalfOf: alice.participant })

/** Boots the local runtime profile on a temp home, as `compaction.test.ts` does. */
const live = <A, E>(name: string, test: () => Effect.Effect<A, E, NodeServices.NodeServices | Scope.Scope>) =>
  it.live(name, () => Effect.scoped(Effect.provide(test(), NodeServices.layer)), 10_000)

const resolved = (settings: AgentLoopSettings) => resolveSettings(settings).promptCache

describe('pre-expiry compaction', () => {
  it('is off by default, root-only, past 300k tokens, and times itself from the shared warm lifetime table', () => {
    assert.isFalse(resolved({}).preExpiryOn)
    assert.strictEqual(resolved({ promptCache: { preExpiryCompaction: { enabled: true } } }).preExpiryMinTokens, PreExpiryCache.minTokens)
    assert.strictEqual(
      resolved({ promptCache: { preExpiryCompaction: { enabled: true }, warm: { lifetimes: { 'anthropic/*': 1800 } } } }).lifetime('anthropic/claude-opus-5-5'),
      1_800_000,
      'the per-provider lifetime is the same setting promptCache.warm reads',
    )
    assert.isUndefined(
      resolved({ promptCache: { enabled: false, preExpiryCompaction: { enabled: true } } }).lifetime('anthropic/claude-opus-5-5'),
      'caching off means no lifetime to race',
    )

    const due = (overrides: Partial<Parameters<typeof PreExpiryCache.lifetime>[0]>) =>
      PreExpiryCache.lifetime({ enabled: true, ancestors: 0, promptTokens: 400_000, minTokens: PreExpiryCache.minTokens, lifetime: 1_800_000, ...overrides })
    assert.strictEqual(due({}), 1_800_000, 'a root thread past the floor on a known lifetime')
    assert.isUndefined(due({ enabled: false }), 'off by default')
    assert.isUndefined(due({ ancestors: 1 }), 'never a subagent thread: it rarely comes back, so the call costs more than the miss')
    assert.isUndefined(due({ promptTokens: 299_999 }), 'a thread under 300k is left alone')
    assert.isUndefined(due({ lifetime: undefined }), 'a model no lifetime pattern names is never compacted')
  })

  it('lands a lead before the lifetime ends, so the summary still reads the cache the thread wrote', () => {
    assert.strictEqual(PreExpiryCache.due(1_800_000), 1_620_000, '30-minute cache: 3 minutes of lead')
    assert.strictEqual(PreExpiryCache.due(300_000), 270_000, '5-minute cache: 30 seconds of lead')
    assert.strictEqual(PreExpiryCache.due(3_600_000), 3_420_000, '1-hour TTL: the lead is capped at 3 minutes')
  })

  it.effect('compacts once per idle stretch and a new step cancels it', () =>
    Effect.gen(function* () {
      const runs: Array<string> = []
      const compacted = Deferred.makeUnsafe<void>()
      const compactor = yield* makePreExpiryCompactor(input =>
        Effect.sync(() => {
          runs.push(input.threadId)
          Deferred.doneUnsafe(compacted, Effect.void)
        }),
      )
      yield* compactor.arm({ threadId: 'root', agent: 'default', model: 'anthropic/claude-opus-5-5', as: alice, reader: undefined, lifetime: 1_800_000 })
      yield* TestClock.adjust(Duration.minutes(26))
      assert.deepStrictEqual(runs, [], 'not before the lead')
      yield* TestClock.adjust(Duration.minutes(1))
      yield* Deferred.await(compacted)
      assert.deepStrictEqual(runs, ['root'], 'once, at 27 minutes of idle time')
      yield* TestClock.adjust(Duration.hours(2))
      assert.deepStrictEqual(runs, ['root'], 'a finished idle stretch is not compacted again')

      const cancelled = Deferred.makeUnsafe<void>()
      const second = yield* makePreExpiryCompactor(() => Effect.sync(() => Deferred.doneUnsafe(cancelled, Effect.void)))
      yield* second.arm({ threadId: 'other', agent: 'default', model: 'anthropic/claude-opus-5-5', as: alice, reader: undefined, lifetime: 1_800_000 })
      yield* TestClock.adjust(Duration.minutes(10))
      yield* second.disarm('other')
      yield* TestClock.adjust(Duration.hours(1))
      assert.isFalse(Deferred.isDoneUnsafe(cancelled), 'the next step refreshed the cache, so no compaction runs')
    }),
  )

  live('a long root thread compacts itself before its cache expires, while ordinary compaction would not run', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const summarized = Deferred.makeUnsafe<ModelRequest>()
      yield* session(
        {
          home: dirs.home,
          workspace: dirs.workspace,
          agentLoop: {
            agents: [{ id: 'default', model, tools: [] }],
            // A 100 000-token window above a two-exchange thread: ordinary compaction never reaches its threshold, so a
            // summary can only come from the forced pre-expiry path.
            compaction: { contextWindow: 100_000, threshold: 0.9, keepRecentTurns: 1, pruneMinChars: 200 },
            promptCache: { preExpiryCompaction: { enabled: true, minTokens: 0 }, warm: { lifetimes: { 'scripted/*': 1 } } },
          },
          turns: [
            { text: ['answer one'] },
            request => {
              Deferred.doneUnsafe(summarized, Effect.succeed(request))
              return { text: ['SUMMARY-ONE'] }
            },
          ],
        },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const thread = yield* kernel.invoke(threadsCreate, { title: 'idle long' })
          // Two older exchanges, posted directly with their own correlation ids, then one real turn: the idle compaction
          // then has a head to summarize.
          for (const index of [0, 1]) {
            yield* kernel
              .invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: `OLDER-${index}` }] })
              .pipe(withInvocation({ ...alice, correlationId: `seed-${index}/ask` }))
            yield* kernel
              .invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: `ANSWER-${index}` }] })
              .pipe(withInvocation({ ...coder, correlationId: `seed-${index}/answer` }))
          }
          yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: 'third question' }] })
          assert.strictEqual((yield* kernel.invoke(agentRun, { threadId: thread.id, wait: true })).state, 'completed')
          assert.isFalse(Deferred.isDoneUnsafe(summarized), 'nothing compacted during the turn: only the idle strategy can')
          const summary = yield* Deferred.await(summarized)
          assert.strictEqual(summary.purpose, 'compaction', 'the idle summary is the compaction call')
          assert.strictEqual(summary.cache?.key, thread.id, 'and it reads the thread prefix the step cached')
          const transcript = summary.messages.at(-1)
          assert.include(transcript?.role === 'user' ? transcript.content : '', 'OLDER-0', 'the idle compaction folds the older turns')
        }),
      )
    }),
  )
})
