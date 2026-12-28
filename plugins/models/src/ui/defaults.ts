import { Command, Component, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { css } from '@notrecode/design/css'
import { Efforts, reasoningEfforts } from '@notrecode/runtime-contracts/reasoning-effort'
import { IslandEvents, IslandParams, type IslandModule } from '@notrecode/web-plugin'
import { KernelClient } from '@notrecode/web-plugin/client'
import { buttonClasses as buttons } from '@notrecode/web-plugin/button-classes'
import { IdPicker, LoadPickedIds } from '@notrecode/web-plugin/id-picker-component'
import { providerIcon } from '@notrecode/web-plugin/provider-icon'
import { SelectField } from '@notrecode/web-plugin/select-field'
import { styles } from '@notrecode/web-plugin/settings-form/styles'
import { Effect, Option, Record, Schema, Struct } from 'effect'
import { modelsList, modelNameOf, providerOf } from '../contracts.ts'
import { ModelGroups } from '../model-groups.ts'
import { Picker, PickerCatalog } from './picker-rows.ts'
import { DefaultLabels } from './default-labels.ts'

const Data = Schema.Struct({ groups: ModelGroups, catalog: PickerCatalog, id: Schema.String })
const State = Schema.Struct({ data: Schema.NullOr(Data), name: Schema.NullOr(Schema.String), editing: Schema.String })
const Msg = UiSchema.TaggedEnum({
  Loaded: { data: Data },
  Name: { name: Schema.NullOr(Schema.String) },
  Edit: { id: Schema.String },
  Save: { groups: ModelGroups },
})
class Load extends Command.Service<Load>()('models-defaults/Load', { args: {}, success: Msg }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      const params = yield* IslandParams
      const groups = Option.getOrElse(Schema.decodeUnknownOption(Schema.fromJsonString(ModelGroups))(params['value'] ?? ''), () => ({}))

      return () =>
        Effect.all(
          [
            client.invoke(modelsList, {}).pipe(Effect.orElseSucceed(() => [])),
            client.invokeById('agents.list', { includeModels: true }, { readOnly: true }).pipe(
              Effect.flatMap(Schema.decodeUnknownEffect(PickerCatalog.fields.agents)),
              Effect.orElseSucceed(() => []),
            ),
          ],
          { concurrency: 'unbounded' },
        ).pipe(Effect.map(([models, agents]) => Msg.Loaded({ data: { groups, id: params['id'] ?? '', catalog: { models, agents, accounts: [] } } })))
    }),
  )
}

const stack = css.class({ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0, width: '100%' })
const row = css.class({ display: 'flex', alignItems: 'center', gap: 2, minWidth: 0 })
const grow = css.class({ flex: '1 1 0', minWidth: 0, overflowWrap: 'anywhere' })
const quiet = css.class({ color: 'fg-muted', fontSize: 'sm' })
const groupStyle = css.class({ borderBottomWidth: '1px', borderBottomStyle: 'solid', borderColor: 'border', paddingBlock: 1 })
const start = css.class({ alignSelf: 'flex-start' })

const component = Html.component({ name: 'SharedDefaults', model: State, message: Msg, events: IslandEvents })
  .make({
    init: $ => $.set({ data: null, name: null, editing: '' }).run(Load.make({})),
    update: {
      Loaded: ($, { data }) => $.evolve({ data }),
      Name: ($, { name }) => $.evolve({ name }),
      Edit: ($, { id }) => $.evolve({ editing: id }),
      Save: ($, { groups }) =>
        $.evolve({ data: $.model.data && { ...$.model.data, groups }, name: null, editing: '' }).emit(IslandEvents.SettingChanged({ value: groups })),
    },
    view: (h, state) => {
      if (!state.data) return h.span.children('Loading models…')
      const { groups, catalog, id } = state.data
      const rows = Picker.rows({ ...catalog, query: '' }).filter(r => r.model !== '')
      const choices = new Map(rows.map(r => [Picker.runnableId(r), r]))
      const used = new Set(Object.values(groups).flatMap(g => g.routes))
      const providers = new Map(rows.map(r => [r.agentId || r.provider, r.agentId ? r.group : DefaultLabels.providerName(r.provider)]))
      const save = (value: Schema.Json) =>
        Schema.decodeUnknownOption(ModelGroups)(value).pipe(
          Option.map(groups => Msg.Save({ groups })),
          Option.getOrUndefined,
        )
      const remove = (label: string, action: () => typeof Msg.Type | undefined) =>
        h.button
          .attr('type', 'button')
          .class(styles.entryRemove)
          .attr('aria-label', 'Remove ' + label)
          .on('click', action)
          .children('×')
      const name = state.name?.trim() ?? ''
      const create = () => (name && !Object.hasOwn(groups, name) ? save({ ...groups, [name]: { routes: [] } }) : undefined)
      return h.div
        .class(stack)
        .attr('id', id)
        .children(
          h.span.class(quiet).children('Share effort and context limits across models, with optional provider overrides.'),
          ...Object.entries(groups).map(([title, group]) => {
            const set = (patch: Readonly<Record<string, Schema.Json>>) => save({ ...groups, [title]: { ...group, ...patch } })
            const overrides = group.providers ?? {}
            const available = [...providers].filter(([key]) => !Object.hasOwn(overrides, key))
            const prefix = id + '-' + encodeURIComponent(title)
            const fields = (key?: string) => {
              const current = key ? (overrides[key] ?? {}) : group
              const change = (field: 'effort' | 'contextCap', value: string | number | undefined) => {
                const next = value === undefined ? Struct.omit(current, [field]) : { ...current, [field]: value }

                return key ? set({ providers: { ...overrides, [key]: next } }) : save({ ...groups, [title]: next })
              }
              const scope = prefix + (key ? '-provider-' + key : '')
              const cap = scope + '-cap'
              const editing = state.editing === cap
              const label = key ? (providers.get(key) ?? DefaultLabels.providerName(key)) : title
              return h.div.class(row).children(
                h.div.class(grow).children(
                  h.span.class(quiet).children('Effort'),
                  SelectField(h, {
                    key: scope,
                    props: {
                      id: scope + '-effort',
                      label: label + ' effort',
                      wide: true,
                      value: current.effort ?? '',
                      placeholder: key ? 'Use group' : 'Model default',
                      options: [
                        { value: '', label: key ? 'Use group' : 'Model default' },
                        ...reasoningEfforts.map(value => ({ value, label: Efforts.label(value) })),
                      ],
                    },
                    onEmit: ({ value }) => change('effort', value || undefined),
                  }),
                ),
                h.div.class(grow).children(
                  h.label.class(quiet).attr('for', cap).children('Context cap'),
                  h.input
                    .class(styles.field)
                    .attr('id', cap)
                    .attr('inputmode', 'numeric')
                    .attr('placeholder', key ? 'Use group' : 'Model limit')
                    .value(current.contextCap === undefined ? '' : editing ? String(current.contextCap) : DefaultLabels.tokenCount(current.contextCap))
                    .on('focus', Msg.Edit({ id: cap }))
                    .on('blur', Msg.Edit({ id: '' }))
                    .on('change', ({ value }) => change('contextCap', value.trim() === '' ? undefined : Number(value))),
                ),
              )
            }
            return h.div
              .key(title)
              .class(stack, groupStyle)
              .children(
                h.div.class(row).children(
                  h.strong.class(grow).children(title),
                  remove(title, () => save(Record.remove(groups, title))),
                ),
                ...group.routes.map(route => {
                  const item = choices.get(route)
                  const label = item?.label ?? modelNameOf(route)
                  const provider = item?.agentId || providerOf(route)
                  return h.div
                    .key(route)
                    .class(row)
                    .children(
                      providerIcon(h, { agent: item?.agentId ?? '', provider, model: route }),
                      h.span.class(grow).children(label),
                      h.span.class(quiet).children(providers.get(provider) ?? DefaultLabels.providerName(provider)),
                      remove(label, () => set({ routes: group.routes.filter(r => r !== route) })),
                    )
                }),
                IdPicker(h, {
                  key: prefix,
                  props: {
                    id: prefix + '-add',
                    label: 'Add model to ' + title,
                    placeholder: 'Add model',
                    kind: 'model',
                    value: '',
                    invalid: false,
                    requires: [],
                    clearable: false,
                    choices: [...choices].filter(([route]) => !used.has(route)).map(([id, r]) => ({ id, label: r.label })),
                  },
                  onEmit: ({ value }) => (value ? set({ routes: [...group.routes, value] }) : undefined),
                }),
                fields(),
                ...Object.keys(overrides).map(key => {
                  const label = providers.get(key) ?? DefaultLabels.providerName(key)
                  return h.div
                    .key(key)
                    .class(stack)
                    .children(
                      h.div.class(row).children(
                        h.strong.class(grow).children(label + ' override'),
                        remove(label + ' override', () => set({ providers: Record.remove(overrides, key) })),
                      ),
                      fields(key),
                    )
                }),
                available.length === 0
                  ? []
                  : SelectField(h, {
                      key: prefix + '-override',
                      props: {
                        id: prefix + '-override',
                        label: 'Add provider override',
                        placeholder: 'Add provider override',
                        value: '',
                        wide: true,
                        options: available.map(([value, label]) => ({ value, label })),
                      },
                      onEmit: ({ value }) => set({ providers: { ...overrides, [value]: {} } }),
                    }),
              )
          }),
          state.name === null
            ? h.button
                .class(buttons.secondarySm, start)
                .attr('type', 'button')
                .on('click', Msg.Name({ name: '' }))
                .children('New group')
            : h.div.class(row).children(
                h.input
                  .class(styles.field)
                  .attr('aria-label', 'Group name')
                  .attr('placeholder', 'Group name')
                  .value(state.name)
                  .on('input', ({ value }) => Msg.Name({ name: value }))
                  .on('keydown', ({ key }) => (key === 'Enter' ? create() : undefined)),
                h.button
                  .attr('type', 'button')
                  .class(buttons.primarySm)
                  .disabled(!name || Object.hasOwn(groups, name))
                  .on('click', create)
                  .children('Create'),
                h.button
                  .attr('type', 'button')
                  .class(buttons.ghostSm)
                  .on('click', Msg.Name({ name: null }))
                  .children('Cancel'),
              ),
        )
    },
  })
  .pipe(Component.provide([Load.layer, LoadPickedIds.layer], { local: true }))
export default { component, events: IslandEvents } satisfies IslandModule
