// @vitest-environment happy-dom
import { Component, UiSchema } from '@effect/ui'
import { BrowserHost, Html } from '@effect/ui/html'
import { assert, describe, it } from '@effect/vitest'
import { makeKernel } from '@notrecode/kernel/kernel'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { IslandInstance, IslandParams } from '@notrecode/web-plugin'
// happy-dom has no Popover API: the shim keeps a popover's own open state, as the top layer does.
import '@notrecode/web-plugin/testing-popover-api'
import { KernelClient } from '@notrecode/web-plugin/client'
import { type TurnRef, turnList } from '@notrecode/web-plugin/turn-list'
import { Effect, Layer, Schema, Stream } from 'effect'
import { type UsageRecordInput, usageRecord } from '@notrecode/runtime-contracts/usage'
import { memoryUsageStore } from '../src/usage-store.ts'
import { usagePlugin } from '../src/usage-plugin.ts'
import { ThreadMeter } from '../src/ui/thread-meter.ts'

/**
 * Two threads side by side, each with its composer's meter line (AGENTS.md, writing plugins rule 7): each meter reads
 * its own panel's `threadId`. Built once and shared, the second meter read the first panel's params and
 * drew the first thread's figures. Two panels on the same thread read their own panel's turns the same way.
 */

const call = (thread: string): UsageRecordInput => ({
  provider: 'scripted',
  model: 'small',
  inputTokens: 100,
  outputTokens: 20,
  cachedTokens: 40,
  cacheWriteTokens: 0,
  costMicros: 1_500,
  measured: true,
  thread,
})

const connection = (kernel: KernelShape) =>
  KernelClient.of({
    participant: { id: 'alice', kind: 'human' },
    invoke: (operation, input) => kernel.invoke(operation, input),
    invokeById: (operation, input) => kernel.invokeEncoded(operation, input),
    stream: (operation, input) => kernel.stream(operation, input),
    generations: Stream.empty,
    status: Stream.empty,
    nextAttempt: Stream.empty,
    retryNow: Effect.void,
    protocol: Effect.succeed(2),
    backlog: Effect.succeed({ streams: 0, queued: 0 }),
  })

/** A meter as the composer's slot provides it: its params (its thread and its panel) and its panel id. */
const meterIn = (panel: string, threadId: string) =>
  ThreadMeter.pipe(
    Component.provide([
      Layer.succeed(IslandParams, IslandParams.of({ threadId, panel })),
      Layer.succeed(IslandInstance, IslandInstance.of({ id: panel, live: () => true })),
    ]),
  )

const HostMessage = UiSchema.TaggedEnum({ Emitted: {} })

const meters = (first: ReturnType<typeof meterIn>, second: ReturnType<typeof meterIn>) =>
  Html.component({ name: 'TwoThreadMeters', model: Schema.Null, message: HostMessage }).make({
    init: () => null,
    update: { Emitted: $ => $ },
    view: h =>
      h.div.children(
        h.section.attr('data-panel', 'p1').children(first(h, { key: 'p1', props: {}, onEmit: () => HostMessage.Emitted() })),
        h.section.attr('data-panel', 'p2').children(second(h, { key: 'p2', props: {}, onEmit: () => HostMessage.Emitted() })),
      ),
  })

const twoMeters = () => meters(meterIn('p1', 'th-1'), meterIn('p2', 'th-2'))

/** Two panels on ONE thread: each has its own rail, and so its own turns to jump to. */
const oneThreadTwice = () => meters(meterIn('p1', 'th-1'), meterIn('p2', 'th-1'))

/** Resolves once `predicate` holds for `element`: the meters' Commands answer on their own fibers. */
const settled = (element: Element, predicate: () => boolean) =>
  Effect.callback<void>(resume => {
    if (predicate()) return resume(Effect.void)
    const observer = new MutationObserver(() => {
      if (!predicate()) return
      observer.disconnect()
      resume(Effect.void)
    })
    observer.observe(element, { subtree: true, childList: true, attributes: true, characterData: true })
    return Effect.sync(() => observer.disconnect())
  })

const statsIn = (element: Element, panel: string) => element.querySelector(`[data-panel="${panel}"] [data-meter="stats"]`)?.textContent ?? ''

/** One press on a panel's Thread statistics button, as the browser reports it: the pointer going down, then the click. */
const pressStats = (element: Element, panel: string) => {
  const button = element.querySelector(`[data-panel="${panel}"] [data-meter="stats"]`)
  button?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, isPrimary: true, button: 0, pointerType: 'mouse' }))
  button?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }))
}

/** The turns the open jump list lists, wherever the popover drew them (a portal in the page, not the panel's element). */
const jumpSeqs = () =>
  [...document.querySelectorAll('[data-meter-turn]')].map(row => Number(row.getAttribute('data-meter-turn'))).sort((one, other) => one - other)

/**
 * The turns panel `panel`'s jump list lists, on a page holding both panels of one thread: its Thread statistics opened,
 * its rows read, then the page removed, so one page's popover never answers for the next one's.
 */
const jumpListOf = (kernel: KernelShape, panel: string) =>
  Effect.scoped(
    Effect.gen(function* () {
      const element = yield* Effect.acquireRelease(
        Effect.sync(() => document.body.appendChild(document.createElement('div'))),
        created => Effect.sync(() => created.remove()),
      )
      yield* BrowserHost.mountEffect(oneThreadTwice(), {}, element, { head: false }).pipe(Effect.provideService(KernelClient, connection(kernel)))
      yield* settled(element, () => statsIn(element, 'p1') !== '' && statsIn(element, 'p2') !== '')
      pressStats(element, panel)
      yield* settled(document.body, () => jumpSeqs().length > 0)

      return jumpSeqs()
    }),
  )

describe('two thread meters on one page', () => {
  it.live("each meter reads its own thread's figures", () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([usagePlugin])
      yield* kernel.invoke(usageRecord, call('th-1'))
      yield* kernel.invoke(usageRecord, call('th-2'))
      yield* kernel.invoke(usageRecord, call('th-2'))
      yield* kernel.invoke(usageRecord, call('th-2'))

      const element = yield* Effect.acquireRelease(
        Effect.sync(() => document.body.appendChild(document.createElement('div'))),
        created => Effect.sync(() => created.remove()),
      )
      yield* BrowserHost.mountEffect(twoMeters(), {}, element, { head: false }).pipe(Effect.provideService(KernelClient, connection(kernel)))
      yield* settled(element, () => statsIn(element, 'p1') !== '' && statsIn(element, 'p2') !== '')

      assert.strictEqual(statsIn(element, 'p1'), '1 step')
      assert.strictEqual(statsIn(element, 'p2'), '3 steps', 'the second meter reads th-2, not the first panel’s th-1')
    }).pipe(Effect.scoped, Effect.provide(memoryUsageStore)),
  )

  it.live('lists the turns of its own panel when two panels show one thread', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([usagePlugin])
      yield* kernel.invoke(usageRecord, call('th-1'))
      // Each panel's rail publishes its own list (`turnList`): p1 drew one turn, p2 two.
      const first: TurnRef = { seq: 1, title: 'first ask', preview: 'first answer', kind: 'Answered' }
      const later: ReadonlyArray<TurnRef> = [
        { seq: 5, title: 'second ask', preview: 'second answer', kind: 'Edited files' },
        { seq: 6, title: 'third ask', preview: '', kind: 'Ran commands' },
      ]
      turnList.publish({ panel: 'p1', thread: 'th-1', turns: [first] })
      turnList.publish({ panel: 'p2', thread: 'th-1', turns: later })

      // One popover at a time, one page at a time: the jump list's rows are the popover's, wherever it is drawn.
      assert.deepStrictEqual(yield* jumpListOf(kernel, 'p2'), [5, 6], 'the second panel’s meter lists the turns its own rail drew')
      assert.deepStrictEqual(yield* jumpListOf(kernel, 'p1'), [1], 'the first panel’s meter lists its own one turn')

      turnList.leave('p1', 'th-1')
      turnList.leave('p2', 'th-1')
    }).pipe(Effect.scoped, Effect.provide(memoryUsageStore)),
  )

  it.live('gives each panel’s meter its own ids, so a popover opens above its own chip and no id occurs twice', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([usagePlugin])
      yield* kernel.invoke(usageRecord, call('th-1'))

      const element = yield* Effect.acquireRelease(
        Effect.sync(() => document.body.appendChild(document.createElement('div'))),
        created => Effect.sync(() => created.remove()),
      )
      yield* BrowserHost.mountEffect(oneThreadTwice(), {}, element, { head: false }).pipe(Effect.provideService(KernelClient, connection(kernel)))
      yield* settled(element, () => statsIn(element, 'p1') !== '' && statsIn(element, 'p2') !== '')

      const idOf = (panel: string, part: string) => element.querySelector(`[data-panel="${panel}"] [data-meter="${part}"]`)?.id ?? ''
      assert.notStrictEqual(idOf('p1', 'stats'), '')
      assert.notStrictEqual(idOf('p1', 'stats'), idOf('p2', 'stats'), 'each panel’s statistics chip has its own id')
      // The tokens pill needs its own ids too, when both panels draw one.
      const tokens = [idOf('p1', 'tokens'), idOf('p2', 'tokens')]
      if (tokens.every(id => id !== '')) assert.notStrictEqual(tokens[0], tokens[1], 'each panel’s tokens chip has its own id')

      // The kit places a popover by `document.querySelector` on its trigger's id (`@effect/ui-kit` Positioning): an id
      // two panels share opens the second panel's popover above the first panel's chip.
      pressStats(element, 'p2')
      yield* settled(document.body, () => document.querySelector('[data-meter-popover="stats"]') !== null)
      const ids = [...document.querySelectorAll('[id]')].map(node => node.id).filter(id => id !== '')
      const twice = [...new Set(ids.filter((id, index) => ids.indexOf(id) !== index))]
      assert.deepStrictEqual(twice, [], 'no id occurs twice in the document')
    }).pipe(Effect.scoped, Effect.provide(memoryUsageStore)),
  )
})
