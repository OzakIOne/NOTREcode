import { HtmlLocator, HtmlScene } from '@effect/ui/html/testing'
import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import Island, { ApprovalMode, ApprovalModeNoDeps, ApprovalModeMessage, LoadMode } from '../src/ui/approval-mode.ts'
import { approvalModePanel, approvalModeChip, approvalModeMeterChip } from '../src/ui-metadata.ts'

/**
 * Approval mode is the tools-core plugin's own panel kind (audit finding 3): one per thread, read from the panel's `threadId`, contributed
 * from its `./ui/approval-mode` island under the id layouts and links already name, so the page carries none of it.
 */

describe('Approval mode is the tools-core plugin’s panel', () => {
  it('is a per-thread panel kind drawn by the plugin’s island', () => {
    assert.deepInclude(approvalModePanel, { plugin: 'tools-core', id: 'approval-mode', multiple: true })
    assert.deepStrictEqual(approvalModePanel.params, ['threadId'])
    assert.deepStrictEqual(approvalModePanel.source, { _tag: 'Island', module: '@notrecode/tools-core/ui/approval-mode' })
    assert.strictEqual(Island.component, ApprovalMode)
  })

  // Writing-plugins rule 7: two panels of the kind (two threads) keep their own read and their own failure.
  it.effect('two panels keep their own state: a failed read in one leaves the other’s answer alone', () =>
    Effect.gen(function* () {
      const first = yield* HtmlScene.make(ApprovalModeNoDeps, {})
      const second = yield* HtmlScene.make(ApprovalModeNoDeps, {})
      first.resolve(LoadMode, ApprovalModeMessage.Failed({ message: 'boom' }))
      second.resolve(LoadMode, ApprovalModeMessage.Loaded({ threadId: 't2', mode: null, source: null }))
      first.expect(HtmlLocator.role('alert')).toExist()
      second.expect(HtmlLocator.role('alert')).toBeAbsent()
    }),
  )
})

it('the Full access control pairs only its two responsive placements', () => {
  for (const [item, peer] of [
    [approvalModeChip, approvalModeMeterChip],
    [approvalModeMeterChip, approvalModeChip],
  ] as const) {
    assert.deepStrictEqual(item.hideable.peer, { slot: peer.slot, id: peer.id })
    assert.strictEqual(item.plugin, peer.plugin)
  }
})
