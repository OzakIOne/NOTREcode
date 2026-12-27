import { CountBadge } from './count-badge.ts'
import { type KitEntry, kitLayout } from './kit.ts'

export const countBadgeKit: KitEntry = {
  id: 'count-badge',
  title: 'Count badge',
  group: 'Display',
  source: "import { CountBadge } from '@notrecode/web-plugin/count-badge'",
  covers: ['@notrecode/web-plugin/count-badge'],
  description:
    "How many things wait in a view, on its rail item and its tab (DSH's Inbox pill): accent to look at, attention full red for a count that needs you, danger for failures, 99+ past 99.",
  keywords: ['pill', 'unread', 'count', 'notification'],
  props: [
    {
      name: 'data-tone',
      type: "'accent' | 'danger' | 'success' | 'attention'",
      description: 'The pill tone: attention is full red for a count that needs you, danger for failures.',
    },
    { name: 'CountBadge.text(count)', type: 'string', description: 'The count as the pill writes it.' },
  ],
  usage: 'h.span.class(CountBadge.pill).children(CountBadge.text(count))',
  examples: [
    {
      id: 'tones',
      label: 'Accent and danger',
      states: ['variant'],
      code: "h.span.class(CountBadge.pill).attr('data-tone', 'danger').children(CountBadge.text(3))",
      render: h =>
        h.div
          .class(kitLayout.row)
          .children(
            h.span.class(CountBadge.pill).children(CountBadge.text(2)),
            h.span.class(CountBadge.pill).attr('data-tone', 'danger').children(CountBadge.text(3)),
          ),
    },
    {
      id: 'large',
      label: 'Past 99',
      states: ['long'],
      code: 'h.span.class(CountBadge.pill).children(CountBadge.text(1240))',
      render: h => h.span.class(CountBadge.pill).children(CountBadge.text(1240)),
    },
    {
      id: 'mixed',
      label: 'Mixed: several views counting at once, their tones as stacked dots',
      states: ['variant'],
      code: "h.span.class(CountBadge.pill).attr('data-mixed', '').children(h.span.class(CountBadge.dot), h.span.class(CountBadge.dot).attr('data-wb-badge-dot', 'danger'), '5')",
      render: h =>
        h.span
          .class(CountBadge.pill)
          .attr('data-mixed', '')
          .children(h.span.class(CountBadge.dot), h.span.class(CountBadge.dot).attr('data-wb-badge-dot', 'danger'), '5'),
    },
  ],
}
