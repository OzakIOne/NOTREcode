import { Command, Component, UiSchema } from '@effect/ui'
import { Effect, Schema } from 'effect'
import { Html } from '@effect/ui/html'
import { Button } from '@effect/ui-kit'
import { css } from '@notrecode/design/css'
import { IslandEvents, type IslandModule } from '@notrecode/web-plugin'
import { buttonClasses } from '@notrecode/web-plugin/button-classes'
import { KernelClient } from '@notrecode/web-plugin/client'
import { classes, settingsNote } from '@notrecode/web-plugin/design'
import { describeError } from '@notrecode/web-plugin/errors'
import { type LastCleanup, leftoversLastCleanup } from '../contracts.ts'

/**
 * Settings › Leftovers, now only the settings: the plugin's own config form is drawn under this island (the Settings
 * shell adds it for a plugin's first section), and this section adds the one way out — the panel, where the list,
 * the grouping and the actions live (owner round 84: "the leftover settings should be dedicated to settings"). One line says when
 * the automatic clean-up those settings switch on last ran and what it did (`leftovers.lastCleanup`).
 */

/** One thing it removed: its name, then the thread and the folder it had. */
const RemovedLine = Schema.Struct({ id: Schema.String, title: Schema.String, where: Schema.String })

/** How many are named here; `notre leftovers last-cleanup` names them all. */
const shown = 8

const linesOf = (last: LastCleanup | null) =>
  (last?.removed ?? []).map(item => ({
    id: item.id,
    title: item.title,
    where: [item.thread === null || item.thread === item.title ? '' : `thread ${item.thread}`, item.path ?? ''].filter(part => part !== '').join(' · '),
  }))

export const LeftoversSettingsMessage = UiSchema.TaggedEnum({
  Opened: {},
  Pressed: {},
  /** The server's words about the last automatic clean-up, or why they could not be read. */
  Told: { text: Schema.String, removed: Schema.Array(RemovedLine) },
})

/** `leftovers.lastCleanup`: when the automatic clean-up last ran and what it did. */
export class LoadLastCleanup extends Command.Service<LoadLastCleanup>()('leftovers-settings/LoadLastCleanup', {
  args: {},
  success: LeftoversSettingsMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return () =>
        client.invoke(leftoversLastCleanup, {}).pipe(
          Effect.match({
            onSuccess: answer => LeftoversSettingsMessage.Told({ text: answer.summary, removed: linesOf(answer.last) }),
            onFailure: error =>
              LeftoversSettingsMessage.Told({ text: `When the automatic clean-up last ran could not be read (${describeError(error)}).`, removed: [] }),
          }),
        )
    }),
  )
}

const styles = {
  section: css.class({ display: 'flex', flexDirection: 'column', gap: 1.5 }),
  row: css.class({ display: 'flex', alignItems: 'center', gap: 2, flexWrap: 'wrap' }),
  removed: css.class({ margin: 0, paddingLeft: 4, color: 'fg-muted', fontSize: 'sm', overflowWrap: 'anywhere' }),
  text: css.class({ margin: 0, color: 'fg-muted', fontSize: 'sm', flex: '1 1 220px', minWidth: 0 }),
}

const LeftoversSettingsDef = Html.component({
  name: 'LeftoversSettings',
  model: Schema.Struct({ opened: Schema.Boolean, cleanup: Schema.String, removed: Schema.Array(RemovedLine) }),
  message: LeftoversSettingsMessage,
  events: IslandEvents,
})

export const LeftoversSettingsNoDeps = LeftoversSettingsDef.make({
  init: $ => $.set({ opened: false, cleanup: 'Reading when the automatic clean-up last ran…', removed: [] }).run(LoadLastCleanup.make()),
  update: {
    Opened: $ => $.evolve({ opened: true }).emit(IslandEvents.OpenPanel({ kind: 'leftovers', params: {} })),
    Pressed: $ => $.evolve({}),
    Told: ($, { text, removed }) => $.evolve({ cleanup: text, removed }),
  },
  view: (h, model) =>
    h.section
      .attr('data-leftovers-settings', 'section')
      .attr('aria-label', 'Leftovers')
      .class(styles.section)
      .children(
        h.div.class(styles.row).children(
          h.p.class(styles.text).children('The list, the grouping and the actions live in the Leftovers panel.'),
          Button(h, { props: { type: 'button' }, onPress: LeftoversSettingsMessage.Opened() })
            .attr('data-leftovers-action', 'open-panel')
            .attr('aria-label', 'Open Leftovers')
            .class(classes(buttonClasses.secondarySm))
            .children('Open Leftovers ↗'),
        ),
        h.p.class(settingsNote).attr('data-leftovers-cleanup', '').children(model.cleanup),
        model.removed.length === 0
          ? []
          : h.ul
              .class(styles.removed)
              .attr('data-leftovers-removed', '')
              .attr('aria-label', 'What the last automatic clean-up removed')
              .children(
                model.removed.slice(0, shown).map(item => h.li.key(item.id).children(item.where === '' ? item.title : `${item.title} · ${item.where}`)),
                model.removed.length > shown
                  ? h.li.key('more').children(`and ${String(model.removed.length - shown)} more: notre leftovers last-cleanup names them all`)
                  : [],
              ),
        model.opened ? h.p.class(settingsNote).attr('data-leftovers-opened', '').children('Opened in a tab: switch to it, or find it in the launcher.') : [],
      ),
})

export const LeftoversSettings = LeftoversSettingsNoDeps.pipe(Component.provide([LoadLastCleanup.layer], { local: true }))

export default { component: LeftoversSettings, events: IslandEvents } satisfies IslandModule
