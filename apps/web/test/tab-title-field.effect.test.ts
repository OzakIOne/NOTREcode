// @vitest-environment happy-dom
import { Mount } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { describe, it } from '@effect/vitest'
import { Effect, Schema } from 'effect'
import { LayoutMessage } from '@notrecode/docklayout/ui/model'
import { TabMenu } from '../src/web/shell/tab-menu.ts'
import { ShellMessage } from '../src/web/shell/shell-model.ts'

const FocusTabTitle = Mount.make('FocusTabTitle', { args: {} }, () => Effect.void)

const Host = Html.component({ name: 'TitleFieldHost', model: Schema.Boolean, message: ShellMessage }).make({
  init: () => false,
  update: ($, message) => (message._tag === 'GotPanelsMessage' && message.message._tag === 'ClosedTab' ? $.set(true) : $),
  view: (h, closed) =>
    h.div
      .attr('data-title-field-closed', String(closed))
      .on('mousedown', ShellMessage.GotPanelsMessage({ message: LayoutMessage.ClosedTab({ panel: 'p1' }) }))
      .children(TabMenu.titleField(h, { panel: 'p1', value: 'Title' })),
})

describe('a tab title field', () => {
  it.effect('keeps a middle click inside the field, away from the tab', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(Host, {})
      s.expectMount(FocusTabTitle({}))
        .expect(Locator.attr('data-tab-title-input', 'p1'))
        .toExist()
        .fire(Locator.attr('data-tab-title-input', 'p1'), 'mousedown', { button: 1 })
        .expectDefaultPrevented(false)
        .expect(Locator.attr('data-title-field-closed', 'true'))
        .toBeAbsent()
    }),
  )
})
