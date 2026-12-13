import { UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { IslandEvents, type IslandModule } from '@notrecode/web-plugin'
import { buttonClasses } from '@notrecode/web-plugin/button-classes'
import { Schema } from 'effect'

/**
 * Settings › Setup: the way back into the full-page first run (`?setup`), whose steps the plugins declare through
 * `onboarding.status`. A link, so the first run opens over this page and Back returns here.
 */

const SetupSectionDef = Html.component({
  name: 'SetupSection',
  model: Schema.Null,
  message: UiSchema.TaggedEnum({ Noop: {} }),
  events: IslandEvents,
})

export const SetupSection = SetupSectionDef.make({
  init: $ => $.set(null),
  update: { Noop: $ => $ },
  view: h =>
    h.div
      .attr('data-setup-section', '')
      .children(h.a.attr('id', 'settings-open-setup').attr('href', '?setup').class(buttonClasses.primary).children('Open setup')),
})

export default { component: SetupSection, events: IslandEvents } satisfies IslandModule
