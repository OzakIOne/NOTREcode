// @vitest-environment happy-dom
import { UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { assert, describe, it } from '@effect/vitest'
import { LayoutMessage } from '@notrecode/docklayout'
import type { Body } from '@notrecode/docklayout/ui/body'
import { IslandEvents } from '@notrecode/web-plugin'
import { Effect, Schema } from 'effect'
import type { ShellBodyRequirements } from '../src/web/shell/shell-layout.ts'
import { ShellMessage } from '../src/web/shell/shell-model.ts'
import { composerPopoverSlot } from '@notrecode/threads/web/thread-regions'
import { appeared } from '@notrecode/web-testing/appeared'
import { bootShell, commandMessages, shellRegistry, until } from './fixtures/shell-root.ts'

/**
 * DSH's `conversation.input.overlay` (owner round 35, item 7): a plugin's popover hangs above the focused composer card,
 * opened by the typed page command `page.composer.popover { item }` (the `/mcp-servers` row, the palette, an agent), one
 * item at a time; Escape and `{ item: '' }` close it, and the draft stays as it was.
 */

const DemoMessage = UiSchema.TaggedEnum({ Pressed: {}, Counted: {} })

const demoBody = (label: string): Body<ShellBodyRequirements> => ({
  component: Html.component({ name: 'Demo', model: Schema.Struct({ count: Schema.Number }), message: DemoMessage, events: IslandEvents }).make({
    init: () => ({ count: 0 }),
    update: {
      Pressed: $ => $.emit(IslandEvents.RunCommand({ command: 'composer.popover', input: { item: '' } })),
      Counted: $ => $.set({ count: $.model.count + 1 }),
    },
    view: (h, model) =>
      h.span.children(
        h.button.attr('data-demo', label).on('click', DemoMessage.Pressed()).children(label),
        h.button.attr('data-count', label).on('click', DemoMessage.Counted()).children(`count ${model.count}`),
      ),
  }),
  events: IslandEvents,
})

const popoverItems = (root: Element) =>
  [...root.querySelectorAll(`[data-ui-region="${composerPopoverSlot}"] [data-ui-item]`)].map(item => item.getAttribute('data-ui-item'))

describe('the composer popover slot', () => {
  it.effect('draws the one item page.composer.popover names above the composer card, and Escape or the item itself closes it', () =>
    Effect.gen(function* () {
      const registry = shellRegistry()
      for (const id of ['first', 'second'])
        registry.registerSlotItem({ slot: composerPopoverSlot, id, when: [{ param: 'popover', equals: id }], body: () => Promise.resolve(demoBody(id)) })
      const page = yield* bootShell({ registry })
      yield* appeared(page.element, '#thread-title')
      page.root.send(
        ShellMessage.GotThreadsMessage({
          key: page.model().currentPanel,
          message: { _tag: 'GotThreadViewMessage', message: { _tag: 'UpdatedDraft', value: 'half a thought' } },
        }),
      )
      assert.deepStrictEqual(popoverItems(page.element), [], 'nothing hangs above the card at rest')

      for (const message of commandMessages('composer.popover', page.model(), { item: 'second' })) page.root.send(message)
      yield* appeared(page.element, '[data-part="composer-popover"] [data-demo="second"]')
      assert.deepStrictEqual(popoverItems(page.element), ['second'], 'only the item named is drawn')
      assert.isNotNull(page.element.querySelector('[data-part="composer-card"] [data-part="composer-popover"]'), 'it hangs from the composer card')
      assert.isTrue(page.model().composerPopover === 'second')
      // Its state is its own while it is open: the shell drawing again (a generation, a name) does not remount it.
      const counter = yield* appeared(page.element, '[data-count="second"]')
      if (counter instanceof HTMLElement) counter.click()
      yield* appeared(page.element, '[data-count="second"]', 'count 1')
      page.root.send(ShellMessage.ReceivedPanelNames({ names: { threads: 'Chats' } }))
      page.root.send(ShellMessage.GotPanelsMessage({ message: LayoutMessage.ChangedViewport({ phone: false }) }))
      yield* appeared(page.element, '[data-count="second"]', 'count 1')

      page.root.send(ShellMessage.DismissedOverlays())
      yield* until(page.element, () => popoverItems(page.element).length === 0)
      assert.strictEqual(page.model().composerPopover, '')

      // The item closes itself with the same command, `{ item: '' }`, as a Done or a pick would.
      for (const message of commandMessages('composer.popover', page.model(), { item: 'first' })) page.root.send(message)
      const button = yield* appeared(page.element, '[data-part="composer-popover"] [data-demo="first"]')
      if (button instanceof HTMLElement) button.click()
      yield* until(page.element, () => popoverItems(page.element).length === 0)
      assert.strictEqual(page.model().threads[page.model().currentPanel]?.threadView.draft, 'half a thought', 'the draft is untouched')
    }).pipe(Effect.scoped),
  )
})
