import type { Html } from '@effect/ui/html'
import { Button } from '@effect/ui-kit'
import { css } from '@notrecode/design/css'
import { type PluginNeed, PluginNeeds as NeedsSchema } from '@notrecode/runtime-contracts/plugin-needs'
import { Effect, Option, Schema } from 'effect'
import { buttonClasses } from './button-classes.ts'
import type { KernelClient } from './client.ts'
import { IslandEvents } from './island.ts'

type Client = typeof KernelClient.Service

const Carrier = Schema.Struct({ needs: NeedsSchema })

/** The plugins (and settings) a failed call says it waits on; none for an error that names no dependency. */
const of = (error: unknown): ReadonlyArray<PluginNeed> =>
  Option.match(Schema.decodeUnknownOption(Carrier)(error), { onNone: () => [], onSome: carrier => carrier.needs })

/** Turns the plugin on through the operation Discover's switch calls, so the requirements and grants are its own. */
const enable = (client: Client, plugin: string): Effect.Effect<void, unknown> => Effect.asVoid(client.invokeById('plugins.enable', { id: plugin }))

/** Settings, searched for the one setting: what Set up… opens, and what an Enable that needs setup opens next. */
const setUp = (setting: string) => IslandEvents.RunCommand({ command: 'settings.section', input: { section: 'general', query: setting } })

const styles = {
  row: css.class({ display: 'flex', flexWrap: 'wrap', gap: 1, alignItems: 'center', phone: { '& button': { minHeight: 'tap' } } }),
}

/**
 * One row per need under the error that names it: Enable while its plugin is still off, Set up… for the setting it
 * needs. `enabled` lists the plugins this panel already turned on, which then offer only Set up….
 */
const actions = <M>(
  h: Html.H<M>,
  options: {
    readonly needs: ReadonlyArray<PluginNeed>
    readonly enabled: ReadonlyArray<string>
    readonly busy: boolean
    readonly onEnable: (need: PluginNeed) => M
    readonly onSetUp: (setting: string) => M
  },
) =>
  options.needs.map(need =>
    h.div
      .key(`${need.plugin}/${need.setting ?? ''}`)
      .attr('data-plugin-need', need.plugin)
      .class(styles.row)
      .children(
        options.enabled.includes(need.plugin)
          ? []
          : Button(h, { props: { type: 'button', disabled: options.busy }, onPress: options.onEnable(need) })
              .attr('data-need-action', 'enable')
              .attr('aria-label', `Enable ${need.plugin}`)
              .class(buttonClasses.primarySm)
              .children(`Enable ${need.plugin}`),
        need.setting === undefined
          ? []
          : Button(h, { props: { type: 'button' }, onPress: options.onSetUp(need.setting) })
              .attr('data-need-action', 'set-up')
              .attr('aria-label', `Set up ${need.setting}`)
              .class(buttonClasses.secondarySm)
              .children('Set up…'),
      ),
  )

/** An error's dependency on another plugin, as data: read it, act on it, draw it. */
export const PluginNeeds = { of, enable, setUp, actions } as const
