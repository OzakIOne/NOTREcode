import { Subscription } from '@effect/ui'
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { IslandEvents } from '@maocode/web-plugin'
import { Effect } from 'effect'
import type { TurnChild } from '../src/contracts.ts'
import { turnSubagentsItem, turnSubagentsLiveItem } from '../src/ui-metadata.ts'
import turnSubagentsIsland, { LoadTurnSubagents, TurnSubagentRows, TurnSubagents, TurnSubagentsMessage, TurnSubagentsNoDeps } from '../src/ui/turn-subagents.ts'

/**
 * DSH's per-turn subagent rows under a turn (`timeline.turn.footer`): a header that folds the list, then one row per
 * subagent, failed first, with its name, task, outcome and duration in fixed tracks, and a press that opens it.
 */

const base = { startedAt: 1_000, finishedAt: null, result: null, detail: null } as const
const delegated: TurnChild = {
  ...base,
  source: 'maocode',
  id: 'run-a',
  name: 'apples',
  task: 'Count the apples',
  state: 'finished',
  result: 'apples: 3',
  detail: 'apples: 3\n\nCounted in the basket.',
  finishedAt: 9_000,
  threadId: 'child-a',
  callId: null,
}
const crashed: TurnChild = {
  ...base,
  source: 'maocode',
  id: 'run-b',
  name: 'pears',
  task: 'Count the pears',
  state: 'failed',
  result: 'model refused',
  detail: 'model refused: the request did not match',
  finishedAt: 4_000,
  threadId: 'child-b',
  callId: null,
}
const cli: TurnChild = {
  ...base,
  source: 'cli',
  id: 'toolu_1',
  name: 'Map delegation',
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
      assert.strictEqual(TurnSubagentRows.summary([delegated, crashed, cli]), '3 subagents · 1 failed · 1 running · 1 finished')
      assert.strictEqual(TurnSubagentRows.summary([delegated]), '1 subagent · 1 finished')
    }),
  )

  it.effect('failed rows first, then running, then finished; a duration for every row, live while it runs', () =>
    Effect.sync(() => {
      assert.deepStrictEqual(
        TurnSubagentRows.order([delegated, cli, crashed]).map(row => row.id),
        ['run-b', 'toolu_1', 'run-a'],
      )
      assert.strictEqual(TurnSubagentRows.duration(delegated, 66_000), '8s', 'a settled row keeps its measured run')
      assert.strictEqual(TurnSubagentRows.duration(cli, 66_500), '1m 05s', 'a running row counts whole seconds')
    }),
  )

  it.effect('each row: name, task, outcome and duration, in that order, the running one ticking', () =>
    Effect.gen(function* () {
      const s = yield* loaded([delegated, crashed, cli])
      s.expect(Locator.attr('data-part', 'summary')).toHaveAttribute('aria-label', '3 subagents · 1 failed · 1 running · 1 finished')
      s.expect(Locator.attr('data-part', 'count')).toHaveText('3')
      s.expect(row('run-a')).toHaveAttribute('data-state', 'finished')
      s.expect(part('run-a', 'name')).toHaveText('apples')
      s.expect(part('run-a', 'task')).toHaveText('Count the apples')
      s.expect(part('run-a', 'outcome')).toHaveText('apples: 3')
      s.expect(part('run-a', 'duration')).toHaveText('8s')
      s.expect(row('run-b')).toHaveAttribute('data-state', 'failed')
      s.expect(part('run-b', 'outcome')).toHaveText('model refused')
      s.expect(row('run-b')).toHaveAttribute('data-tip', 'model refused\n\nCount the pears')
      s.expect(part('toolu_1', 'outcome')).toHaveText('running')
      s.expect(part('toolu_1', 'duration')).toHaveText('1m 05s')
      assert.includeMembers([...s.subscriptions], ['tick', 'poll'])
      s.subscription('tick', TurnSubagentsMessage.Ticked({ now: 70_000 }))
      s.expect(part('toolu_1', 'duration')).toHaveText('1m 09s')
    }),
  )

  it.effect('the header folds the list to itself and opens it again', () =>
    Effect.gen(function* () {
      const s = yield* loaded([delegated, crashed])
      const head = Locator.attr('data-part', 'summary')
      s.expect(head).toHaveAttribute('aria-expanded', 'true')
      s.click(head)
      s.expect(head).toHaveAttribute('aria-expanded', 'false')
      s.expect(row('run-a')).toBeAbsent()
      s.click(head)
      s.expect(row('run-a')).toHaveAttribute('data-state', 'finished')
    }),
  )

  it.effect('a row opens in place to its closing message, a failed one to its error, and closes again', () =>
    Effect.gen(function* () {
      const s = yield* loaded([delegated, crashed, cli])
      s.expect(row('run-a')).toHaveAttribute('aria-expanded', 'false')
      s.expect(Locator.inside(Locator.attr('id', 'turn-subagent-body-run-a'), Locator.attr('data-part', 'detail'))).toBeAbsent()
      s.click(row('run-a'))
      s.expect(row('run-a')).toHaveAttribute('aria-expanded', 'true')
      s.expect(row('run-a')).toHaveAttribute('aria-controls', 'turn-subagent-body-run-a')
      s.expect(Locator.inside(Locator.attr('id', 'turn-subagent-body-run-a'), Locator.attr('data-part', 'detail'))).toHaveText(
        'apples: 3 Counted in the basket.',
      )
      s.click(row('run-b'))
      s.expect(Locator.inside(Locator.attr('id', 'turn-subagent-body-run-b'), Locator.attr('data-part', 'detail'))).toHaveText(
        'model refused: the request did not match',
      )
      s.click(row('run-a'))
      s.expect(row('run-a')).toHaveAttribute('aria-expanded', 'false')
      // Each row opens on its own.
      s.expect(row('run-b')).toHaveAttribute('aria-expanded', 'true')
    }),
  )

  it.effect("open, a delegation's Open thread opens its thread; a CLI subagent's Show its call reveals the call's row", () =>
    Effect.gen(function* () {
      const s = yield* loaded([delegated, cli])
      s.click(row('run-a'))
      s.click(Locator.inside(Locator.attr('id', 'turn-subagent-body-run-a'), Locator.attr('data-part', 'open'))).emitted(
        IslandEvents.OpenPanel({ kind: 'thread', params: { threadId: 'child-a' } }),
      )
      s.click(row('toolu_1'))
      s.expect(Locator.inside(Locator.attr('id', 'turn-subagent-body-toolu_1'), Locator.attr('data-part', 'open'))).toHaveText('Show its call')
      s.click(Locator.inside(Locator.attr('id', 'turn-subagent-body-toolu_1'), Locator.attr('data-part', 'open'))).emitted(
        IslandEvents.RunCommand({ command: 'timeline.tool.reveal', input: { callId: 'toolu_1' } }),
      )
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
