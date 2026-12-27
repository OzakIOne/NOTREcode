import type { KitEntry } from './kit.ts'
import { staleLine } from './stale-line.ts'

export const staleLineKit: KitEntry = {
  id: 'stale-line',
  title: 'Out-of-date line',
  group: 'Feedback',
  source: "import { staleLine } from '@notrecode/web-plugin/stale-line'",
  covers: ['@notrecode/web-plugin/stale-line'],
  description: 'One quiet line under a list whose reads have failed for a while: the rows stay, the page asks again by itself, Retry asks now.',
  keywords: ['error', 'recovery', 'retry', 'timeout', 'stale', 'offline'],
  usage: "staleLine(h, { what: 'Subagents', state: model.trouble, onRetry: Message.AskedAgain() })",
  examples: [
    {
      id: 'between-tries',
      label: 'Between two tries',
      states: ['error'],
      code: "staleLine(h, { what: 'Subagents', state: 'waits', onRetry })",
      render: (h, act) => h.div.children(staleLine(h, { what: 'Subagents', state: 'waits', onRetry: act('Retry') })),
    },
  ],
}
