import { Command, Component, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { css } from '@maocode/design/css'
import { IslandEvents, type IslandModule, IslandParams } from '@maocode/web-plugin'
import { TextKit } from '@maocode/runtime-contracts/text'
import { classes, inlineError, truncate } from '@maocode/web-plugin/design'
import { Clock, Effect, Option, Schema } from 'effect'
import { DelegationResults } from '../contracts.ts'

/**
 * The moment the subagents reported back (DSH's "Subagent run completed 22:04", owner round 11, r11-img4; `@dshfiles/chat`
 * `turn-trigger.ts`, MIT): the message `delegation.report` posts to the coordinator, drawn from its `delegation.results`
 * part (`timeline.part:delegation.results`) in place of its text. Each child's state, outcome and time already sit in
 * the delegating turn's subagent list (`turn-subagents.ts`), so the notice is one quiet line: how many reported, how many
 * of them failed, and when. A child resumed because it handed its task back is not in that list as a result: it keeps
 * its own line and Open thread.
 *
 * Everything it draws travels with the slot (`IslandParams`: the part's `data` and the message's `at`): it reads nothing.
 */

const decodeResults = Schema.decodeUnknownOption(Schema.fromJsonString(DelegationResults))

/** "22:04" today, "Dec 1, 22:04" another day: DSH's notice clock. */
const clockOf = (at: number, now: number): string => {
  const date = new Date(at)
  const time = date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
  if (date.toDateString() === new Date(now).toDateString()) return time
  return `${date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}, ${time}`
}

export const ResultsNoticeMessage = UiSchema.TaggedEnum({
  Loaded: { results: DelegationResults, at: Schema.Number, now: Schema.Number },
  Failed: { message: Schema.String },
  /** Open thread: a resumed child's thread in a tab. */
  PressedOpen: { threadId: Schema.String },
})

/** The part this notice stands for, from the slot's params: decoded once, at mount. */
export class ReadResults extends Command.Service<ReadResults>()('results-notice/Read', { args: {}, success: ResultsNoticeMessage }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const params = yield* IslandParams
      return () =>
        Effect.map(Clock.currentTimeMillis, now =>
          Option.match(decodeResults(params['data'] ?? ''), {
            onNone: () =>
              ResultsNoticeMessage.Failed({ message: 'This report of the subagents could not be read: open the Subagents panel for their results.' }),
            onSome: results => ResultsNoticeMessage.Loaded({ results, at: Number(params['at'] ?? '0'), now }),
          }),
        )
    }),
  )
}

const bot = css.class({
  display: 'inline-flex',
  flex: 'none',
  width: '14px',
  height: '14px',
  backgroundColor: 'currentColor',
  maskRepeat: 'no-repeat',
  maskPosition: 'center',
  maskSize: 'contain',
  maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='1.75' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M12 8V4H8'/%3E%3Crect width='16' height='12' x='4' y='8' rx='2'/%3E%3Cpath d='M2 14h2'/%3E%3Cpath d='M20 14h2'/%3E%3Cpath d='M15 13v2'/%3E%3Cpath d='M9 13v2'/%3E%3C/svg%3E")`,
})

const styles = {
  notices: css.class({ display: 'flex', flexDirection: 'column', gap: 0.25, margin: 0, padding: 0, listStyle: 'none' }),
  line: css.class({ display: 'flex', alignItems: 'center', gap: 1, minHeight: '28px', color: 'fg-muted', fontSize: 'sm', phone: { minHeight: '44px' } }),
  time: css.class({ flex: 'none', color: 'fg-subtle', fontSize: 'xs', fontVariantNumeric: 'tabular-nums' }),
  title: css.class({ minWidth: 0, color: 'fg-subtle' }),
  failed: css.class({ color: 'danger-ink' }),
  open: css.class({
    display: 'inline-flex',
    flex: 'none',
    alignItems: 'center',
    gap: 0.5,
    marginLeft: 'auto',
    minHeight: '28px',
    paddingInline: 0.75,
    border: 0,
    borderRadius: 'sm',
    backgroundColor: 'transparent',
    color: 'fg-muted',
    font: 'inherit',
    fontSize: 'xs',
    fontWeight: 'normal',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover', color: 'fg' },
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus' },
    phone: { minHeight: '44px', minWidth: '44px', justifyContent: 'center' },
  }),
}

const ResultsNoticeModel = Schema.Struct({
  results: DelegationResults,
  at: Schema.Number,
  now: Schema.Number,
  error: Schema.String,
})

const Def = Html.component({ name: 'SubagentResults', model: ResultsNoticeModel, message: ResultsNoticeMessage, events: IslandEvents })

export const ResultsNoticeNoDeps = Def.make({
  init: $ => $.set({ results: { children: [], resumed: [] }, at: 0, now: 0, error: '' }).run(ReadResults.make()),
  update: {
    Loaded: ($, { results, at, now }) => $.evolve({ results, at, now, error: '' }),
    Failed: ($, { message }) => $.evolve({ error: message }),
    PressedOpen: ($, { threadId }) => $.emit(IslandEvents.OpenPanel({ kind: 'thread', params: { threadId } })),
  },
  view: (h, model) => {
    const clock = model.at === 0 ? '' : clockOf(model.at, model.now)
    const reported = model.results.children.length
    const failed = model.results.children.filter(child => child.state !== 'completed').length
    return h.ul
      .class(styles.notices)
      .attr('data-subagent-results', String(reported))
      .children(
        reported === 0
          ? null
          : h.li
              .key('reported')
              .class(styles.line)
              .attr('data-part', 'subagent-reported')
              .children(
                h.span.class(bot).attr('aria-hidden', 'true'),
                `${TextKit.plural({ count: reported, one: 'subagent' })} reported back`,
                failed === 0 ? null : h.span.class(styles.failed).children(`· ${failed} failed`),
                clock === '' ? null : h.span.class(styles.time).children(clock),
              ),
        ...model.results.resumed.map(child =>
          h.li
            .key(`resumed:${child.threadId}`)
            .class(styles.line)
            .attr('data-part', 'subagent-resumed')
            .children(
              h.span.class(bot).attr('aria-hidden', 'true'),
              'Subagent handed its task back, resumed',
              h.span.class(classes(styles.title, truncate)).children(child.title),
              h.button
                .attr('type', 'button')
                .class(styles.open)
                .attr('data-part', 'subagent-resumed-open')
                .on('click', ResultsNoticeMessage.PressedOpen({ threadId: child.threadId }))
                .children('Open thread'),
            ),
        ),
        model.error === '' ? null : h.li.class(inlineError).attr('role', 'alert').children(model.error),
      )
  },
})

/** Each notice reads its own slot's params (`local`): a shared layer would read the first notice's for all. */
export const ResultsNotice = ResultsNoticeNoDeps.pipe(Component.provide([ReadResults.layer], { local: true }))

export default { component: ResultsNotice, events: IslandEvents } satisfies IslandModule
