// @vitest-environment happy-dom
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { IslandEvents } from '@notrecode/web-plugin'
import { Effect } from 'effect'
import { threadRemindersItem } from '../src/ui-metadata.ts'
import threadRemindersIsland, {
  CancelReminder,
  LoadReminders,
  SetReminder,
  StartThreadReminders,
  ThreadReminders,
  ThreadRemindersMessage,
  ThreadRemindersNoDeps,
} from '../src/ui/thread-reminders.ts'

/**
 * The thread's automations in the stack above the composer, the triggers plugin's slot item: it lists what is armed for
 * the slot's thread, runs one now, cancels one and arms another wake-up itself; an empty answer draws nothing.
 */

const part = Locator.attr('data-part', 'reminders')

const started = (threadId: string) =>
  Effect.gen(function* () {
    const s = yield* HtmlScene.make(ThreadRemindersNoDeps, {})

    s.expectHas(StartThreadReminders.make()).resolve(StartThreadReminders, ThreadRemindersMessage.Started({ threadId }))
    s.expectHas(LoadReminders.make({ threadId }))
    return s
  })

describe('the thread automations dock item', () => {
  it.effect('sits in the composer dock between the goal and the queue, and the module is the provided component', () =>
    Effect.sync(() => {
      assert.deepStrictEqual(threadRemindersItem, {
        _tag: 'SlotItem',
        plugin: 'triggers',
        slot: 'thread.composer.dock',
        id: 'triggers.reminders',
        rank: 300,
        title: 'Automations',
        source: { _tag: 'Island', module: '@notrecode/triggers/ui/thread-reminders' },
      })
      assert.strictEqual(threadRemindersIsland.component, ThreadReminders)
      assert.strictEqual(threadRemindersIsland.events, IslandEvents)
    }),
  )

  it.effect('draws nothing while nothing is armed', () =>
    Effect.gen(function* () {
      const s = yield* started('t1')
      s.resolve(LoadReminders, ThreadRemindersMessage.Loaded({ reminders: [] }))
      s.expect(part).toHaveAttribute('hidden')
    }),
  )

  it.effect('lists the thread’s armed automations, runs one now, cancels one, and arms another reminder', () =>
    Effect.gen(function* () {
      const s = yield* started('t1')
      s.resolve(
        LoadReminders,
        ThreadRemindersMessage.Loaded({
          reminders: [
            { id: 'w1', summary: 'wake t1 on timer 30m', fires: 0 },
            { id: 'w2', summary: 'every weekday at 09:00', fires: 3 },
          ],
        }),
      )
      s.expect(Locator.attr('aria-label', 'Automations')).toHaveText(/Automations · 2/u)
      s.expect(Locator.attr('data-reminder', 'w2')).toHaveText(/every weekday at 09:00fired 3×Run nowCancel/u)
      // Run now fires it once and keeps it armed; Cancel disarms it; both read the list again.
      s.click(Locator.attr('aria-label', 'Run now: every weekday at 09:00'))
      s.expectHas(CancelReminder.make({ threadId: 't1', id: 'w2', now: true })).resolve(
        CancelReminder,
        ThreadRemindersMessage.Loaded({
          reminders: [
            { id: 'w1', summary: 'wake t1 on timer 30m', fires: 0 },
            { id: 'w2', summary: 'every weekday at 09:00', fires: 4 },
          ],
        }),
      )
      s.click(Locator.attr('aria-label', 'Cancel: wake t1 on timer 30m'))
      s.expectHas(CancelReminder.make({ threadId: 't1', id: 'w1' })).resolve(
        CancelReminder,
        ThreadRemindersMessage.Loaded({ reminders: [{ id: 'w2', summary: 'every weekday at 09:00', fires: 4 }] }),
      )
      s.expect(Locator.attr('data-reminder', 'w1')).toBeAbsent()
      // + Remind offers three delays; a pick arms `wake.me` and reads the list again.
      s.click(Locator.attr('data-reminders-action', 'remind')).click(Locator.attr('data-remind-after', '2h'))
      s.expectHas(SetReminder.make({ threadId: 't1', after: '2h' })).resolve(
        SetReminder,
        ThreadRemindersMessage.Failed({ message: 'The reminder was not set: the connection dropped; retry when the dot turns green' }),
      )
      s.expect(Locator.attr('role', 'alert')).toHaveText(/The reminder was not set/u)
      s.expect(Locator.attr('data-remind-after', '2h')).toBeAbsent()
    }),
  )

  it.effect('two instances keep their own thread and their own open picker', () =>
    Effect.gen(function* () {
      const one = yield* started('t1')
      const two = yield* started('t2')
      one.resolve(LoadReminders, ThreadRemindersMessage.Loaded({ reminders: [{ id: 'w1', summary: 'in 30 minutes', fires: 0 }] }))
      two.resolve(LoadReminders, ThreadRemindersMessage.Loaded({ reminders: [{ id: 'w9', summary: 'every hour', fires: 1 }] }))
      one.click(Locator.attr('data-reminders-action', 'remind'))
      one.expect(Locator.attr('data-remind-after', '30m')).toExist()
      two.expect(Locator.attr('data-remind-after', '30m')).toBeAbsent()
      two.expect(Locator.attr('data-reminders-action', 'remind')).toHaveAttribute('aria-expanded', 'false')
      two.click(Locator.attr('aria-label', 'Cancel: every hour')).expectHas(CancelReminder.make({ threadId: 't2', id: 'w9' }))
      one.expect(Locator.attr('data-reminder', 'w1')).toExist()
      two.resolve(CancelReminder, ThreadRemindersMessage.Loaded({ reminders: [] }))
      two.expect(Locator.attr('data-reminder', 'w9')).toBeAbsent()
      one.expect(Locator.attr('data-reminder', 'w1')).toExist()
    }),
  )
})
