import { Subscription } from '@effect/ui'
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { IslandEvents } from '@maocode/web-plugin'
import { Effect } from 'effect'
import { subagentRowsItem, subagentWorkingItem } from '../src/ui-metadata.ts'
import subagentRowsIsland, { LoadSubagentRows, SubagentRows, SubagentRowsMessage, SubagentRowsNoDeps } from '../src/ui/subagent-rows.ts'

/**
 * The composer stack's word for the working subagents: "3 subagents ↗", a plain jump to the list of the turn that
 * delegated them (`page.timeline.turn.reveal`), on the Working line while that turn runs and on its own line after.
 */

const link = Locator.attr('data-subagent-link', 'turn-1')

const loaded = (input: { readonly runId: string | null; readonly waiting?: boolean; readonly covered?: boolean; readonly inline?: boolean }) =>
  Effect.gen(function* () {
    const s = yield* HtmlScene.make(SubagentRowsNoDeps, {})
    s.expectHas(LoadSubagentRows.make()).resolve(
      LoadSubagentRows,
      SubagentRowsMessage.Loaded({
        threadId: 'parent',
        link: { runId: input.runId, total: 3, running: 1, waiting: input.waiting ?? false, covered: input.covered ?? false },
        inline: input.inline ?? false,
      }),
    )
    // The page answers whether that turn's list is in view; until then the line waits.
    if (input.runId !== null && !(input.covered ?? false)) {
      s.expect(link).toBeAbsent()
      s.subscription(Subscription.keyOf('list', input.runId), SubagentRowsMessage.ListSeen({ shown: false }))
    }
    return s
  })

describe('the subagent line of the composer stack', () => {
  it.effect('its slot item sits under the processes, and the module is the provided component', () =>
    Effect.sync(() => {
      assert.deepStrictEqual(subagentRowsItem, {
        _tag: 'SlotItem',
        plugin: 'delegation',
        slot: 'thread.composer.dock',
        id: 'delegation.rows',
        rank: 120,
        title: 'Subagents',
        source: { _tag: 'Island', module: '@maocode/delegation/ui/subagent-rows' },
      })
      assert.deepStrictEqual(
        [subagentWorkingItem.slot, subagentWorkingItem.id, subagentWorkingItem.source],
        ['thread.composer.working', 'delegation.working', subagentRowsItem.source],
        'the same word on the Working line',
      )
      assert.strictEqual(subagentRowsIsland.component, SubagentRows)
      assert.strictEqual(subagentRowsIsland.events, IslandEvents)
    }),
  )

  it.effect("one plain link names the turn's total, with no spinner or running count of its own, and jumps to that turn's list", () =>
    Effect.gen(function* () {
      const s = yield* loaded({ runId: 'turn-1' })
      s.expect(link).toHaveText('3 subagents')
      s.expect(Locator.inside(link, Locator.attr('role', 'status'))).toBeAbsent()
      s.expect(Locator.inside(link, Locator.attr('aria-hidden', 'true'))).toHaveCount(1)
      s.expect(Locator.attr('data-subagent-row', 'run-1')).toBeAbsent()
      assert.includeMembers([...s.subscriptions], [Subscription.keyOf('thread', 'parent'), 'poll'])
      s.click(link).emitted(IslandEvents.RunCommand({ command: 'timeline.turn.reveal', input: { runId: 'turn-1' } }))
    }),
  )

  it.effect("on the Working line it is one quiet link after the clock; the dock's line stays quiet while that turn runs", () =>
    Effect.gen(function* () {
      const inline = yield* loaded({ runId: 'turn-1', inline: true })
      inline.expect(link).toHaveText('3 subagents')
      inline.expect(Locator.attr('data-dock-approval', '')).toBeAbsent()
      inline.click(link).emitted(IslandEvents.RunCommand({ command: 'timeline.turn.reveal', input: { runId: 'turn-1' } }))
      const covered = yield* loaded({ runId: 'turn-1', covered: true })
      covered.expect(link).toBeAbsent()
      covered.expect(Locator.attr('data-subagent-rows', '0')).toHaveAttribute('hidden', '')
      assert.includeMembers([...covered.subscriptions], ['poll'], 'it keeps reading, to speak once the turn is over')
    }),
  )

  it.effect("it hides while the turn's own list is on screen and comes back once that list scrolls away", () =>
    Effect.gen(function* () {
      for (const inline of [true, false]) {
        const s = yield* loaded({ runId: 'turn-1', inline })
        assert.includeMembers([...s.subscriptions], [Subscription.keyOf('list', 'turn-1')], "it watches that turn's list")
        s.subscription(Subscription.keyOf('list', 'turn-1'), SubagentRowsMessage.ListSeen({ shown: true }))
        s.expect(link).toBeAbsent()
        s.subscription(Subscription.keyOf('list', 'turn-1'), SubagentRowsMessage.ListSeen({ shown: false }))
        s.expect(link).toHaveText('3 subagents')
      }
      const outside = yield* loaded({ runId: null })
      assert.isFalse(
        [...outside.subscriptions].some(key => String(key).startsWith('list')),
        'no turn, no list to watch',
      )
    }),
  )

  it.effect('children delegated outside a turn open the Subagents panel instead', () =>
    Effect.gen(function* () {
      const s = yield* loaded({ runId: null })
      s.click(Locator.attr('data-subagent-link', '')).emitted(IslandEvents.OpenPanel({ kind: 'subagents', params: { threadId: 'parent' } }))
    }),
  )

  it.effect('a child parked on an approval marks the line, so the stack may grow; none working draws nothing', () =>
    Effect.gen(function* () {
      const waiting = yield* loaded({ runId: 'turn-1', waiting: true })
      waiting.expect(Locator.attr('data-dock-approval', '')).toHaveCount(1)
      const quiet = yield* loaded({ runId: 'turn-1' })
      quiet.expect(Locator.attr('data-dock-approval', '')).toBeAbsent()
      quiet.subscription('poll', SubagentRowsMessage.Refresh())
      quiet
        .expectHas(LoadSubagentRows.make())
        .resolve(
          LoadSubagentRows,
          SubagentRowsMessage.Loaded({ threadId: 'parent', link: { runId: null, total: 0, running: 0, waiting: false, covered: false }, inline: false }),
        )
      quiet.expect(Locator.attr('data-subagent-rows', '0')).toHaveAttribute('hidden', '')
      assert.deepStrictEqual([...quiet.subscriptions], [Subscription.keyOf('thread', 'parent')])
    }),
  )
})
