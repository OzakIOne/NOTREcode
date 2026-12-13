import { Command, Component, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { css } from '@notrecode/design/css'
import { IslandEvents, type IslandModule, IslandParams } from '@notrecode/web-plugin'
import { isNotExposed, KernelClient } from '@notrecode/web-plugin/client'
import { classes, inlineError, phoneTargets } from '@notrecode/web-plugin/design'
import { describeError } from '@notrecode/web-plugin/errors'
import { iconMasks } from '@notrecode/web-plugin/icons'
import { stackReadable, stackText } from '@notrecode/web-plugin/stack-card'
import { Effect, Schema } from 'effect'
import { triggersDisable, triggersFire, triggersList, wakeMe } from '../contracts.ts'

/**
 * The thread's automations, the triggers plugin's slot item of `thread.composer.dock` (DSH's thread automations), under
 * the goal (200) and above the queue: every trigger armed for this thread (`triggers.list`, enabled only), reminders and
 * recurring prompts alike, with how often it fired, Run now (`triggers.fire`) and Cancel (`triggers.disable`). + Remind
 * arms another wake-up (`wake.me` on a timer: 30 minutes, 2 hours, tomorrow) and reads the list again; the palette's
 * `page.triggers.remind` and `notre wake` arm the same. Nothing armed draws nothing.
 */

const Reminder = Schema.Struct({ id: Schema.String, summary: Schema.String, fires: Schema.Number })

const After = Schema.Literals(['30m', '2h', '1d'])

export const ThreadRemindersMessage = UiSchema.TaggedEnum({
  /** The slot's thread, read from the island's params once it mounts. */
  Started: { threadId: Schema.String },
  Loaded: { reminders: Schema.Array(Reminder) },
  Failed: { message: Schema.String },
  Cancelled: { id: Schema.String },
  RanNow: { id: Schema.String },
  ToggledRemind: {},
  PickedRemind: { after: After },
})
type ThreadRemindersMessage = typeof ThreadRemindersMessage.Type

const Model = Schema.Struct({ threadId: Schema.String, reminders: Schema.Array(Reminder), error: Schema.String, picking: Schema.Boolean })

const list = (client: KernelClient['Service'], threadId: string) =>
  client.invoke(triggersList, { threadId, enabled: true }).pipe(
    Effect.map(found =>
      ThreadRemindersMessage.Loaded({ reminders: found.map(trigger => ({ id: trigger.id, summary: trigger.summary, fires: trigger.fires })) }),
    ),
    Effect.catch(error =>
      Effect.succeed(
        isNotExposed(error)
          ? ThreadRemindersMessage.Loaded({ reminders: [] })
          : ThreadRemindersMessage.Failed({ message: `Could not read the reminders: ${describeError(error)}` }),
      ),
    ),
  )

/** The thread this slot item sits under: the shell passes it as the island's `threadId` param. */
export class StartThreadReminders extends Command.Service<StartThreadReminders>()('thread-reminders/Start', {
  args: {},
  success: ThreadRemindersMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const threadId = (yield* IslandParams).threadId ?? ''

      return () => Effect.succeed(ThreadRemindersMessage.Started({ threadId }))
    }),
  )
}

export class LoadReminders extends Command.Service<LoadReminders>()('thread-reminders/Load', {
  args: { threadId: Schema.String },
  success: ThreadRemindersMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return ({ threadId }) => list(client, threadId)
    }),
  )
}

export class CancelReminder extends Command.Service<CancelReminder>()('thread-reminders/Cancel', {
  args: { threadId: Schema.String, id: Schema.String, now: Schema.optionalKey(Schema.Boolean) },
  success: ThreadRemindersMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      // `now`: Run now fires it once (its own checks apply) and keeps it armed; otherwise Cancel disarms it.
      return ({ threadId, id, now }) =>
        (now === true
          ? Effect.asVoid(client.invoke(triggersFire, { id, summary: 'run now from the thread' }))
          : Effect.asVoid(client.invoke(triggersDisable, { id }))
        ).pipe(
          Effect.andThen(list(client, threadId)),
          Effect.catch(error => Effect.succeed(ThreadRemindersMessage.Failed({ message: `Could not cancel it: ${describeError(error)}` }))),
        )
    }),
  )
}

/** Arms a wake-up for the thread (`wake.me` on a timer), then reads the list again so the new one shows. */
export class SetReminder extends Command.Service<SetReminder>()('thread-reminders/Set', {
  args: { threadId: Schema.String, after: After },
  success: ThreadRemindersMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return ({ threadId, after }) =>
        client.invoke(wakeMe, { threadId, on: 'timer', target: after }).pipe(
          Effect.andThen(list(client, threadId)),
          Effect.catch(error => Effect.succeed(ThreadRemindersMessage.Failed({ message: `The reminder was not set: ${describeError(error)}` }))),
        )
    }),
  )
}

const styles = {
  part: css.class({ display: 'flex', flexDirection: 'column', gap: 0.25 }),
  row: css.class({ display: 'flex', alignItems: 'center', gap: 1, minHeight: '32px', paddingInline: 1.5, color: 'fg-muted', fontSize: 'sm' }),
  summary: css.class({ minWidth: 0, flex: 1 }),
  fires: css.class({ flex: 'none', color: 'fg-subtle', fontSize: 'xs' }),
  head: css.class({ display: 'flex', alignItems: 'center', gap: 1, minHeight: '28px', paddingInline: 1.5, color: 'fg-subtle', fontSize: 'xs' }),
  picks: css.class({ display: 'flex', flexWrap: 'wrap', gap: 0.5, paddingInline: 1.5 }),
  action: css.class({
    flex: 'none',
    minHeight: '28px',
    paddingInline: 1,
    border: 0,
    borderRadius: 'sm',
    backgroundColor: 'transparent',
    color: 'fg-subtle',
    font: 'inherit',
    fontSize: 'xs',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover', color: 'fg' },
  }),
}

const picks = [
  ['30m', 'In 30 minutes'],
  ['2h', 'In 2 hours'],
  ['1d', 'Tomorrow'],
] as const

const Def = Html.component({ name: 'ThreadReminders', model: Model, message: ThreadRemindersMessage, events: IslandEvents })

export const ThreadRemindersNoDeps = Def.make({
  init: $ => $.set({ threadId: '', reminders: [], error: '', picking: false }).run(StartThreadReminders.make()),
  update: {
    Started: ($, { threadId }) => (threadId === '' ? $.evolve({ threadId }) : $.evolve({ threadId }).run(LoadReminders.make({ threadId }))),
    Loaded: ($, { reminders }) => $.evolve({ reminders, error: '' }),
    Failed: ($, { message }) => $.evolve({ error: message }),
    Cancelled: ($, { id }) => $.run(CancelReminder.make({ threadId: $.model.threadId, id })),
    RanNow: ($, { id }) => $.run(CancelReminder.make({ threadId: $.model.threadId, id, now: true })),
    ToggledRemind: $ => $.evolve({ picking: !$.model.picking }),
    PickedRemind: ($, { after }) =>
      $.model.threadId === '' ? $.evolve({ picking: false }) : $.evolve({ picking: false }).run(SetReminder.make({ threadId: $.model.threadId, after })),
  },
  view: (h, model) => {
    if (model.reminders.length === 0 && model.error === '') return h.div.attr('data-part', 'reminders').attr('hidden', '')
    const button = (options: { readonly label: string; readonly message: ThreadRemindersMessage; readonly attrs: Readonly<Record<string, string>> }) =>
      h.button.attr('type', 'button').class(classes(styles.action, phoneTargets)).attrs(options.attrs).on('click', options.message).children(options.label)
    return h.div
      .class(styles.part)
      .attr('data-part', 'reminders')
      .attr('aria-label', 'Automations')
      .children(
        h.div.class(styles.head).children(
          h.span.children(`Automations · ${model.reminders.length}`),
          button({
            label: '+ Remind',
            message: ThreadRemindersMessage.ToggledRemind(),
            attrs: { 'data-reminders-action': 'remind', 'aria-expanded': model.picking ? 'true' : 'false' },
          }),
        ),
        model.picking &&
          h.div
            .class(styles.picks)
            .children(
              ...picks.map(([after, label]) =>
                button({ label, message: ThreadRemindersMessage.PickedRemind({ after }), attrs: { 'data-remind-after': after } }),
              ),
            ),
        ...model.reminders.map(reminder =>
          h.div
            .key(reminder.id)
            .class(styles.row)
            .attr('data-reminder', reminder.id)
            .children(
              h.span.class(iconMasks.clock).attr('aria-hidden', 'true'),
              h.span.class(classes(styles.summary, stackText)).attrs(stackReadable(reminder.summary)).children(reminder.summary),
              reminder.fires !== 0 && h.span.class(styles.fires).children(`fired ${reminder.fires}×`),
              button({
                label: 'Run now',
                message: ThreadRemindersMessage.RanNow({ id: reminder.id }),
                attrs: { 'data-reminder-action': 'run', 'aria-label': `Run now: ${reminder.summary}` },
              }),
              button({
                label: 'Cancel',
                message: ThreadRemindersMessage.Cancelled({ id: reminder.id }),
                attrs: { 'data-reminder-action': 'cancel', 'aria-label': `Cancel: ${reminder.summary}` },
              }),
            ),
        ),
        model.error !== '' && h.p.class(inlineError).attr('role', 'alert').children(model.error),
      )
  },
})

export const ThreadReminders = ThreadRemindersNoDeps.pipe(
  Component.provide([StartThreadReminders.layer, LoadReminders.layer, CancelReminder.layer, SetReminder.layer], { local: true }),
)

export default { component: ThreadReminders, events: IslandEvents } satisfies IslandModule
