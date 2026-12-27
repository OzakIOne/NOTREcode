import { assert, describe, it } from '@effect/vitest'
import { budgetsPlugin } from '@notrecode/budgets'
import { withInvocation } from '@notrecode/kernel/invocation'
import { makeKernel } from '@notrecode/kernel/kernel'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { modelsPlugin, scriptedModels } from '@notrecode/models'
import { Effect } from 'effect'
import { improveProposals, improveRecord, improveRetro, improveRetros } from '../src/contracts.ts'
import { makeSelfImprovePlugin } from '../src/index.ts'
import { database, inThread } from './harness.ts'

const retryKey = 'reported:retry-the-land'

/** Six events over three threads: recurring by the default thresholds (2 threads or 3 hits) and past `review.minEvents` (5). */
const recordFriction = (kernel: KernelShape) =>
  Effect.forEach(
    ['a', 'b', 'c', 'd', 'e', 'f'],
    thread =>
      kernel
        .invoke(improveRecord, { kind: 'reported', key: retryKey, excerpt: 'the land gate failed and the run was retried twice' })
        .pipe(withInvocation(inThread(thread))),
    { discard: true },
  )

const modelAnswer = JSON.stringify({
  proposals: [{ key: retryKey, target: 'test', title: 'Retry the land gate once', rationale: 'Every sample is a gate that failed on a flake.' }],
})

describe('retro', () => {
  it.effect('runs only when a person enables it, and records why it skipped until then', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([makeSelfImprovePlugin()])
      yield* recordFriction(kernel)
      const fire = yield* kernel.invoke(improveRetro, {})
      assert.strictEqual(fire.outcome, 'skipped')
      assert.strictEqual(fire.proposals, 0)
      assert.include(fire.reason ?? '', 'retro.enabled')
      assert.deepStrictEqual((yield* kernel.invoke(improveProposals, { status: 'all' })).proposals, [], 'a skipped retro proposes nothing')
      const { retros } = yield* kernel.invoke(improveRetros, {})
      assert.deepStrictEqual(
        retros.map(retro => [retro.outcome, retro.proposals, retro.model]),
        [['skipped', 0, null]],
        'the skip is a row a person can read, with its reason',
      )
    }).pipe(Effect.provide(database)),
  )

  it.effect('runs the review on a trigger fire, once per cooldown', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([
        makeSelfImprovePlugin({ review: { enabled: true, model: 'scripted/default' }, retro: { enabled: true } }),
        modelsPlugin({ usage: false }),
        scriptedModels({ turns: [{ text: [modelAnswer] }] }),
      ])
      yield* recordFriction(kernel)
      const fired = yield* kernel.invoke(improveRetro, {})
      assert.strictEqual(fired.outcome, 'ran')
      assert.strictEqual(fired.model, 'scripted/default')
      assert.deepStrictEqual(fired.reason, null)
      const [proposal] = (yield* kernel.invoke(improveProposals, { status: 'all' })).proposals
      assert.deepStrictEqual([proposal?.title, proposal?.source, proposal?.model], ['Retry the land gate once', 'model', 'scripted/default'])

      const again = yield* kernel.invoke(improveRetro, {})
      assert.strictEqual(again.outcome, 'skipped', 'the cooldown stops a loop that fires every few seconds')
      assert.include(again.reason ?? '', 'retro.cooldownMinutes')
      const { retros } = yield* kernel.invoke(improveRetros, {})
      assert.deepStrictEqual(
        retros.map(retro => retro.outcome),
        ['skipped', 'ran'],
        'newest first: what the last fire did and why the one before did nothing',
      )
    }).pipe(Effect.provide(database)),
  )

  it.effect('waits for review.minEvents new friction events instead of spending on every event', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([
        makeSelfImprovePlugin({ review: { enabled: true, model: 'scripted/default' }, retro: { enabled: true } }),
        modelsPlugin({ usage: false }),
        scriptedModels({ turns: [] }),
      ])
      yield* kernel.invoke(improveRecord, { kind: 'reported', key: retryKey, excerpt: 'one failure' }).pipe(withInvocation(inThread('a')))
      const early = yield* kernel.invoke(improveRetro, {})
      assert.strictEqual(early.outcome, 'skipped')
      assert.include(early.reason ?? '', 'review.minEvents')
    }).pipe(Effect.provide(database)),
  )

  it.effect('stops at the budget ceiling and records the reason instead of spending', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([
        makeSelfImprovePlugin({ review: { enabled: true, model: 'scripted/default' }, retro: { enabled: true, budgetId: 'self-improve-retro' } }),
        budgetsPlugin({ budgets: [{ id: 'self-improve-retro', scope: 'installation', metric: 'calls', window: 'day', limit: 0 }] }),
        modelsPlugin({ usage: false }),
        // No turns: a model call would fail, which is how the test sees that the ceiling stopped the retro before spending.
        scriptedModels({ turns: [] }),
      ])
      yield* recordFriction(kernel)
      const fire = yield* kernel.invoke(improveRetro, {})
      assert.strictEqual(fire.outcome, 'skipped')
      assert.include(fire.reason ?? '', 'self-improve-retro')
      assert.include(fire.reason ?? '', 'notre budgets set self-improve-retro')
      assert.strictEqual(fire.model, null)
      assert.deepStrictEqual((yield* kernel.invoke(improveProposals, { status: 'all' })).proposals, [])
      const { retros } = yield* kernel.invoke(improveRetros, {})
      assert.deepStrictEqual(
        retros.map(retro => [retro.outcome, retro.reason?.includes('self-improve-retro')]),
        [['skipped', true]],
      )
    }).pipe(Effect.provide(database)),
  )

  it.effect('fails closed when the ceiling it was told to respect cannot be read', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([
        makeSelfImprovePlugin({ review: { enabled: true, model: 'scripted/default' }, retro: { enabled: true, budgetId: 'self-improve-retro' } }),
        modelsPlugin({ usage: false }),
        scriptedModels({ turns: [] }),
      ])
      yield* recordFriction(kernel)
      const fire = yield* kernel.invoke(improveRetro, {})
      assert.strictEqual(fire.outcome, 'skipped')
      assert.include(fire.reason ?? '', 'budgets')
    }).pipe(Effect.provide(database)),
  )

  it.effect('does not spend when the budget it names is not there', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([
        makeSelfImprovePlugin({ review: { enabled: true, model: 'scripted/default' }, retro: { enabled: true, budgetId: 'self-improve-retro' } }),
        budgetsPlugin({ budgets: [] }),
        modelsPlugin({ usage: false }),
        scriptedModels({ turns: [{ text: [modelAnswer] }] }),
      ])
      yield* recordFriction(kernel)
      const fire = yield* kernel.invoke(improveRetro, {})
      assert.deepStrictEqual([fire.outcome, fire.model], ['skipped', null])
      assert.include(fire.reason ?? '', 'self-improve-retro')
    }).pipe(Effect.provide(database)),
  )
})
