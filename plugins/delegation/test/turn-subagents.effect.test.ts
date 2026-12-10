import { Subscription } from '@effect/ui'
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { IslandEvents } from '@maocode/web-plugin'
import { Effect } from 'effect'
import type { TurnChild } from '../src/contracts.ts'
import { turnSubagentsItem, turnSubagentsLiveItem } from '../src/ui-metadata.ts'
import turnSubagentsIsland, { LoadTurnSubagents, summaryOf, TurnSubagents, TurnSubagentsMessage, TurnSubagentsNoDeps } from '../src/ui/turn-subagents.ts'

/**
 * DSH's per-turn subagent rows under a finished turn (`timeline.turn.footer`): a summary in the run fold's words, then
 * one row per subagent with a glyph by state, its task, its outcome or a live elapsed time, and a press that opens it.
 */

const base = { startedAt: 1_000, finishedAt: null, result: null } as const
const delegated: TurnChild = {
  ...base,
  source: 'maocode',
  id: 'run-a',
  task: 'Count the apples',
  state: 'finished',
  result: 'apples: 3',
  finishedAt: 9_000,
  threadId: 'child-a',
  callId: null,
}
const crashed: TurnChild = {
  ...base,
  source: 'maocode',
  id: 'run-b',
  task: 'Count the pears',
  state: 'failed',
  result: 'model refused',
  finishedAt: 4_000,
  threadId: 'child-b',
  callId: null,
}
const cli: TurnChild = {
  ...base,
  source: 'cli',
  id: 'toolu_1',
  task: 'Map the delegation plugin',
  state: 'running',
  threadId: null,
  callId: 'toolu_1',
}

const row = (id: string) => Locator.attr('data-turn-subagent', id)
const part = (id: string, value: string) => Locator.inside(row(id), Locator.attr('data-part', value))

const loaded = (rows: ReadonlyArray<TurnChild>) =>
  Effect.gen(function* () {
    const s = yield* HtmlScene.make(TurnSubagentsNoDeps, {})
    s.expectHas(LoadTurnSubagents.make()).resolve(LoadTurnSubagents, TurnSubagentsMessage.Loaded({ threadId: 'parent', rows, now: 66_000 }))
    return s
  })

describe('the subagents under a turn', () => {
  it.effect("its slot items are a turn footer and a running turn's line, and the module is the provided component", () =>
    Effect.sync(() => {
      assert.deepStrictEqual(turnSubagentsItem, {
        _tag: 'SlotItem',
        plugin: 'delegation',
        slot: 'timeline.turn.footer',
        id: 'delegation.turn',
        title: 'Subagents of this turn',
        source: { _tag: 'Island', module: '@maocode/delegation/ui/turn-subagents' },
      })
      assert.deepStrictEqual(
        [turnSubagentsLiveItem.slot, turnSubagentsLiveItem.id, turnSubagentsLiveItem.source],
        ['timeline.turn.live', 'delegation.turn.live', turnSubagentsItem.source],
        'the same list under a running turn',
      )
      assert.strictEqual(turnSubagentsIsland.component, TurnSubagents)
      assert.strictEqual(turnSubagentsIsland.events, IslandEvents)
    }),
  )

  it.effect('the summary names the total, then problems, then routine counts', () =>
    Effect.sync(() => {
      assert.strictEqual(summaryOf([delegated, crashed, cli]), '3 subagents · 1 failed · 1 running · 1 finished')
      assert.strictEqual(summaryOf([delegated]), '1 subagent · 1 finished')
    }),
  )

  it.effect('each row: state, task, outcome or a live elapsed time that ticks', () =>
    Effect.gen(function* () {
      const s = yield* loaded([delegated, crashed, cli])
      s.expect(Locator.attr('data-part', 'summary')).toHaveText('3 subagents · 1 failed · 1 running · 1 finished')
      s.expect(row('run-a')).toHaveAttribute('data-state', 'finished')
      s.expect(part('run-a', 'task')).toHaveText('Count the apples')
      s.expect(part('run-a', 'outcome')).toHaveText('apples: 3')
      s.expect(row('run-b')).toHaveAttribute('data-state', 'failed')
      s.expect(part('run-b', 'outcome')).toHaveText('model refused')
      s.expect(part('toolu_1', 'outcome')).toHaveText('1m 05s')
      assert.includeMembers([...s.subscriptions], ['tick', 'poll'])
      s.subscription('tick', TurnSubagentsMessage.Ticked({ now: 70_000 }))
      s.expect(part('toolu_1', 'outcome')).toHaveText('1m 09s')
    }),
  )

  it.effect("a delegation opens its thread; a CLI subagent reveals its Agent call's row", () =>
    Effect.gen(function* () {
      const s = yield* loaded([delegated, cli])
      s.click(row('run-a')).emitted(IslandEvents.OpenPanel({ kind: 'thread', params: { threadId: 'child-a' } }))
      s.click(row('toolu_1')).emitted(IslandEvents.RunCommand({ command: 'timeline.tool.reveal', input: { callId: 'toolu_1' } }))
    }),
  )

  it.effect('a turn that started none draws nothing and does not poll', () =>
    Effect.gen(function* () {
      const s = yield* loaded([])
      s.expect(Locator.attr('data-turn-subagents', '0')).toHaveAttribute('hidden', '')
      s.expect(Locator.attr('data-part', 'summary')).toBeAbsent()
      assert.deepStrictEqual([...s.subscriptions], [Subscription.keyOf('thread', 'parent')])
    }),
  )
})
