// @vitest-environment happy-dom
import { Subscription } from '@effect/ui'
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { Combobox, ComboboxEvents, Popover, PopoverEvents } from '@effect/ui-kit'
import { IslandEvents } from '@notrecode/web-plugin'
import type { TurnRef } from '@notrecode/web-plugin/turn-list'
import { turnList } from '@notrecode/web-plugin/turn-list'
import { Effect } from 'effect'
import type { ThreadUsage } from '../src/usage-contracts.ts'
import { LoadTiming, LoadTurns, MeterReadings, ThreadMeterMessage, ThreadMeterNoDeps } from '../src/ui/thread-meter.ts'

/**
 * dshfiles' composer statistics on the meter line (owner round 38, img5-7): turns and steps open Thread statistics,
 * tokens open Token usage, each figure an operation's answer and a figure nothing measured left out. Thread statistics
 * also lists the thread's turns to jump to (the turn rail's own list).
 */

/** Invented totals (round-ish, each shape the formatter handles): grouping, K/M shortening, cents, a two-digit turn count. */
const usage = {
  turns: 42,
  steps: 1284,
  tokens: 412_512_000,
  cacheHit: 96.5,
  costMicros: 1_234_500_000,
  uncachedInputTokens: 12_000,
  cachedInputTokens: 402_000_000,
  cacheWriteTokens: 9_000_000,
  outputTokens: 1_500_000,
  tokensPerSecond: 64.2,
}

/** The scene's name for the one stream the meter follows (`usage.watchThread`). */
const told = Subscription.keyOf('usage', [])

const loaded = (overrides: Partial<ThreadUsage> = {}) => ThreadMeterMessage.Loaded({ thread: 't1', panel: 'p1', usage: { ...usage, ...overrides } })

describe('the thread meter on the composer’s meter line', () => {
  it.effect('reads turns and steps, then tokens, cache hit and cost, as dshfiles’ two pills', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ThreadMeterNoDeps, {})
      s.subscription(told, loaded())
      s.expect(Locator.attr('data-meter', 'stats')).toHaveText('42 turns · 1284 steps · 64 tok/s')
      s.expect(Locator.attr('data-meter', 'tokens')).toHaveText('413M tok · Cache hit 96.50% · ≈$1,235')
    }),
  )

  it('leaves the speed out when the last turn was not measured, and never rounds a slow one to 0', () => {
    const texts = (tokensPerSecond: number | null) => MeterReadings.stats({ ...usage, tokensPerSecond }).map(segment => segment.text)
    assert.deepStrictEqual(texts(null), ['42 turns', '1284 steps'])
    assert.deepStrictEqual(texts(0.4), ['42 turns', '1284 steps', '0.4 tok/s'])
  })

  it.effect('opens Thread statistics, reads the timing then, and drops what nothing measured', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ThreadMeterNoDeps, {})
      s.subscription(told, loaded())
      s.childEmit(Popover, 'meter-stats', PopoverEvents.RequestedOpen({ triggerId: 'meter-stats-t1-p1', reason: 'trigger-press' }))
      s.expect(Locator.attr('data-meter', 'stats')).toHaveAttribute('aria-expanded', 'true')
      s.expectHas(LoadTiming.make()).resolve(
        LoadTiming,
        ThreadMeterMessage.TimingLoaded({ timing: { llmMs: 1_815_000, toolMs: null, turnMs: null, activeMs: null, ttftMs: 2_400, tokensPerSecond: 58.6 } }),
      )
      s.expectHas(LoadTurns.make()).resolve(LoadTurns, ThreadMeterMessage.TurnsRead({ turns: [] }))
      s.expect(Locator.attr('data-meter-rows', 'stats')).toHaveText('LLM time30m 15sAvg time to first token (TTFT)2.4sTokens per second (TPS)59 tok/s')
    }),
  )

  it.effect('lists the token buckets under the exact total, and leaves out a cache that was never written', () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(MeterReadings.usage(usage), [
        ['Cache hit', '96.50%'],
        ['Uncached input', '12,000 tok'],
        ['Cached input', '402,000,000 tok'],
        ['Cache write', '9,000,000 tok'],
        ['Output', '1,500,000 tok'],
        ['Cost', '≈$1,234.50'],
      ])
      const s = yield* HtmlScene.make(ThreadMeterNoDeps, {})
      s.subscription(told, loaded({ cacheWriteTokens: 0, cacheHit: 0, costMicros: 0 }))
      // A zero cache hit and no cost leave the pill; the popover still lists the cache hit.
      s.expect(Locator.attr('data-meter', 'tokens')).toHaveText('413M tok')
      s.childEmit(Popover, 'meter-tokens', PopoverEvents.RequestedOpen({ triggerId: 'meter-tokens-t1-p1', reason: 'trigger-press' }))
      s.expect(Locator.attr('data-meter-rows', 'tokens')).toHaveText('Cache hit0.00%Uncached input12,000 tokCached input402,000,000 tokOutput1,500,000 tok')
    }),
  )

  it.effect('draws no pill before a step ran, or when the totals could not be read', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ThreadMeterNoDeps, {})
      s.subscription(told, ThreadMeterMessage.Loaded({ thread: 't1', panel: 'p1', usage: null }))
      s.expect(Locator.attr('data-meter', 'stats')).toBeAbsent()
      const fresh = yield* HtmlScene.make(ThreadMeterNoDeps, {})
      fresh.subscription(told, loaded({ turns: 0, steps: 0, tokens: 0, uncachedInputTokens: 0, cachedInputTokens: 0, cacheWriteTokens: 0, outputTokens: 0 }))
      fresh.expect(Locator.attr('data-meter', 'stats')).toBeAbsent()
    }),
  )

  it.effect('lists the thread’s turns, newest first, a message without words named by its answer, and filters them as they are typed', () =>
    Effect.gen(function* () {
      // The thread panel publishes what its rail counts (`turnList`): the jump list reads that list, never the messages.
      const turns: ReadonlyArray<TurnRef> = [
        { seq: 1, title: 'first ask', preview: 'first answer', kind: 'Asked a question' },
        { seq: 9, title: 'User message', preview: 'the reply that named it', kind: 'Edited files' },
      ]
      turnList.publish({ panel: 't2', thread: 't2', turns })
      const s = yield* HtmlScene.make(ThreadMeterNoDeps, {})
      s.subscription(told, ThreadMeterMessage.Loaded({ thread: 't2', panel: 'p1', usage }))
      s.childEmit(Popover, 'meter-stats', PopoverEvents.RequestedOpen({ triggerId: 'meter-stats-t2-p1', reason: 'trigger-press' }))
      // The rail's list is read when Thread statistics opens, as the timing is.
      s.expectHas(LoadTiming.make()).resolve(
        LoadTiming,
        ThreadMeterMessage.TimingLoaded({ timing: { llmMs: 1_200, toolMs: null, turnMs: null, activeMs: null, ttftMs: 400, tokensPerSecond: 40 } }),
      )
      s.expectHas(LoadTurns.make()).resolve(LoadTurns, ThreadMeterMessage.TurnsRead({ turns }))
      // Newest first (Slack's and Linear's jump-to open on the last turn taken), each under what it did.
      s.expect(Locator.attr('data-meter-turn')).toHaveCount(2)
      s.expect(Locator.attr('data-meter-turn', '9')).toHaveText('Edited filesthe reply that named it')
      s.expect(Locator.attr('data-meter-turn', '1')).toHaveText('Asked a questionfirst ask')
      s.childEmit(Combobox, 'meter-jump:t2-p1', ComboboxEvents.RequestedInputValue({ inputValue: 'first', reason: 'input-change' }))
        .expect(Locator.attr('data-meter-turn'))
        .toHaveCount(1)
        .expect(Locator.attr('data-meter-turn', '1'))
        .toExist()
      s.childEmit(Combobox, 'meter-jump:t2-p1', ComboboxEvents.RequestedInputValue({ inputValue: 'nothing like it', reason: 'input-change' }))
        .expect(Locator.attr('data-meter-turn'))
        .toBeAbsent()
        .expect(Locator.attr('data-meter-jump-empty'))
        .toHaveText('No turn matches “nothing like it”.')
    }),
  )

  it.effect('a picked turn asks the page to show its message, loaded or not, and closes the popover', () =>
    Effect.gen(function* () {
      const turns: ReadonlyArray<TurnRef> = [
        { seq: 1, title: 'first ask', preview: 'first answer', kind: 'Answered' },
        { seq: 9, title: 'second ask', preview: '', kind: 'Ran commands' },
      ]
      turnList.publish({ panel: 't3', thread: 't3', turns })
      const s = yield* HtmlScene.make(ThreadMeterNoDeps, {})
      s.subscription(told, ThreadMeterMessage.Loaded({ thread: 't3', panel: 'p1', usage }))
      s.childEmit(Popover, 'meter-stats', PopoverEvents.RequestedOpen({ triggerId: 'meter-stats-t3-p1', reason: 'trigger-press' }))
        .resolve(
          LoadTiming,
          ThreadMeterMessage.TimingLoaded({ timing: { llmMs: 1_200, toolMs: null, turnMs: null, activeMs: null, ttftMs: 400, tokensPerSecond: 40 } }),
        )
        .resolve(LoadTurns, ThreadMeterMessage.TurnsRead({ turns }))
        // Pressing the row is the combobox's own pick (the kit's tests cover the press itself).
        .childEmit(Combobox, 'meter-jump:t3-p1', ComboboxEvents.Picked({ value: '9', reason: 'item-press' }))
        // ^n7bjmp11: a turn whose row is not on the page did nothing. The page's command reads the messages around it first.
        .emitted(IslandEvents.RunCommand({ command: 'timeline.message.reveal', input: { seq: 9 } }))
        .expect(Locator.attr('data-meter', 'stats'))
        .toHaveAttribute('aria-expanded', 'false')
    }),
  )
})
