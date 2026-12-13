// @vitest-environment happy-dom
import { HtmlLocator, HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import Island, { Holds, HoldsMessage, HoldsNoDeps, LoadHolds } from '../src/ui/holds.ts'
import { threadHoldsCommand, threadHoldsPanel } from '../src/ui-metadata.ts'

/**
 * Archive holds is the threads plugin's own panel kind, opened on the focused thread by `page.threads.holds`: the shell
 * carries none of it (plans/work/composition-from-profiles.md, chunk 3e).
 */

const goal = { by: 'goals', reason: 'An open goal: Ship the release notes.', hint: 'Finish or close the goal.' }

describe('Archive holds is the threads plugin’s panel', () => {
  it('is a per-thread panel kind drawn by the plugin’s island, opened by its page command', () => {
    assert.deepInclude(threadHoldsPanel, { plugin: 'threads', id: 'threads.holds', multiple: true, instanceKey: 'threadId' })
    assert.deepStrictEqual(threadHoldsPanel.source, { _tag: 'Island', module: '@notrecode/threads/ui/holds' })
    assert.deepStrictEqual(threadHoldsCommand.run, { _tag: 'OpenPanel', kind: 'threads.holds', params: { threadId: '{threadId}' } })
    assert.isTrue(threadHoldsCommand.needsThread)
    assert.strictEqual(Island.component, Holds)
  })

  it.effect('lists each plugin’s hold with its reason and how to release it', () =>
    Effect.gen(function* () {
      const scene = yield* HtmlScene.make(HoldsNoDeps, {})
      scene.resolve(LoadHolds, HoldsMessage.Loaded({ threadId: 't1', holds: [goal] }))
      scene.expect(Locator.attr('data-thread-hold', 'goals')).toHaveText(/Finish or close the goal/u)
      scene.expect(Locator.attr('data-holds', '1')).toExist()
    }),
  )

  it.effect('a thread nothing holds says so', () =>
    Effect.gen(function* () {
      const scene = yield* HtmlScene.make(HoldsNoDeps, {})
      scene.resolve(LoadHolds, HoldsMessage.Loaded({ threadId: 't1', holds: [] }))
      scene.expect(Locator.attr('data-thread-holds-empty', '')).toHaveText(/No plugin reports an archive hold/u)
    }),
  )

  // Writing-plugins rule 7: two panels of the kind (two threads) keep their own read and their own failure.
  it.effect('two panels keep their own state: a failed read in one leaves the other’s holds alone', () =>
    Effect.gen(function* () {
      const first = yield* HtmlScene.make(HoldsNoDeps, {})
      const second = yield* HtmlScene.make(HoldsNoDeps, {})
      first.resolve(LoadHolds, HoldsMessage.Failed({ message: 'boom' }))
      second.resolve(LoadHolds, HoldsMessage.Loaded({ threadId: 't2', holds: [goal] }))
      first.expect(HtmlLocator.role('alert')).toExist()
      second.expect(HtmlLocator.role('alert')).toBeAbsent()
      second.expect(Locator.attr('data-thread-hold', 'goals')).toExist()
      first.expect(Locator.attr('data-thread-hold', 'goals')).toBeAbsent()
    }),
  )
})
