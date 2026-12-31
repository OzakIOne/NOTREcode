import { assert, describe, it } from '@effect/vitest'
import { makeKernel } from '@notrecode/kernel/kernel'
import { temporaryDatabase } from '@notrecode/storage-test/database'
import { uiContributions } from '@notrecode/runtime-contracts/ui-contribution'
import { uiHostPlugin } from '@notrecode/runtime-contracts/ui-host'
import { Effect } from 'effect'
import { delegationPlugin } from '../src/index.ts'

/**
 * `delegation.inMessages` (zen mode): off, the turn footer’s subagent list and the results notice are not contributed at
 * all among the messages, so the timeline draws no row, no gap and no fallback text for a stored report; Status and the
 * Subagents card keep every child.
 */

const declared = (inMessages: boolean) =>
  Effect.gen(function* () {
    const kernel = yield* makeKernel([uiHostPlugin(), delegationPlugin({ inMessages })])
    const entries = yield* kernel.invoke(uiContributions, {})

    return entries.filter(entry => entry.plugin === 'delegation')
  }).pipe(Effect.scoped, Effect.provide(temporaryDatabase('delegation-in-messages.db')))

describe('delegation.inMessages', () => {
  it.effect('true contributes the turn footer list and the results notice, beside the dock row and the Subagents card', () =>
    Effect.gen(function* () {
      const entries = yield* declared(true)
      const ids = entries.map(entry => entry.id)
      assert.includeMembers(ids, ['delegation.turn', 'delegation.results', 'delegation.subagents', 'subagents'])
      const notice = entries.find(entry => entry.id === 'delegation.results')
      assert.isUndefined(notice?._tag === 'SlotItem' ? notice.silent : undefined)
    }),
  )

  it.effect(
    'false keeps the results part claimed but silent (its text is never prose), leaves the turn footer out, and keeps Status and the Subagents card',
    () =>
      Effect.gen(function* () {
        const entries = yield* declared(false)
        const ids = entries.map(entry => entry.id)
        assert.notInclude(ids, 'delegation.turn')
        assert.includeMembers(ids, ['delegation.results', 'delegation.subagents', 'subagents', 'delegation.subagents.body'])
        const notice = entries.find(entry => entry.id === 'delegation.results')
        assert.isTrue(notice?._tag === 'SlotItem' && notice.silent === true, 'the results part is claimed silently, so no raw text and no row')
      }),
  )
})
