import { UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Schema } from 'effect'
import { Menu } from '@notrecode/web-plugin/menu'
import { headerChip as partStyles } from '@notrecode/web-plugin/header-chip'

const PartEvent = UiSchema.TaggedEnum({ Picked: { value: Schema.String }, Closed: {} })
const PartMenuDef = Html.component({
  name: 'PartMenu',
  model: Schema.Null,
  message: PartEvent,
  events: PartEvent,
  props: Schema.Struct({ x: Schema.Number, y: Schema.Number, items: Schema.Array(Schema.Struct({ label: Schema.String, value: Schema.String })) }),
})
export const PartMenu = PartMenuDef.make({
  init: $ => $.set(null),
  update: { Picked: ($, { value }) => $.emit(PartEvent.Picked({ value })), Closed: $ => $.emit(PartEvent.Closed()) },
  view: h => {
    const open = h.props
    const items = open.items
    return Menu(h, {
      key: 'part-menu',
      props: { open: true, items, anchor: { x: open.x, y: open.y - 24, width: 0, height: 48 }, side: 'top', align: 'start' },
      onEmit: {
        Picked: ({ value }) => PartEvent.Picked({ value }),
        Highlighted: () => undefined,
        RequestedQuery: () => undefined,
        Settled: () => undefined,
        RequestedOpen: () => undefined,
        RequestedClose: () => PartEvent.Closed(),
      },
      view: menu =>
        menu.positioner(h.div.class(partStyles.positioner)).children(
          menu
            .popup(h.div.class(partStyles.popup))
            .attr('data-part', 'part-menu')
            .attr('aria-label', 'Customize')
            .children(...items.map(item => menu.item({ element: h.div, value: item.value }).class(partStyles.entry).children(item.label))),
        ),
    })
  },
})
