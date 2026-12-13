import { PageCommands } from '@notrecode/runtime-contracts/page-commands'
import type { UiContribution } from '@notrecode/runtime-contracts/ui'
import { Schema } from 'effect'

/** The wake-ups the page offers for the focused thread: `wake.me` on a timer, after one of these. */
const RemindAfter = Schema.Literals(['30m', '2h', '1d'])

/**
 * "Remind me about this thread" (DSH's thread reminders): a page command the palette lists for the focused thread and a
 * person runs. It arms `wake.me` on a timer for that thread; the thread's automations part above the composer lists it.
 */
export const remindCommand = {
  _tag: 'PageCommand',
  plugin: 'triggers',
  id: 'page.triggers.remind',
  title: 'Remind me about this thread',
  description:
    "Wakes the focused thread after 30 minutes, 2 hours or a day (`wake.me` on a timer); the reminder shows in the thread's automations part above the composer. Run only when the user asked.",
  input: PageCommands.input(Schema.Struct({ after: RemindAfter })),
  authority: 'human',
  needsThread: true,
  run: { _tag: 'Operation', operation: 'wake.me', input: { threadId: '{threadId}', on: 'timer', target: '{input.after}' } },
  palette: [
    { label: 'Remind me in 30 minutes', keywords: 'wake reminder timer later', input: { after: '30m' }, onQuery: true },
    { label: 'Remind me in 2 hours', keywords: 'wake reminder timer later', input: { after: '2h' }, onQuery: true },
    { label: 'Remind me tomorrow', keywords: 'wake reminder timer later day', input: { after: '1d' }, onQuery: true },
  ],
} satisfies UiContribution

/**
 * The thread's automations in the stack above the composer (DSH's thread automations): under the goal (200), above the
 * queue (400). A thread with nothing armed draws nothing.
 */
export const threadRemindersItem = {
  _tag: 'SlotItem',
  plugin: 'triggers',
  slot: 'thread.composer.dock',
  id: 'triggers.reminders',
  rank: 300,
  title: 'Automations',
  source: { _tag: 'Island', module: '@notrecode/triggers/ui/thread-reminders' },
} satisfies UiContribution

/** Settings › Triggers: every trigger this installation has, not one thread's, with each one's history. Listed while triggers is on. */
export const triggersSettingsSection = {
  _tag: 'SettingsSection',
  plugin: 'triggers',
  id: 'triggers',
  title: 'Triggers',
  group: 'harness',
  category: 'advanced',
  icon: 'clock',
  keywords: 'triggers schedules cron events wake history',
  description: 'Schedules and events that start work.',
  rank: 11,
  source: { _tag: 'Island', module: '@notrecode/triggers/ui/triggers' },
} satisfies UiContribution
