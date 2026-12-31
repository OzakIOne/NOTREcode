import { Button } from '@effect/ui-kit'
import { buttonClasses } from './button-classes.ts'
import { iconMasks } from './icons.ts'
import { type KitEntry, type KitExample, kitLayout } from './kit.ts'

const variants = [
  ['primary', 'Approve', 'The one main action of a view.'],
  ['secondary', 'Reject', 'Every other action.'],
  ['accent', 'Next step', 'A step forward that is not the main action.'],
  ['ghost', 'Cancel', 'A quiet action in a toolbar or a row.'],
  ['danger', 'Remove plugin', 'Destroys something; asks first.'],
] as const

export const buttonKit: KitEntry = {
  id: 'button',
  title: 'Button',
  group: 'Actions',
  source: "import { Button } from '@effect/ui-kit'; import { buttonClasses } from '@notrecode/web-plugin/button-classes'",
  covers: ['@effect/ui-kit#Button', '@notrecode/web-plugin/button-classes'],
  description:
    "The kit's Button (press by click, Space or Enter) dressed in one of buttonClasses: a variant and a size; a press shifts its fill, never its scale. At most one primary per view.",
  keywords: ['action', 'press', 'cta', 'icon button'],
  props: [
    { name: 'props.disabled', type: 'boolean', default: 'false', description: 'Not pressable; dimmed.' },
    { name: 'props.type', type: "'button' | 'submit'", default: "'button'", description: 'The native button type.' },
    { name: 'onPress', type: 'Msg', description: 'The message a press sends.' },
    {
      name: 'class',
      type: 'keyof typeof buttonClasses',
      description: 'primary, secondary, accent, ghost, danger, Sm sizes, icon, iconSm, iconHeader, iconSquare.',
    },
  ],
  usage: "Button(h, { props: { type: 'button' }, onPress: Message.Saved() }).class(buttonClasses.primary).children('Save')",
  examples: [
    ...variants.map(([variant, label, what]): KitExample => ({
      id: variant,
      label: `${variant[0]?.toUpperCase()}${variant.slice(1)}: ${what}`,
      states: ['variant'],
      code: `Button(h, { props: { type: 'button' }, onPress: Message.Pressed() }).class(buttonClasses.${variant}).children('${label}')`,
      render: (h, act) =>
        Button(h, { props: { type: 'button' }, onPress: act(`Pressed ${label}`) })
          .class(buttonClasses[variant])
          .children(label),
    })),
    {
      id: 'sizes',
      label: 'Sizes: default, Sm and ghost Sm',
      states: ['size'],
      code: "Button(h, { onPress }).class(buttonClasses.secondarySm).children('Small')",
      render: (h, act) =>
        h.div.class(kitLayout.row).children(
          Button(h, { props: { type: 'button' }, onPress: act('Pressed Default') })
            .class(buttonClasses.secondary)
            .children('Default'),
          Button(h, { props: { type: 'button' }, onPress: act('Pressed Small') })
            .class(buttonClasses.secondarySm)
            .children('Small'),
          Button(h, { props: { type: 'button' }, onPress: act('Pressed Small ghost') })
            .class(buttonClasses.ghostSm)
            .children('Small ghost'),
        ),
    },
    {
      id: 'disabled',
      label: 'Disabled',
      states: ['disabled'],
      code: "Button(h, { props: { type: 'button', disabled: true }, onPress }).class(buttonClasses.primary).children('Approve')",
      render: (h, act) =>
        h.div.class(kitLayout.row).children(
          Button(h, { props: { type: 'button', disabled: true }, onPress: act('Pressed Approve') })
            .class(buttonClasses.primary)
            .children('Approve'),
          Button(h, { props: { type: 'button', disabled: true }, onPress: act('Pressed Reject') })
            .class(buttonClasses.secondary)
            .children('Reject'),
        ),
    },
    {
      id: 'loading',
      label: 'Loading: busy and not pressable, the words say what runs',
      states: ['loading'],
      code: "Button(h, { props: { type: 'button', disabled: true }, onPress }).class(buttonClasses.primary).attr('aria-busy', 'true').children('Saving…')",
      render: (h, act) =>
        Button(h, { props: { type: 'button', disabled: true }, onPress: act('Pressed Saving') })
          .class(buttonClasses.primary)
          .attr('aria-busy', 'true')
          .children('Saving…'),
    },
    {
      id: 'icon',
      label: 'Icon only: the name is its aria-label',
      states: ['variant'],
      code: "Button(h, { onPress }).attr('aria-label', 'Search').class(buttonClasses.icon).children(h.span.class(iconMasks.search).attr('aria-hidden', 'true'))",
      render: (h, act) =>
        h.div.class(kitLayout.row).children(
          Button(h, { props: { type: 'button' }, onPress: act('Pressed Search') })
            .attr('aria-label', 'Search')
            .class(buttonClasses.icon)
            .children(h.span.class(iconMasks.search).attr('aria-hidden', 'true')),
          Button(h, { props: { type: 'button' }, onPress: act('Pressed Settings') })
            .attr('aria-label', 'Settings')
            .class(buttonClasses.iconSquare)
            .children(h.span.class(iconMasks.settings).attr('aria-hidden', 'true')),
        ),
    },
  ],
}
