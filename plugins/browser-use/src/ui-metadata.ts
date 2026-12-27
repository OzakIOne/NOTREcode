import { contributeUi, type UiContribution } from '@notrecode/runtime-contracts/ui'

/** Above the composer while an agent has the person's Chrome: what it asks, and Stop. Nothing otherwise. */
const chromeDockItem = {
  _tag: 'SlotItem',
  plugin: 'browser-use',
  slot: 'thread.composer.dock',
  id: 'browser-use.session',
  rank: 455,
  when: [{ param: 'scope', not: 'draft' }],
  title: 'Browser use',
  source: { _tag: 'Island', module: '@notrecode/browser-use/ui/session-card' },
} satisfies UiContribution

export const browserUseUi = contributeUi({ plugin: 'browser-use', entries: [chromeDockItem] })
