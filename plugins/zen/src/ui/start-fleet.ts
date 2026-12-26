import { Command, Component, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { IslandEvents, type IslandModule } from '@notrecode/web-plugin'
import { KernelClient } from '@notrecode/web-plugin/client'
import { iconMasks } from '@notrecode/web-plugin/icons'
import { Effect, Option, Schema } from 'effect'
import { zenStyles } from './zen-styles.ts'

const FleetHost = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  status: Schema.String,
  connected: Schema.Boolean,
  platform: Schema.String,
})
type FleetHost = typeof FleetHost.Type

const FleetHostsAnswer = Schema.Struct({ hosts: Schema.Array(FleetHost) })
const decodeFleetHosts = Schema.decodeUnknownOption(FleetHostsAnswer)

const StartFleetModel = Schema.Struct({
  hosts: Schema.Array(FleetHost),
  selectedHost: Schema.String,
  pickerOpen: Schema.Boolean,
})
type StartFleetModel = typeof StartFleetModel.Type

const StartFleetMessage = UiSchema.TaggedEnum({
  Loaded: { hosts: Schema.Array(FleetHost) },
  Toggled: { open: Schema.Boolean },
  Picked: { host: Schema.String },
  UseLocalPressed: {},
})

class LoadFleetHosts extends Command.Service<LoadFleetHosts>()('zen-start-fleet/Load', {
  args: {},
  success: StartFleetMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return () =>
        client.invokeById('fleet.hosts', {}, { readOnly: true }).pipe(
          Effect.map(raw =>
            Option.match(decodeFleetHosts(raw), {
              onNone: () => StartFleetMessage.Loaded({ hosts: [] }),
              onSome: answer => StartFleetMessage.Loaded({ hosts: [...answer.hosts] }),
            }),
          ),
          Effect.orElseSucceed(() => StartFleetMessage.Loaded({ hosts: [] })),
        )
    }),
  )
}

const hostLabel = (host: FleetHost) => (host.name === '' ? host.id : host.name)

const hostIsOffline = (host: FleetHost): boolean => host.connected === false || host.status.toLowerCase() === 'offline'

const selectedHostName = (model: StartFleetModel): string => {
  if (model.selectedHost === 'local') return 'Local'
  const host = model.hosts.find(entry => entry.id === model.selectedHost)
  return host === undefined ? model.selectedHost : hostLabel(host)
}

const StartFleetDef = Html.component({ name: 'StartFleet', model: StartFleetModel, message: StartFleetMessage, events: IslandEvents })

const StartFleetNoDeps = StartFleetDef.make({
  init: $ => $.set({ hosts: [], selectedHost: 'local', pickerOpen: false }).run(LoadFleetHosts.make()),
  update: {
    Loaded: ($, { hosts }) => $.evolve({ hosts }),
    Toggled: ($, { open }) => $.evolve({ pickerOpen: open }),
    Picked: ($, { host }) => $.evolve({ selectedHost: host, pickerOpen: false }).emit(IslandEvents.Answered({ value: { _zen: 'host', host } })),
    UseLocalPressed: $ => $.evolve({ selectedHost: 'local', pickerOpen: false }).emit(IslandEvents.Answered({ value: { _zen: 'host', host: 'local' } })),
  },
  view: (h, model) => {
    const name = selectedHostName(model)
    const chip = (label: string, value: string, offline = false) =>
      h.button
        .key(value)
        .attr('type', 'button')
        .attr('data-zen-host-chip', value)
        .attr('aria-pressed', model.selectedHost === value ? 'true' : 'false')
        .class(zenStyles.chip)
        .on('click', StartFleetMessage.Picked({ host: value }))
        .children(label, offline && h.span.class(zenStyles.chipCount).children('offline'))
    const selectedHost = model.selectedHost === 'local' ? undefined : model.hosts.find(entry => entry.id === model.selectedHost)
    const fallbackOnlineHost = model.hosts.find(entry => entry.id !== model.selectedHost && !hostIsOffline(entry))
    const fallbackId = fallbackOnlineHost === undefined ? 'local' : fallbackOnlineHost.id
    const fallbackName = fallbackOnlineHost === undefined ? 'Local' : hostLabel(fallbackOnlineHost)
    const offlineBanner =
      selectedHost !== undefined && hostIsOffline(selectedHost)
        ? h.div
            .attr('data-zen-host-offline', selectedHost.id)
            .class(zenStyles.detailSection)
            .children(
              h.p.class(zenStyles.detailLabel).children(hostLabel(selectedHost) + ' is offline'),
              h.p.class(zenStyles.detailHint).children(`Your text is kept. ${fallbackName} is available right now.`),
              h.div.class(zenStyles.inlineChipRow).children(
                h.button
                  .attr('type', 'button')
                  .attr('data-zen-host-use-local', '')
                  .class(zenStyles.actionPrimary)
                  .on('click', () => (fallbackId === 'local' ? StartFleetMessage.UseLocalPressed() : StartFleetMessage.Picked({ host: fallbackId })))
                  .children(`Use ${fallbackName}`),
                h.button
                  .attr('type', 'button')
                  .attr('data-zen-host-pick', '')
                  .class(zenStyles.actionSecondary)
                  .on('click', () => StartFleetMessage.Toggled({ open: true }))
                  .children('Pick a machine'),
              ),
            )
        : null
    return h.div.class(zenStyles.hostRow).children(
      h.button
        .attr('type', 'button')
        .attr('id', 'zen-host-btn')
        .attr('aria-label', `Host: on ${name}`)
        .attr('aria-pressed', model.pickerOpen ? 'true' : 'false')
        .class(zenStyles.hostTrigger)
        .on('click', StartFleetMessage.Toggled({ open: !model.pickerOpen }))
        .children(h.span.attr('aria-hidden', 'true').class(iconMasks.globe), `on ${name}`),
      offlineBanner,
      model.pickerOpen &&
        h.div.class(zenStyles.detailSection).children(
          h.span.class(zenStyles.detailLabel).children('Runs on'),
          h.p.class(zenStyles.detailHint).children('The thread stays here. Only its agent works on the machine you pick.'),
          h.div
            .class(zenStyles.inlineChipRow)
            .attr('role', 'group')
            .attr('aria-label', 'Fleet host')
            .children(chip('Local', 'local'), ...model.hosts.map(host => chip(hostLabel(host), host.id, hostIsOffline(host)))),
        ),
    )
  },
})

const component = StartFleetNoDeps.pipe(Component.provide([LoadFleetHosts.layer], { local: true }))

export default { component, events: IslandEvents } satisfies IslandModule
