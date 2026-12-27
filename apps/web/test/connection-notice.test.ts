import { makeDialogHost } from '@notrecode/ui-control/dialog'
import { assert, describe, it } from '@effect/vitest'
import { createRegistry } from '@notrecode/docklayout/ui/body'
import { pluginsList } from '@notrecode/plugin-manager/contracts'
import { uiOperations } from '@notrecode/runtime-contracts/ui'
import { uiContributions } from '@notrecode/runtime-contracts/ui-contribution'
import { Effect, Stream } from 'effect'
import { TestClock } from 'effect/testing'
import { KernelClient } from '../src/web/kernel-client.ts'
import { makeShellSubscriptions, offlineGrace } from '../src/web/shell/shell-subscriptions.ts'
import { type ShellBodyRequirements, ShellLayout } from '../src/web/shell/shell-layout.ts'
import { ShellRead } from '../src/web/shell/shell-read.ts'
import { ShellMessage, type ShellModel } from '../src/web/shell/shell-model.ts'
import { makeShellActions, makeShellUpdate } from '../src/web/shell/shell-update.ts'
import { pageActions } from '../src/web/shell-actions.ts'
// @vitest-environment happy-dom

/**
 * Owner 2026-12-11: the connection bar pushed the whole page down and back up, twice for a two-second blip. A drop now
 * shows only once it outlasted its grace (`OfflineLasted`), "Back online" follows only a drop the page showed, and the
 * update card's Later puts the reload off.
 */

const registry = createRegistry<ShellBodyRequirements>()
ShellLayout.registerKinds(registry)
const shellActions = makeShellActions(Effect.succeed(pageActions))
const dialogs = makeDialogHost()
const shell = makeShellUpdate({ registry, shellActions, dialogs })
const subscriptions = makeShellSubscriptions({ shell, registry, shellActions, dialogs, loadPluginUi: () => Effect.die('no plugin UI in this test') })

const through = (model: ShellModel, ...messages: ReadonlyArray<ShellMessage>) =>
  messages.reduce((current, message) => shell.update(current, message).model, model)

const connected = through(shell.init('').model, ShellMessage.ReceivedStatus({ status: 'connected' }))
/** `web.reloadOnUpdate` off: every newer build asks through the card. */
const asking = through(connected, ShellMessage.ReceivedReloadOnUpdate({ on: false }))

describe('the connection card', () => {
  const runs = (name: string) => (model: ShellModel, message: ShellMessage) =>
    shell.update(model, message).commands.some(command => command._tag === 'Effect' && command.name === name)
  const reloads = runs('ReloadPage')

  it.effect('only continuous visible time counts towards the reconnect notice', () =>
    Effect.gen(function* () {
      const visibility = (value: DocumentVisibilityState) => {
        Object.defineProperty(document, 'visibilityState', { configurable: true, value })
        document.dispatchEvent(new Event('visibilitychange'))
      }
      const previous = document.visibilityState
      try {
        visibility('visible')
        const seen: ShellMessage[] = []
        yield* offlineGrace.pipe(
          Stream.take(1),
          Stream.runForEach(message => Effect.sync(() => seen.push(message))),
          Effect.forkChild,
        )
        yield* TestClock.adjust('1 second')
        visibility('hidden')
        yield* TestClock.adjust('30 seconds')
        assert.deepStrictEqual(seen, [])
        visibility('visible')
        yield* TestClock.adjust('1999 millis')
        assert.deepStrictEqual(seen, [])
        yield* TestClock.adjust('1 millis')
        assert.deepStrictEqual(seen, [ShellMessage.OfflineLasted()])
      } finally {
        visibility(previous)
      }
    }),
  )

  it.effect('coming back to a page that is reconnecting dials at once instead of waiting out a long pause', () =>
    Effect.gen(function* () {
      let dials = 0
      const client = KernelClient.of({
        participant: { id: 'alice', kind: 'human' },
        invoke: () => Effect.never,
        invokeById: () => Effect.never,
        stream: () => Stream.never,
        generations: Stream.empty,
        status: Stream.never,
        nextAttempt: Stream.never,
        retryNow: Effect.sync(() => {
          dials += 1
        }),
        protocol: Effect.succeed(2),
        backlog: Effect.succeed({ streams: 0, queued: 0 }),
      })
      const listens = (model: ShellModel) =>
        Stream.runDrain(subscriptions(model).find(each => each.name === 'dial-on-return')?.stream ?? Stream.empty).pipe(
          Effect.provideService(KernelClient, client),
          Effect.forkChild,
        )
      const returned = Effect.andThen(
        Effect.sync(() => document.dispatchEvent(new Event('visibilitychange'))),
        TestClock.adjust('1 millis'),
      )
      yield* listens(connected)
      yield* TestClock.adjust('1 millis')
      yield* returned
      assert.strictEqual(dials, 0, 'a connected page has nothing to dial')
      yield* listens(through(connected, ShellMessage.ReceivedStatus({ status: 'reconnecting' })))
      yield* TestClock.adjust('1 millis')
      assert.strictEqual(dials, 0, 'dropping alone leaves the pause to the transport')
      yield* returned
      assert.strictEqual(dials, 1)
    }),
  )

  it('a blip shorter than the grace draws nothing, going or coming back', () => {
    const dropped = through(connected, ShellMessage.ReceivedStatus({ status: 'reconnecting' }))
    assert.isFalse(dropped.offlineShown)
    const back = through(dropped, ShellMessage.ReceivedStatus({ status: 'connected' }))
    assert.isFalse(back.reconnected)
  })

  it('a drop that outlasted the grace shows, and its return says Back online', () => {
    const shown = through(connected, ShellMessage.ReceivedStatus({ status: 'reconnecting' }), ShellMessage.OfflineLasted())
    assert.isTrue(shown.offlineShown)
    const back = through(shown, ShellMessage.ReceivedStatus({ status: 'connected' }))
    assert.isTrue(back.reconnected)
    assert.isFalse(back.offlineShown)
  })

  it('a grace that ends after the connection came back shows nothing', () => {
    const back = through(connected, ShellMessage.ReceivedStatus({ status: 'reconnecting' }), ShellMessage.ReceivedStatus({ status: 'connected' }))
    assert.isFalse(through(back, ShellMessage.OfflineLasted()).offlineShown)
  })

  it('a server that refuses the page keeps the page trying and offers its reload, until it is back', () => {
    const waits = (refused: boolean) => ShellMessage.ReceivedNextAttempt({ next: { attempt: 3, at: 5000, refused } })
    const dropped = through(connected, ShellMessage.ReceivedStatus({ status: 'reconnecting' }), ShellMessage.OfflineLasted())
    assert.isFalse(reloads(through(dropped, waits(false)), ShellMessage.RetriedConnection()), 'nothing answers: Retry now dials')
    const refused = through(dropped, waits(true))
    assert.isTrue(reloads(refused, ShellMessage.RetriedConnection()))
    assert.isTrue(through(refused, ShellMessage.ReceivedNextAttempt({ next: null })).connectionRefused, 'while the next attempt dials')
    assert.isFalse(through(refused, waits(false)).connectionRefused, 'the server went away: Retry now again')
    assert.isFalse(through(refused, ShellMessage.ReceivedStatus({ status: 'connected' })).connectionRefused)
  })

  it('Later puts the reload off', () => {
    const ready = through(asking, ShellMessage.ReceivedUpdate({ refused: [] }))
    assert.isTrue(ready.updateReady)
    assert.isFalse(through(ready, ShellMessage.DismissedUpdate()).updateReady)
  })

  it('Later keeps what a refused read left out: views and commands still say they need the reload', () => {
    const held = (model: ShellModel) => ({ views: ShellRead.pluginUiHeld(model), commands: ShellRead.pluginCommandsHeld(model) })
    const after = (...refused: ReadonlyArray<string>) => held(through(asking, ShellMessage.ReceivedUpdate({ refused }), ShellMessage.DismissedUpdate()))
    assert.deepStrictEqual(after(), { views: false, commands: false }, 'a newer build that refused nothing: every read still answers')
    assert.deepStrictEqual(after(uiContributions.id), { views: true, commands: true })
    assert.deepStrictEqual(after(pluginsList.id), { views: true, commands: false })
    assert.deepStrictEqual(after(uiOperations.id), { views: true, commands: false })
    assert.deepStrictEqual(after('threads.watch'), { views: false, commands: false })
  })

  // Owner 2026-12-18: an agent could not reload the page onto a newer build; only the card's button did.
  const reloadsWhenQuiet = runs('ReloadWhenQuiet')
  const reloadsOntoUpdate = runs('ReloadOntoUpdate')

  it('page.connection.retry reloads onto a waiting build, also while connected', () => {
    const retry = pageActions().find(each => each.name === 'connection.retry')
    if (retry === undefined) return assert.fail('page.connection.retry is declared')
    const ready = through(asking, ShellMessage.ReceivedUpdate({ refused: [] }))
    const asked = retry.run({ m: ShellMessage, model: ready, correlationId: '', input: {} })
    assert.deepStrictEqual(asked, [ShellMessage.RetriedConnection()])
    assert.isTrue(reloads(ready, ShellMessage.RetriedConnection()))
    assert.isString(retry.run({ m: ShellMessage, model: connected, correlationId: '', input: {} }), 'nothing waits: a message, no reload')
  })

  // Owner 2026-12-19: "auto-reload the page instead of showing a notification (only when needed)".
  it('web.reloadOnUpdate (the default) reloads at a quiet moment without the card; off, the card asks', () => {
    assert.isTrue(connected.reloadOnUpdate, 'on before the setting is read: its default')
    const waiting = through(connected, ShellMessage.ReceivedUpdate({ refused: [] }))
    assert.isFalse(waiting.updateReady, 'no card while the page waits for its moment')
    assert.isTrue(waiting.reloadWaiting)
    assert.isTrue(reloadsWhenQuiet(connected, ShellMessage.ReceivedUpdate({ refused: [] })))
    assert.isFalse(reloadsWhenQuiet(waiting, ShellMessage.ReceivedUpdate({ refused: [] })), 'one wait for any number of newer builds')
    assert.isFalse(reloads(connected, ShellMessage.ReceivedUpdate({ refused: [] })), 'never a reload under the person')

    const needsPerson = through(waiting, ShellMessage.ReloadNeedsPerson())
    assert.isTrue(needsPerson.updateReady, 'a field the reload would empty: the card asks')
    assert.isFalse(needsPerson.reloadWaiting)

    assert.isTrue(reloadsOntoUpdate(waiting, ShellMessage.QuietMomentCame()))
    const turnedOff = through(waiting, ShellMessage.ReceivedReloadOnUpdate({ on: false }))
    assert.isFalse(reloadsOntoUpdate(turnedOff, ShellMessage.QuietMomentCame()), 'turned off while waiting: no reload')
    assert.isTrue(through(turnedOff, ShellMessage.QuietMomentCame()).updateReady, 'the card asks instead')
    assert.isTrue(turnedOff.updateReady, 'the card shows the moment the setting turns off')

    const off = through(asking, ShellMessage.ReceivedUpdate({ refused: [] }))
    assert.isTrue(off.updateReady)
    assert.isFalse(reloadsWhenQuiet(asking, ShellMessage.ReceivedUpdate({ refused: [] })))
    assert.isTrue(reloadsWhenQuiet(off, ShellMessage.ReceivedReloadOnUpdate({ on: true })), 'turned on while the card waits')
    assert.isFalse(through(off, ShellMessage.ReceivedReloadOnUpdate({ on: true })).updateReady)
  })
})
