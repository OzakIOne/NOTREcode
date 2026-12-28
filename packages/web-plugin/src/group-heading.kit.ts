import { groupHeading, groupHeadingToggle } from './group-heading.ts'
import { type KitEntry, kitLayout } from './kit.ts'

export const groupHeadingKit: KitEntry = {
  id: 'group-heading',
  title: 'Group heading',
  group: 'Display',
  source: "import { groupHeading, groupHeadingToggle } from '@notrecode/web-plugin/group-heading'",
  covers: ['@notrecode/web-plugin/group-heading'],
  description:
    'The line over one foldable group of rows: a chevron that turns, the group’s word, its count, and the whole line as the press target (Enter and Space fold it too). It sticks over its rows while they scroll and stays opaque, so a long group passes under it. A folded group that holds a failure says so in its count and does not open.',
  keywords: ['group', 'fold', 'collapse', 'heading', 'sticky', 'stage', 'state'],
  props: [
    { name: 'group', type: 'string', description: 'The group’s key: its id, its rows’ `aria-labelledby` and what it is remembered by.' },
    { name: 'label', type: 'string', description: 'The group’s word, such as `In progress` or `Waiting`.' },
    { name: 'count', type: 'number', description: 'How many rows it holds, drawn after the word.' },
    { name: 'open', type: 'boolean', description: 'Whether its rows are drawn; `aria-expanded` says so.' },
    { name: 'onToggle', type: 'message', description: 'Sent when the line is pressed, or Enter and Space on it.' },
    { name: 'failed', type: 'boolean | undefined', description: 'A folded group that holds a failure: its count takes the danger ink and it stays folded.' },
    { name: 'note', type: 'string | undefined', description: 'What the count cannot say, drawn after it.' },
  ],
  usage:
    "h.h3.class(groupHeading.head).children(groupHeadingToggle(h, { listId, group: 'waiting', label: 'Waiting', count: 2, open: true, onToggle: Toggled({ group: 'waiting' }) }))",
  examples: [
    {
      id: 'open',
      label: 'Open, with its count',
      states: ['open'],
      code: "groupHeadingToggle(h, { listId: 'kit-groups', group: 'running', label: 'Running', count: 2, open: true, onToggle: act('Toggled Running') })",
      render: (h, act) =>
        h.div
          .class(kitLayout.stack)
          .children(
            h.h3
              .class(groupHeading.head)
              .children(
                groupHeadingToggle(h, { listId: 'kit-groups', group: 'running', label: 'Running', count: 2, open: true, onToggle: act('Toggled Running') }),
              ),
            h.p.class(kitLayout.cell).children('Two rows follow the heading.'),
          ),
    },
    {
      id: 'folded',
      label: 'Folded, and the folded one holding a failure',
      states: ['variant'],
      code: "groupHeadingToggle(h, { listId: 'kit-groups', group: 'waiting', label: 'Waiting', count: 3, open: false, onToggle: act('Toggled Waiting') })",
      render: (h, act) =>
        h.div.class(kitLayout.stack).children(
          h.h3
            .class(groupHeading.head)
            .children(
              groupHeadingToggle(h, { listId: 'kit-groups', group: 'waiting', label: 'Waiting', count: 3, open: false, onToggle: act('Toggled Waiting') }),
            ),
          h.h3.class(groupHeading.head).children(
            groupHeadingToggle(h, {
              listId: 'kit-groups',
              group: 'queued',
              label: 'Queued',
              count: 1,
              open: false,
              failed: true,
              onToggle: act('Toggled Queued'),
            }),
          ),
        ),
    },
  ],
}
