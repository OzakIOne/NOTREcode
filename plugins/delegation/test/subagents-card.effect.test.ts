import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { IslandEvents } from '@notrecode/web-plugin'
import { cardTabsChild } from '@notrecode/web-plugin/card-tabs'
import { Effect } from 'effect'
import type { ThreadSubagent } from '../src/contracts.ts'
import { subagentsCardBody } from '../src/ui-metadata.ts'
import subagentsCardIsland, { RecallCard, SubagentsCard, SubagentsCardMessage, SubagentsCardNoDeps } from '../src/ui/subagents-card.ts'

/**
 * The Subagents card's body in the right context column (owner 2026-12-16): the same compact rows the composer's
 * expanded list draws, running subagents with their live step, model and elapsed time (and their own ↗), then the recent
 * settled ones, capped with Show more; the generic raw rows no longer stand in its way.
 */

const row = (id: string, over: Partial<ThreadSubagent> = {}): ThreadSubagent => ({
  source: 'notrecode',
  id,
  name: id,
  task: `Task: ${id}`,
  state: 'running',
  result: null,
  detail: null,
  current: 'Run pnpm test',
  steps: [],
  model: 'claude-code/claude-opus-5-5',
  account: 'Claude Alex',
  startedAt: 1_000,
  stateSince: 1_000,
  finishedAt: null,
  threadId: `child-${id}`,
  callId: null,
  retryBlockedBy: null,
  parent: null,
  depth: 0,
  turnRunId: 'turn-1',
  openKind: 'thread',
  openThreadId: `child-${id}`,
  mark: 'running',
  modelName: 'claude-opus-5-5',
  since: 1_000,
  ...over,
})

/** The card keeps each thread's tab for the page's life, so each test reads its own thread. */
const loaded = (threadId: string, rows: ReadonlyArray<ThreadSubagent>, finished: number, now = 10_000) =>
  Effect.gen(function* () {
    const s = yield* HtmlScene.make(SubagentsCardNoDeps, {})
    s.expectHas(RecallCard.make()).resolve(RecallCard, SubagentsCardMessage.Missed({ threadId }))
    s.subscription('rows', SubagentsCardMessage.Loaded({ threadId, rows: [...rows], finished, now }))

    return s
  })

describe('the Subagents card body', () => {
  // Owner 2026-12-17: the card mounts again with every tab switch; it drew nothing until its read answered.
  it.effect('draws the answer it kept for the thread at once, and a read that answers first is never overwritten by it', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(SubagentsCardNoDeps, {})
      s.expectHas(RecallCard.make()).resolve(RecallCard, SubagentsCardMessage.Recalled({ threadId: 'parent', rows: [row('a')], finished: 2, now: 10_000 }))
      s.expect(Locator.attr('data-part', 'subagent-row')).toHaveCount(1)
      s.subscription('rows', SubagentsCardMessage.Loaded({ threadId: 'parent', rows: [], finished: 3, now: 11_000 }))
      s.expect(Locator.attr('data-part', 'subagent-row')).toHaveCount(0)
      s.expect(Locator.attr('data-part', 'subagents-card')).toHaveAttribute('data-subagents-finished', '3')

      const late = yield* HtmlScene.make(SubagentsCardNoDeps, {})
      late.keepPending(RecallCard).subscription('rows', SubagentsCardMessage.Loaded({ threadId: 'parent', rows: [], finished: 3, now: 11_000 }))
      late.resolve(RecallCard, SubagentsCardMessage.Recalled({ threadId: 'parent', rows: [row('a')], finished: 2, now: 10_000 }))
      late.expect(Locator.attr('data-part', 'subagent-row')).toHaveCount(0)
    }),
  )

  it.effect('its slot item is the context.card:delegation.subagents body and the module is the provided component', () =>
    Effect.sync(() => {
      assert.deepStrictEqual(subagentsCardBody, {
        _tag: 'SlotItem',
        plugin: 'delegation',
        slot: 'context.card:delegation.subagents',
        id: 'delegation.subagents.body',
        title: 'Subagents',
        source: { _tag: 'Island', module: '@notrecode/delegation/ui/subagents-card' },
      })
      assert.strictEqual(subagentsCardIsland.component, SubagentsCard)
      assert.strictEqual(subagentsCardIsland.events, IslandEvents)
    }),
  )

  it.effect('lists the active subagents, the name whole on its line, the live step then the model under it, and opens one in its thread', () =>
    Effect.gen(function* () {
      const s = yield* loaded(
        'lists',
        [row('a', { name: 'Split agent turns' }), row('b', { name: 'Settled', state: 'finished', mark: 'passed', result: 'done' })],
        1,
      )
      s.expect(Locator.attr('data-part', 'subagents-card')).toHaveAttribute('data-subagents-active', '1')
      s.expect(Locator.attr('data-part', 'subagents-card')).toHaveAttribute('data-subagents-finished', '1')
      s.expect(Locator.attr('data-part', 'subagent-row')).toHaveCount(1)
      s.expect(Locator.inside(Locator.attr('data-subagent', 'a'), Locator.attr('data-part', 'subagent-name'))).toHaveText('Split agent turns')
      // The dot says it runs: the second line is the step alone, then the model (owner 2026-12-17: "Running · Ru…").
      s.expect(Locator.inside(Locator.attr('data-subagent', 'a'), Locator.attr('data-part', 'subagent-outcome'))).toHaveText('Run pnpm test')
      s.expect(Locator.inside(Locator.attr('data-subagent', 'a'), Locator.attr('data-part', 'subagent-model'))).toHaveText('claude-opus-5-5')
      // The maker's mark before the model, as the conversation's subagent list draws it (owner 2026-12-17).
      s.expect(Locator.inside(Locator.attr('data-subagent', 'a'), Locator.attr('data-maker', 'claude'))).toExist()
      s.expect(Locator.inside(Locator.attr('data-subagent', 'a'), Locator.attr('data-part', 'subagent-time'))).toHaveText('9s')
      s.click(Locator.inside(Locator.attr('data-subagent', 'a'), Locator.attr('data-part', 'subagent-open'))).emitted(
        IslandEvents.OpenPanel({ kind: 'thread', params: { threadId: 'child-a' } }),
      )
    }),
  )

  // Owner 2026-12-24: "a lot of seemingly stuck subagents". The card drew a waiting one as running, with its whole age.
  it.effect('a waiting subagent names what it waits for and since when, and one nothing says the start of gives no time', () =>
    Effect.gen(function* () {
      const { stateSince: _, ...unknown } = row('unknown', { startedAt: 0, since: null })
      const waits = row('waits', { startedAt: 0, stateSince: 7_000, current: null, waitingOn: 'Run the unit tests' })
      const s = yield* loaded('waits', [waits, unknown], 0)
      const part = (id: string, name: string) => Locator.inside(Locator.attr('data-subagent', id), Locator.attr('data-part', name))
      // The waiting one is listed under its own tab (owner 2026-12-27), not among the ones that work.
      s.expect(Locator.inside(Locator.attr('data-part', 'subagents-card'), Locator.attr('data-subagent', 'waits'))).toBeAbsent()
      s.childEmit(cardTabsChild.component, 'subagents-tabs', cardTabsChild.selected('waiting'))
      s.expect(Locator.attr('data-subagent', 'waits')).toHaveAttribute('data-state', 'waiting')
      s.expect(part('waits', 'subagent-outcome')).toHaveText('Waiting · Run the unit tests')
      s.expect(part('waits', 'subagent-time')).toHaveText('3s')
      s.childEmit(cardTabsChild.component, 'subagents-tabs', cardTabsChild.selected('running'))
      s.expect(Locator.attr('data-subagent', 'unknown')).toHaveAttribute('data-state', 'running')
      s.expect(part('unknown', 'subagent-time')).toHaveText('')
    }),
  )

  // Owner 2026-12-23: "an optional time limit could be set at creation time or later on".
  it.effect('a subagent with a time limit says what is left of it, one past it says it is stopping, and one without says nothing', () =>
    Effect.gen(function* () {
      const now = 10_000
      const limited = row('limited', { timeLimitAt: now + 42 * 60_000 - 1000 })
      const passed = row('passed', { timeLimitAt: now - 1_000 })
      const settled = row('settled', { state: 'finished', mark: 'passed', finishedAt: 9_000, timeLimitAt: now + 60_000 })
      const s = yield* loaded('limits', [limited, passed, row('free'), settled], 1, now)
      const limit = (id: string) => Locator.inside(Locator.attr('data-subagent', id), Locator.attr('data-part', 'subagent-limit'))
      s.expect(limit('limited')).toHaveText('42m left')
      s.expect(limit('passed')).toHaveText('stopping')
      s.expect(limit('free')).toHaveCount(0)
      s.childEmit(cardTabsChild.component, 'subagents-tabs', cardTabsChild.selected('all'))
      s.expect(Locator.attr('data-subagent', 'settled')).toHaveCount(1)
      s.expect(limit('settled')).toHaveCount(0)
    }),
  )

  // Owner 2026-12-17: expanded, the card said only "25 subagents finished". It lists them, running first then the recent
  // settled ones, capped as the thread list caps a row's subagents (8, then 20 more per Show more), each one openable.
  it.effect('lists the running then the settled subagents, eight at first, Show more for the rest, each openable', () =>
    Effect.gen(function* () {
      const settled = Array.from({ length: 25 }, (_, index) =>
        row(`done-${String(index + 1)}`, { state: 'finished', mark: 'passed', result: 'done', finishedAt: 5_000, since: null }),
      )
      const s = yield* loaded('window', [row('a'), row('b'), ...settled], 25)
      s.expect(Locator.attr('data-part', 'subagents-finished-count')).toBeAbsent()
      s.expect(Locator.attr('data-part', 'subagent-row')).toHaveCount(2)
      s.childEmit(cardTabsChild.component, 'subagents-tabs', cardTabsChild.selected('all'))
      s.expect(Locator.attr('data-part', 'subagent-row')).toHaveCount(8)
      s.expect(Locator.attr('data-subagent', 'a')).toHaveAttribute('data-state', 'running')
      s.expect(Locator.attr('data-subagent', 'done-6')).toHaveAttribute('data-state', 'passed')
      s.expect(Locator.attr('data-subagent', 'done-7')).toBeAbsent()
      s.click(Locator.inside(Locator.attr('data-subagent', 'done-6'), Locator.attr('data-part', 'subagent-open'))).emitted(
        IslandEvents.OpenPanel({ kind: 'thread', params: { threadId: 'child-done-6' } }),
      )
      s.click(Locator.attr('data-part', 'subagents-more'))
      s.expect(Locator.attr('data-part', 'subagent-row')).toHaveCount(27)
      s.expect(Locator.attr('data-part', 'subagents-more')).toBeAbsent()
    }),
  )

  // Owner 2026-12-18: the noise hides by default. Running first, All for the settled ones, the failures counted in red.
  // Owner 2026-12-19: once all settled, Running draws nothing under its tabs, no "None running" line.
  it.effect('shows the running ones under Running, everything under All with its failures counted, and nothing under Running once all settled', () =>
    Effect.gen(function* () {
      const s = yield* loaded('tabs', [row('a'), row('b', { state: 'failed', mark: 'failed' }), row('c', { state: 'failed', mark: 'failed' })], 2)
      s.expect(Locator.attr('data-card-tab', 'running')).toHaveAttribute('aria-selected', 'true')
      s.expect(Locator.attr('data-card-tab', 'running')).toHaveText('Running1')
      s.expect(Locator.attr('data-card-tab', 'all')).toHaveText('All3✗2')
      s.expect(Locator.attr('data-part', 'subagent-row')).toHaveCount(1)
      s.childEmit(cardTabsChild.component, 'subagents-tabs', cardTabsChild.selected('all'))
      s.expect(Locator.attr('data-card-tab', 'all')).toHaveAttribute('aria-selected', 'true')
      s.expect(Locator.attr('data-part', 'subagent-row')).toHaveCount(3)
      s.childEmit(cardTabsChild.component, 'subagents-tabs', cardTabsChild.selected('running'))
      const settled = yield* loaded('tabs', [row('a', { state: 'finished', mark: 'passed' })], 1)
      settled.expect(Locator.attr('data-card-tab', 'running')).toHaveAttribute('aria-selected', 'true')
      settled.expect(Locator.attr('data-part', 'subagents-none')).toBeAbsent()
      settled.expect(Locator.attr('data-part', 'subagent-row')).toHaveCount(0)
    }),
  )

  // Owner 2026-12-27 (ask c49gc8dn): "we should have a waiting tab here i think". The card said "Running 41" over the
  // header's "15 running · 26 waiting": a child parked on its background work, a person or an armed wake does not work.
  it.effect("splits the live subagents into Running and Waiting, each count the header's own, and opens on Running", () =>
    Effect.gen(function* () {
      const working = Array.from({ length: 15 }, (_, index) => row(`work-${String(index + 1)}`))
      const parked = Array.from({ length: 26 }, (_, index) => row(`parked-${String(index + 1)}`, { current: null, waitingOn: 'Run the unit tests' }))
      const s = yield* loaded('split', [...working, ...parked], 572)
      s.expect(Locator.attr('data-card-tab', 'running')).toHaveText('Running15')
      s.expect(Locator.attr('data-card-tab', 'waiting')).toHaveText('Waiting26')
      s.expect(Locator.attr('data-card-tab', 'all')).toHaveText('All613')
      s.expect(Locator.attr('data-card-tab', 'running')).toHaveAttribute('aria-selected', 'true')
      s.expect(Locator.attr('data-part', 'subagent-row')).toHaveCount(8)
      s.expect(Locator.attr('data-subagent', 'work-1')).toExist()
      s.childEmit(cardTabsChild.component, 'subagents-tabs', cardTabsChild.selected('waiting'))
      const drawn = () => Locator.all(s.root, Locator.attr('data-subagent')).map(node => node.attrs?.['data-subagent'])
      s.expect(Locator.attr('data-card-tab', 'waiting')).toHaveAttribute('aria-selected', 'true')
      assert.deepStrictEqual(drawn().slice(0, 3), ['parked-1', 'parked-2', 'parked-3'])
      assert.deepStrictEqual(
        drawn().filter(id => id?.startsWith('work-')),
        [],
      )
      s.expect(Locator.attr('data-part', 'subagent-row')).toHaveCount(8)
      s.click(Locator.attr('data-part', 'subagents-more'))
      s.expect(Locator.attr('data-part', 'subagent-row')).toHaveCount(26)
      s.childEmit(cardTabsChild.component, 'subagents-tabs', cardTabsChild.selected('all'))
      assert.deepStrictEqual(drawn().slice(0, 2), ['work-1', 'work-2'])
    }),
  )

  it.effect('opens on Waiting when nothing works and something waits, and a tab with nothing under it draws nothing', () =>
    Effect.gen(function* () {
      const waits = yield* loaded('only-waits', [row('parked', { current: null, waitingOn: 'Run the unit tests' })], 3)
      waits.expect(Locator.attr('data-card-tab', 'waiting')).toHaveAttribute('aria-selected', 'true')
      waits.expect(Locator.attr('data-part', 'subagent-row')).toHaveCount(1)
      waits.childEmit(cardTabsChild.component, 'subagents-tabs', cardTabsChild.selected('running'))
      waits.expect(Locator.attr('data-card-tab', 'running')).toHaveText('Running0')
      waits.expect(Locator.attr('data-part', 'subagent-row')).toHaveCount(0)
      waits.expect(Locator.attr('data-part', 'subagents-none')).toBeAbsent()
      // The person's pick outlives the mount, the Waiting tab too.
      waits.childEmit(cardTabsChild.component, 'subagents-tabs', cardTabsChild.selected('waiting'))
      const again = yield* loaded('only-waits', [row('parked', { current: null, waitingOn: 'Run the unit tests' })], 3)
      again.expect(Locator.attr('data-card-tab', 'waiting')).toHaveAttribute('aria-selected', 'true')
    }),
  )

  it.effect('opens on All when nothing runs at the first read, and keeps the tab a person picked for the thread on the next mount', () =>
    Effect.gen(function* () {
      const settled = yield* loaded('settled', [row('a', { state: 'finished', mark: 'passed' })], 1)
      settled.expect(Locator.attr('data-card-tab', 'all')).toHaveAttribute('aria-selected', 'true')
      settled.expect(Locator.attr('data-part', 'subagent-row')).toHaveCount(1)

      const picked = yield* loaded('picked', [row('a')], 0)
      picked.childEmit(cardTabsChild.component, 'subagents-tabs', cardTabsChild.selected('all'))
      const again = yield* loaded('picked', [row('a')], 0)
      again.expect(Locator.attr('data-card-tab', 'all')).toHaveAttribute('aria-selected', 'true')
    }),
  )

  it.effect('a CLI row opens the call that started it', () =>
    Effect.gen(function* () {
      const cli = yield* loaded('cli', [row('cli', { source: 'cli', name: 'Map the plugin', threadId: null, callId: 'toolu_1', openThreadId: 'parent' })], 0)
      cli
        .click(Locator.inside(Locator.attr('data-subagent', 'cli'), Locator.attr('data-part', 'subagent-open')))
        .emitted(IslandEvents.RunCommand({ command: 'timeline.tool.reveal', input: { callId: 'toolu_1' } }))
    }),
  )
})
