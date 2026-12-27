// @vitest-environment happy-dom
import { assert, describe, it } from '@effect/vitest'
import { LayoutMessage } from '@notrecode/docklayout/ui/model'
import { makeDialogHost } from '@notrecode/ui-control/dialog'
import { pageCommandId } from '@notrecode/web-plugin/palette-command'
import { Effect } from 'effect'
import { pageActions } from '../src/web/shell-actions.ts'
import { pageRegistry } from '../src/web/shell/page-registry.ts'
import { PhoneNav } from '../src/web/shell/phone-nav.ts'
import { ShellMessage, type ShellModel } from '../src/web/shell/shell-model.ts'
import { makeShellActions, makeShellUpdate } from '../src/web/shell/shell-update.ts'
import { appeared } from '@notrecode/web-testing/appeared'
import { bootShell, until } from './fixtures/shell-root.ts'

/**
 * The phone bar's Threads and Inbox places (a reload drew two places, then four: 0.0186 of shift, `load-steady.system`).
 * Both come from plugins, whose kinds register after the first frame: the bar draws both from that frame and lets `known`
 * drop one once the plugins' UI loaded, and a press that lands before its kind is here waits for it rather than being
 * refused as a view that is gone.
 */
describe('the phone bar’s Threads and Inbox places', () => {
  it('are drawn while the plugins load, and only what they brought once they did', () => {
    const loading = PhoneNav.showsPlace(false, () => false)
    assert.isTrue(loading(PhoneNav.kinds.threads), 'Threads shows from the first frame, when the bar had two places')
    assert.isTrue(loading(PhoneNav.kinds.inbox), 'Inbox shows from the first frame too')
    const loaded = PhoneNav.showsPlace(true, kind => kind === PhoneNav.kinds.threads)
    assert.isTrue(loaded(PhoneNav.kinds.threads), 'a plugin that brought its kind keeps its place')
    assert.isFalse(loaded(PhoneNav.kinds.inbox), 'the inbox plugin is off: its place goes away once loading ends')
  })

  it.effect('draw both while the plugins are on their way, and drop one whose plugin is off once they loaded', () =>
    Effect.gen(function* () {
      // The fixture's registry holds the threads plugin's list and no inbox kind, as a page with the inbox plugin off.
      const page = yield* bootShell()
      page.root.send(ShellMessage.GotPanelsMessage({ message: LayoutMessage.ChangedViewport({ phone: true }) }))
      yield* appeared(page.element, '#phone-nav')
      assert.isFalse(page.model().pluginsLoaded, 'the bar was drawn before the plugins loaded')
      assert.isNotNull(page.element.querySelector('#phone-nav-threads'), 'Threads shows from the first frame')
      assert.isNotNull(page.element.querySelector('#phone-nav-inbox'), 'and Inbox, whose kind is not here yet')
      page.root.send(ShellMessage.LoadedPluginUi({ entries: 0, enabled: [] }))
      yield* until(page.element, () => page.element.querySelector('#phone-nav-inbox') === null)
      assert.isNotNull(page.element.querySelector('#phone-nav-threads'), 'the plugin that brought its kind keeps its place')
    }).pipe(Effect.scoped),
  )

  it.effect('a quick action follows a replacement inbox and does nothing without a destination', () =>
    Effect.gen(function* () {
      const shellActions = makeShellActions(Effect.succeed(pageActions))
      yield* shellActions.load
      const shell = makeShellUpdate({ registry: pageRegistry, shellActions, dialogs: makeDialogHost() })
      const loaded = shell.update(shell.init('').model, ShellMessage.LoadedPluginUi({ entries: 0, enabled: [] })).model
      const press = ShellMessage.RanQuickAction({ action: 'inbox' })
      const absent = shell.update(loaded, press)
      assert.deepStrictEqual(kindsOf(absent.model), kindsOf(loaded))
      assert.strictEqual(absent.model.quickActions.last, loaded.quickActions.last)
      yield* Effect.acquireRelease(
        Effect.sync(() =>
          pageRegistry.registerKind({
            id: 'my-notices',
            inbox: true,
            title: 'Notifications',
            plugin: 'alternate',
            multiple: false,
            body: () => new Promise(() => undefined),
          }),
        ),
        remove => Effect.sync(remove),
      )
      assert.include(kindsOf(shell.update(loaded, press).model), 'my-notices')
    }).pipe(Effect.scoped),
  )

  it.effect('wait for the plugin of a place pressed before it registered, then open its panel', () =>
    Effect.gen(function* () {
      const shellActions = makeShellActions(Effect.succeed(pageActions))
      yield* shellActions.load
      const shell = makeShellUpdate({ registry: pageRegistry, shellActions, dialogs: makeDialogHost() })
      const started = shell.init('').model
      assert.isFalse(started.pluginsLoaded, 'the plugins are still on their way')
      const pressed = shell.update(
        started,
        ShellMessage.PressedCommand({ command: { id: pageCommandId('panel.open'), input: { kind: PhoneNav.kinds.inbox } } }),
      )
      assert.isNotNull(pressed.model.pageRun, 'the press waits for the plugin instead of being refused')
      assert.notInclude(kindsOf(pressed.model), 'notification-inbox', 'nothing opens before the kind is here')
      yield* Effect.acquireRelease(
        Effect.sync(() =>
          pageRegistry.registerKind({
            id: 'notification-inbox',
            inbox: true,
            title: 'Notifications',
            plugin: 'inbox',
            multiple: false,
            body: () => new Promise(() => undefined),
          }),
        ),
        remove => Effect.sync(remove),
      )
      const loaded = shell.update(pressed.model, ShellMessage.LoadedPluginUi({ entries: 1, enabled: ['inbox'] }))
      assert.include(kindsOf(loaded.model), 'notification-inbox', 'the panel opens once the plugin is here')
      assert.isNull(loaded.model.pageRun, 'and the press is spent')
    }).pipe(Effect.scoped),
  )
})

const kindsOf = (model: ShellModel): ReadonlyArray<string> => Object.values(model.panels.layout.panels).map(panel => panel.kind)
