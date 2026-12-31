// @vitest-environment happy-dom
import { assert, describe, it } from '@effect/vitest'
import { Subscription } from '@effect/ui'
import { HtmlPlay, HtmlScene } from '@effect/ui/html/testing'
import { Locator, TestHost } from '@effect/ui/testing'
import { hoverIntent } from '@notrecode/web-plugin/hover-intent'
import { HotUpdate } from '@notrecode/runtime-contracts/serve-restart'
import { Effect, Fiber, Option, Stream } from 'effect'
import { TestClock } from 'effect/testing'
import { HotBar, HotIndicator, HotIndicatorMessage, hotChangeResult, hotChangeWhen } from '../src/web/shell/hot-indicator.ts'
import { appeared } from '@notrecode/web-testing/appeared'
import { bootShell } from './fixtures/shell-root.ts'
import { ShellMessage } from '../src/web/shell/shell-model.ts'

/**
 * `notre serve --hot` is one item in the bottom status bar (`statusbar.items`), beside the rail rather than at its foot:
 * one glyph whose shape changes with the state and one word, the change's duration while it is fresh, and a card above the
 * bar with when the last change happened, what it was and what the server did with it. A rebuild says so only once it has
 * lasted 300 ms, a landed change keeps its check four seconds, a failure stays until the next build lands, and failures
 * and recoveries are announced while successes are not.
 */

const change = {
  at: Date.parse('2026-12-21T14:32:05Z'),
  kind: 'plugin' as const,
  what: '@notrecode/threads',
  file: 'plugins/threads/src/ui/thread-list.ts',
  result: 'reloaded' as const,
  detail: '120 ms',
}

/** A web build: what the bar names when it is fresh (`Web UI · 84 ms`). */
const built = { ...change, kind: 'web' as const, what: 'Web UI', result: 'built' as const, detail: '84 ms' }

const idle = { phase: 'idle' as const, problem: null, last: null }
const landed = { phase: 'idle' as const, problem: null, last: built }
const running = { phase: 'updating' as const, problem: null, last: built }
/** A rebuild that replaced nothing on the bar yet: the first save after the page opened. */
const runningCold = { phase: 'updating' as const, problem: null, last: null }
const problem = 'plugins/threads/src/ui/thread-list.ts:12:5 unexpected token'
const broken = { phase: 'failed' as const, problem, last: { ...change, result: 'failed' as const, detail: problem } }
/** The save after a failure: the failed change is still what the server last did until the rebuild lands. */
const retrying = { phase: 'updating' as const, problem: null, last: { ...change, result: 'failed' as const, detail: problem } }
const item = Locator.attr('id', 'hot')

describe('the hot reload item in the status bar', () => {
  it.effect('has one state at a time: a broken connection, then a failed build, then the rebuild, then the change', () =>
    Effect.sync(() => {
      const at = (input: { hot?: HotUpdate; connection?: string; held?: string; settled?: string } = {}) =>
        HotBar.state({ hot: idle, connection: 'connected', held: '', settled: '', ...input })
      assert.strictEqual(at(), 'idle')
      assert.strictEqual(at({ hot: broken }), 'failed')
      assert.strictEqual(at({ hot: broken, connection: 'closed' }), 'disconnected')
      assert.strictEqual(at({ hot: runningCold }), 'idle', 'a rebuild that has not lasted its 300 ms keeps the state it replaced')
      assert.strictEqual(at({ hot: running }), 'fresh', 'the landed change it replaced is still inside its four seconds')
      assert.strictEqual(at({ hot: runningCold, held: HotBar.keys.running(runningCold) }), 'updating')
      assert.strictEqual(at({ hot: running, held: HotBar.keys.running(running) }), 'updating')
      assert.strictEqual(at({ hot: running, held: HotBar.keys.running(running), connection: 'connecting' }), 'disconnected')
      assert.strictEqual(at({ hot: landed }), 'fresh')
      assert.strictEqual(at({ hot: landed, settled: HotBar.keys.change(landed) }), 'idle')
      assert.strictEqual(at({ hot: { phase: 'idle' as const, problem: null, last: { ...change, result: 'failed' as const } } }), 'idle')
      // The rebuild a failure is waiting on keeps saying the build failed until its own 300 ms is over.
      assert.strictEqual(at({ hot: retrying }), 'failed', 'a failure is the news until the rebuild has lasted its hold')
      assert.strictEqual(at({ hot: retrying, held: HotBar.keys.running(retrying) }), 'updating')
    }),
  )

  it.effect('says every state with a glyph and a word, and never tells one by colour alone', () =>
    Effect.gen(function* () {
      yield* hoverIntent.loadPreviewCard
      const s = yield* HtmlScene.make(HotIndicator, { hot: idle, connection: 'connected' })
      s.expect(item).toHaveAttribute('data-hot-state', 'idle')
      s.expect(item).toHaveAttribute('data-hot-glyph', 'bolt')
      s.expect(item).toHaveText('Live')

      s.props({ hot: running, connection: 'connected' })
      s.subscription(Subscription.keyOf('hot-hold', HotBar.keys.running(running)), HotIndicatorMessage.Held({ key: HotBar.keys.running(running) }))
      s.expect(item).toHaveAttribute('data-hot-state', 'updating')
      s.expect(item).toHaveAttribute('data-hot-glyph', 'refresh')
      s.expect(item).toHaveText('Updating')

      s.props({ hot: broken, connection: 'connected' })
      s.expect(item).toHaveAttribute('data-hot-state', 'failed')
      s.expect(item).toHaveAttribute('data-hot-glyph', 'triangle-alert')
      s.expect(item).toHaveText('Update failed')

      s.props({ hot: broken, connection: 'closed' })
      s.expect(item).toHaveAttribute('data-hot-state', 'disconnected')
      s.expect(item).toHaveAttribute('data-hot-glyph', 'unlink')
      s.expect(item).toHaveText('Disconnected')

      s.props({ hot: idle, connection: 'connected' }).props({ hot: landed, connection: 'connected' })
      s.expect(item).toHaveAttribute('data-hot-state', 'fresh')
      s.expect(item).toHaveAttribute('data-hot-glyph', 'check')
      s.expect(item).toHaveText('Web UI · 84 ms')
    }),
  )

  it.effect('names the state and the change in its accessible name', () =>
    Effect.gen(function* () {
      yield* hoverIntent.loadPreviewCard
      const s = yield* HtmlScene.make(HotIndicator, { hot: idle, connection: 'connected' })
      s.expect(item).toHaveAttribute('aria-label', 'Hot reload: live')
      s.props({ hot: landed, connection: 'connected' })
      s.expect(item).toHaveAttribute('aria-label', 'Hot reload: reloaded Web UI in 84 ms')
      s.expect(item).toHaveAttribute('aria-haspopup', 'dialog')
    }),
  )

  it.effect('waits 300 ms before saying a rebuild is running, and four seconds before a landed change goes back to Live', () =>
    Effect.gen(function* () {
      // The two waits on the test clock: nothing sleeps.
      yield* Effect.gen(function* () {
        const hold = yield* Effect.forkScoped(Stream.runHead(HotBar.waits.hold('r1')))
        yield* TestClock.adjust('299 millis')
        assert.isUndefined(hold.pollUnsafe(), 'a rebuild shorter than 300 ms never shows')
        yield* TestClock.adjust('1 millis')
        assert.deepStrictEqual(yield* Fiber.join(hold), Option.some(HotIndicatorMessage.Held({ key: 'r1' })))

        const settle = yield* Effect.forkScoped(Stream.runHead(HotBar.waits.settle('c1')))
        yield* TestClock.adjust('3999 millis')
        assert.isUndefined(settle.pollUnsafe(), 'the check keeps its four seconds')
        yield* TestClock.adjust('1 millis')
        assert.deepStrictEqual(yield* Fiber.join(settle), Option.some(HotIndicatorMessage.Settled({ key: 'c1' })))
      }).pipe(Effect.scoped)
    }),
  )

  it.effect('says Updating on the drawing only once a rebuild has lasted its 300 ms', () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(HotIndicator, { hot: running, connection: 'connected' })
      yield* play.expect(item).toHaveText('Live')
      yield* TestClock.adjust('299 millis')
      yield* play.expect(item).toHaveText('Live')
      yield* TestClock.adjust('1 millis')
      yield* play.expect(item).toHaveText('Updating')
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer())),
  )

  it.effect('keeps a landed change on the bar for its four seconds, then goes back to Live', () =>
    Effect.gen(function* () {
      yield* hoverIntent.loadPreviewCard
      const s = yield* HtmlScene.make(HotIndicator, { hot: idle, connection: 'connected' })
      s.expect(item).toHaveText('Live')
      s.props({ hot: landed, connection: 'connected' })
      s.expect(item).toHaveText('Web UI · 84 ms')
      const key = HotBar.keys.change(landed)
      s.subscription(Subscription.keyOf('hot-settle', key), HotIndicatorMessage.Settled({ key }))
      s.expect(item).toHaveText('Live')
    }),
  )

  it.effect('gives the change its own part and duration, so only the part name is ever cut', () =>
    Effect.gen(function* () {
      yield* hoverIntent.loadPreviewCard
      const s = yield* HtmlScene.make(HotIndicator, { hot: idle, connection: 'connected' })
      s.props({ hot: { phase: 'idle' as const, problem: null, last: change }, connection: 'connected' })
      // The bar has no room for the scope every plugin shares: it says the name that tells them apart.
      s.expect(Locator.attr('data-hot-part')).toHaveText('threads')
      s.expect(Locator.attr('data-hot-took')).toHaveText('120 ms')
      // The state's own word is a third element, and in this state there is none: the check is the word.
      s.expect(Locator.attr('data-hot-word')).toBeAbsent()
      s.props({
        hot: { phase: 'idle' as const, problem: null, last: { ...change, detail: 'handed over', result: 'handed-over' as const } },
        connection: 'connected',
      })
      s.expect(Locator.attr('data-hot-took')).toBeAbsent()
    }),
  )

  it.effect('says a plugin’s own name in the bar and cuts it itself, and keeps the whole one in the card', () =>
    Effect.gen(function* () {
      yield* hoverIntent.loadPreviewCard
      assert.strictEqual(HotBar.name('@notrecode/integration-queue'), 'integration-queue')
      assert.strictEqual(HotBar.name('@notrecode/plugin-integration-queue'), 'integration-queue')
      assert.strictEqual(HotBar.name('@acme/thing'), 'thing')
      assert.strictEqual(HotBar.name('Web UI'), 'Web UI')
      assert.strictEqual(HotBar.name('Core'), 'Core')
      // A name the bar's room holds is said whole, so its box hugs it and the gap before the duration stays the same.
      assert.strictEqual(HotBar.brief('integration-queue'), 'integration-queue')
      assert.strictEqual(HotBar.brief('a'.repeat(20)), 'a'.repeat(20))
      assert.strictEqual(HotBar.brief('a'.repeat(21)), `${'a'.repeat(19)}…`)

      const scoped = { ...change, what: '@notrecode/integration-queue' }
      // What the item was mounted on is history: only a change that lands while it is drawn is fresh.
      const s = yield* HtmlScene.make(HotIndicator, { hot: idle, connection: 'connected' })
      s.props({ hot: { phase: 'idle' as const, problem: null, last: scoped }, connection: 'connected' })
      s.expect(Locator.attr('data-hot-part')).toHaveText('integration-queue')
      s.expect(Locator.attr('data-hot-took')).toHaveText('120 ms')
      s.click(item)
      // The card has the room the bar does not: it says the name the server reported, whole.
      s.expect(Locator.attr('data-hot-value', 'change')).toHaveText('@notrecode/integration-queue')
    }),
  )

  it.effect('opens the card above the bar on a press, with when, change and result, and Escape closes it', () =>
    Effect.gen(function* () {
      yield* hoverIntent.loadPreviewCard
      const s = yield* HtmlScene.make(HotIndicator, { hot: { phase: 'idle' as const, problem: null, last: change }, connection: 'connected' })
      s.expect(Locator.attr('data-hot-card')).toBeAbsent()
      s.click(item)
      s.expect(Locator.attr('data-hot-card')).toExist()
      s.expect(item).toHaveAttribute('aria-expanded', 'true')
      s.expect(Locator.attr('data-hot-card')).toHaveAttribute('data-side', 'top')
      s.expect(Locator.attr('data-hot-value', 'when')).toHaveText(/^\d{2}:\d{2}:\d{2} · /u)
      s.expect(Locator.attr('data-hot-value', 'change')).toHaveText('@notrecode/threads')
      s.expect(Locator.attr('data-hot-value', 'file')).toHaveText('plugins/threads/src/ui/thread-list.ts')
      s.expect(Locator.attr('data-hot-value', 'result')).toHaveText('Reloaded in 120 ms')
      s.keydown(item, 'Escape')
      s.expect(Locator.attr('data-hot-card')).toBeAbsent()
    }),
  )

  it.effect('shows a failed build’s error, the file and line it names, its Copy, and the version still running', () =>
    Effect.gen(function* () {
      yield* hoverIntent.loadPreviewCard
      const s = yield* HtmlScene.make(HotIndicator, { hot: broken, connection: 'connected' })
      s.click(item)
      s.expect(Locator.attr('data-hot-error')).toHaveText(problem)
      s.expect(Locator.attr('data-hot-copy')).toExist()
      s.expect(Locator.attr('data-hot-earlier')).toHaveText('The previous version is still running.')
      // The error opens with its own place: a second line under it would repeat the same fact.
      s.expect(Locator.attr('data-hot-place')).toBeAbsent()
      // The server's own failure line puts the place inside a sentence, so the card names it on a line of its own.
      const reported = { phase: 'failed' as const, problem: `web build failed: ${problem}; the open pages keep the build they have`, last: null }
      s.props({ hot: reported, connection: 'connected' })
      s.expect(Locator.attr('data-hot-place')).toHaveText('plugins/threads/src/ui/thread-list.ts:12')
      assert.strictEqual(HotBar.place(problem), 'plugins/threads/src/ui/thread-list.ts:12')
      assert.strictEqual(
        HotBar.place('web build failed: plugins/threads/src/ui/thread-list.ts:12:5 unexpected token'),
        'plugins/threads/src/ui/thread-list.ts:12',
      )
      assert.strictEqual(HotBar.place('the build ran out of memory'), '')
      // A failed result is the error block itself: the card says one fact once.
      s.props({ hot: broken, connection: 'connected' })
      s.expect(Locator.attr('data-hot-value', 'result')).toBeAbsent()

      // A page that cannot see the server does not claim which build runs.
      s.props({ hot: broken, connection: 'closed' })
      s.expect(Locator.attr('data-hot-earlier')).toBeAbsent()

      // A build that worked says nothing about a failure.
      s.props({ hot: landed, connection: 'connected' })
      s.expect(Locator.attr('data-hot-error')).toBeAbsent()
      s.expect(Locator.attr('data-hot-copy')).toBeAbsent()
      s.expect(Locator.attr('data-hot-earlier')).toBeAbsent()
    }),
  )

  it.effect('announces a failure and the recovery from it politely, and says nothing for a success', () =>
    Effect.gen(function* () {
      yield* hoverIntent.loadPreviewCard
      const s = yield* HtmlScene.make(HotIndicator, { hot: idle, connection: 'connected' })
      s.expect(Locator.attr('data-hot-voice')).toHaveText('')
      s.expect(Locator.attr('data-hot-voice')).toHaveAttribute('role', 'status')
      assert.isFalse(s.subscriptions.includes(Subscription.keyOf('hot-voice', 'live')), 'a page that opens on a live server announces nothing')

      s.props({ hot: broken, connection: 'connected' })
      const said = HotBar.voice(broken, false)
      assert.strictEqual(said.text, `Update failed. ${problem}`)
      s.subscription(Subscription.keyOf('hot-voice', said.key), HotIndicatorMessage.Voiced(said))
      s.expect(Locator.attr('data-hot-voice')).toHaveText(`Update failed. ${problem}`)

      s.props({ hot: landed, connection: 'connected' })
      const back = HotBar.voice(landed, true)
      s.subscription(Subscription.keyOf('hot-voice', back.key), HotIndicatorMessage.Voiced(back))
      s.expect(Locator.attr('data-hot-voice')).toHaveText('Updates are live again.')

      // A change that lands after the recovery is a glance again: its words are empty.
      const after = HotBar.voice(landed, false)
      assert.strictEqual(after.text, '')
      s.subscription(Subscription.keyOf('hot-voice', after.key), HotIndicatorMessage.Voiced(after))
      s.expect(Locator.attr('data-hot-voice')).toHaveText('')
    }),
  )

  it.effect('drops the recovery’s words while the rebuild that may fix the failure runs, and says them when a change lands', () =>
    Effect.gen(function* () {
      yield* hoverIntent.loadPreviewCard
      // A page that opens on a live server, then sees the build fail: the failure is the news it says.
      const s = yield* HtmlScene.make(HotIndicator, { hot: idle, connection: 'connected' })
      s.props({ hot: broken, connection: 'connected' })
      const failure = HotBar.voice(broken, false)
      assert.isTrue(failure.standing, 'a failure is standing once it is said')
      s.subscription(Subscription.keyOf('hot-voice', failure.key), HotIndicatorMessage.Voiced(failure))
      s.expect(Locator.attr('data-hot-voice')).toHaveText(`Update failed. ${problem}`)

      // The save after a failure starts a rebuild that can end in the same failure again: its start is no recovery.
      s.props({ hot: retrying, connection: 'connected' })
      const hush = HotBar.voice(retrying, true)
      assert.strictEqual(hush.text, '')
      assert.isTrue(hush.standing, 'the failure still stands while the rebuild runs')
      assert.notStrictEqual(hush.key, failure.key, 'the silence is its own message, so the region is left saying nothing')
      s.subscription(Subscription.keyOf('hot-voice', hush.key), HotIndicatorMessage.Voiced(hush))
      s.expect(Locator.attr('data-hot-voice')).toHaveText('')

      // The change that lands after it is the recovery, and the failure stops standing.
      s.props({ hot: landed, connection: 'connected' })
      const back = HotBar.voice(landed, true)
      assert.strictEqual(back.text, 'Updates are live again.')
      assert.isFalse(back.standing)
      s.subscription(Subscription.keyOf('hot-voice', back.key), HotIndicatorMessage.Voiced(back))
      s.expect(Locator.attr('data-hot-voice')).toHaveText('Updates are live again.')

      // A change that lands while nothing failed is a glance: no words at all.
      assert.strictEqual(HotBar.voice(landed, false).text, '')
      assert.strictEqual(HotBar.voice(running, false).text, '', 'a rebuild of a build that worked says nothing either')
      assert.strictEqual(HotBar.voice(running, true).text, '')
    }),
  )

  it.effect('puts the card away on a second press, and when focus leaves the item and its card', () =>
    Effect.gen(function* () {
      yield* hoverIntent.loadPreviewCard
      const s = yield* HtmlScene.make(HotIndicator, { hot: broken, connection: 'connected' })
      s.click(item)
      s.expect(Locator.attr('data-hot-card')).toExist()
      s.expect(item).toHaveAttribute('aria-expanded', 'true')
      s.click(item)
      s.expect(Locator.attr('data-hot-card')).toBeAbsent()
      s.expect(item).toHaveAttribute('aria-expanded', 'false')

      // Tab from the item into the card stays inside it: Copy error is reachable, and a step inside keeps the card open.
      s.click(item)
      s.expect(Locator.attr('data-hot-copy')).toExist()
      s.fire(Locator.attr('data-hot-copy'), 'focusout', { within: true, disabled: false }).expectIgnored()
      s.expect(Locator.attr('data-hot-card')).toExist()
      // Tab out of the item and the card puts it away.
      s.fire(Locator.attr('data-hot-copy'), 'focusout', { within: false, disabled: false })
      s.expect(Locator.attr('data-hot-card')).toBeAbsent()
      // So does the item losing focus to the rest of the page, with the card shut before it.
      s.click(item)
      s.expect(Locator.attr('data-hot-card')).toExist()
      s.fire(item, 'focusout', { within: false, disabled: false })
      s.expect(Locator.attr('data-hot-card')).toBeAbsent()
    }),
  )

  // In a browser the press focuses the button before the click lands (`mousedown`), so the card is open by the time the
  // click arrives: a bare `click` in a scene cannot show what that does to it.
  it.effect('keeps a card its focus opened through the first press, and puts it away with the second', () =>
    Effect.gen(function* () {
      yield* hoverIntent.loadPreviewCard
      const s = yield* HtmlScene.make(HotIndicator, { hot: broken, connection: 'connected' })
      s.fire(item, 'focus', { focusVisible: true })
      s.expect(Locator.attr('data-hot-card')).toExist()
      s.click(item)
      s.expect(Locator.attr('data-hot-card')).toExist()
      s.expect(item).toHaveAttribute('aria-expanded', 'true')
      s.click(item)
      s.expect(Locator.attr('data-hot-card')).toBeAbsent()
      s.expect(item).toHaveAttribute('aria-expanded', 'false')
    }),
  )

  it.effect('keeps a card a hover rest opened through the first press, and puts it away with the second', () =>
    Effect.gen(function* () {
      yield* hoverIntent.loadPreviewCard
      const s = yield* HtmlScene.make(HotIndicator, { hot: broken, connection: 'connected' })
      s.fire(item, 'mouseenter')
      s.subscription(Subscription.keyOf('hot-rest', 'hot'), HotIndicatorMessage.Rested())
      s.expect(Locator.attr('data-hot-card')).toExist()
      // The person reached for the card with the pointer and the click is that reach: it does not shut it under them.
      s.click(item)
      s.expect(Locator.attr('data-hot-card')).toExist()
      s.click(item)
      s.expect(Locator.attr('data-hot-card')).toBeAbsent()
    }),
  )

  it.effect('leaves Enter and Space to the button’s own click, so one keypress is one press', () =>
    Effect.gen(function* () {
      yield* hoverIntent.loadPreviewCard
      const s = yield* HtmlScene.make(HotIndicator, { hot: broken, connection: 'connected' })
      // A button turns Enter and Space into a click itself: reading them here as well would toggle twice and change nothing.
      s.keydown(item, 'Enter').expectIgnored()
      s.keydown(item, ' ').expectIgnored()
      s.fire(item, 'focus', { focusVisible: true })
      s.expect(Locator.attr('data-hot-card')).toExist()
      // The click each of them sends: the card a press opened is what the space bar's own click closes.
      s.click(item)
      s.expect(Locator.attr('data-hot-card')).toExist()
      s.click(item)
      s.expect(Locator.attr('data-hot-card')).toBeAbsent()
      // Escape is the item's own key: the browser has no click for it.
      s.keydown(item, 'Escape')
      s.click(item)
      s.expect(Locator.attr('data-hot-card')).toExist()
      s.keydown(item, 'Escape')
      s.expect(Locator.attr('data-hot-card')).toBeAbsent()
    }),
  )

  it.effect('names a failure’s file and line relative to the checkout, once', () =>
    Effect.gen(function* () {
      yield* hoverIntent.loadPreviewCard
      const checkout = '/Users/someone/dev/checkout/thread-1'
      const absolute = `${checkout}/plugins/threads/src/ui/thread-list.ts`
      const shown = `${absolute}:12:5 unexpected token`
      assert.strictEqual(HotBar.relative(absolute), 'plugins/threads/src/ui/thread-list.ts')
      assert.strictEqual(HotBar.relative('plugins/threads/src/ui/thread-list.ts'), 'plugins/threads/src/ui/thread-list.ts')
      assert.strictEqual(HotBar.place(shown), 'plugins/threads/src/ui/thread-list.ts:12')

      const s = yield* HtmlScene.make(HotIndicator, {
        hot: { phase: 'failed' as const, problem: shown, last: { ...change, file: absolute, result: 'failed' as const, detail: shown } },
        connection: 'connected',
      })
      s.click(item)
      // The error keeps its words and says the path a person reads; the card never repeats it on a second line.
      s.expect(Locator.attr('data-hot-error')).toHaveText('plugins/threads/src/ui/thread-list.ts:12:5 unexpected token')
      s.expect(Locator.attr('data-hot-place')).toBeAbsent()
      // The error already names that file, so the File row is left out rather than cut.
      s.expect(Locator.attr('data-hot-fact', 'file')).toBeAbsent()

      // A file the error does not name keeps a row of its own, relative to the checkout too.
      s.props({ hot: { phase: 'idle' as const, problem: null, last: { ...change, file: absolute } }, connection: 'connected' })
      s.expect(Locator.attr('data-hot-value', 'file')).toHaveText('plugins/threads/src/ui/thread-list.ts')
    }),
  )

  it.effect('says no hot change happened yet before the first save', () =>
    Effect.gen(function* () {
      yield* hoverIntent.loadPreviewCard
      const s = yield* HtmlScene.make(HotIndicator, { hot: idle, connection: 'connected' })
      s.fire(item, 'mouseenter')
      s.subscription(Subscription.keyOf('hot-rest', 'hot'), HotIndicatorMessage.Rested())
      s.expect(Locator.attr('data-hot-empty')).toHaveText('No hot change yet')
    }),
  )

  it.effect('formats when a change happened and what the server did with it', () =>
    Effect.sync(() => {
      assert.match(hotChangeWhen(0, 0), /^\d{2}:\d{2}:\d{2} · just now$/u)
      assert.match(hotChangeWhen(0, 120_000), /^\d{2}:\d{2}:\d{2} · 2 min ago$/u)
      assert.match(hotChangeWhen(0, 7_200_000), / · 2 h ago$/u)
      assert.strictEqual(hotChangeResult({ ...change, result: 'reloaded' }), 'Reloaded in 120 ms')
      assert.strictEqual(hotChangeResult({ ...change, result: 'built', detail: '840 ms' }), 'Built in 840 ms')
      assert.strictEqual(hotChangeResult({ ...change, result: 'built', detail: '17723 ms' }), 'Built in 17.7 s')
      assert.strictEqual(hotChangeResult({ ...change, result: 'handed-over', detail: 'handed over' }), 'Handed over to a fresh server')
      assert.strictEqual(hotChangeResult({ ...change, result: 'restart-needed', detail: null }), 'Applies after notre serve --restart')
      assert.strictEqual(hotChangeResult({ ...change, result: 'failed', detail: 'syntax error' }), 'Failed: syntax error')
    }),
  )

  it.effect('leaves the rail foot alone and draws the one item in the bar’s own slot, only while a server is hot', () =>
    Effect.gen(function* () {
      const page = yield* bootShell()
      yield* appeared(page.element, '#thread-title')
      page.root.send(ShellMessage.ReceivedStatus({ status: 'connected' }))
      page.root.send(ShellMessage.ReceivedHot({ hot: null }))
      assert.isNull(page.element.querySelector('[data-rail-foot] [data-ui-item="core:hot"]'), 'no hot control at the rail foot')
      assert.isNull(page.element.querySelector('#hot'), 'and no bolt on the page while nothing is hot')

      page.root.send(ShellMessage.ReceivedHot({ hot: landed }))
      yield* appeared(page.element, '[data-ui-region="statusbar.items"] [data-ui-item="core:hot"] #hot[data-hot-state="idle"]')
      const drawn = page.element.querySelector('[data-ui-region="statusbar.items"] [data-ui-item="core:hot"]')
      assert.isNotNull(drawn)
      assert.strictEqual(drawn?.parentElement?.getAttribute('data-ui-region'), 'statusbar.items')
      assert.strictEqual(page.element.querySelectorAll('#hot').length, 1, 'one item, not a dot beside it')
    }).pipe(Effect.scoped),
  )
})
