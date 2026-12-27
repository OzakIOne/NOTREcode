import { Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { css } from '@notrecode/design/css'
import { IslandEvents, type IslandModule } from '@notrecode/web-plugin'
import { changeEvents } from '@notrecode/web-plugin/change-signals'
import { KernelClient } from '@notrecode/web-plugin/client'
import { LiveRead } from '@notrecode/web-plugin/live-read'
import { Effect, Schema } from 'effect'
import { accountsNext, NextPick, SpentAccount } from '../contracts.ts'
import { accountWatch } from './account-changes.ts'

/**
 * The quota ring at the end of the thread list's toolbar (`threads.list-toolbar`), set by `ai-accounts.quotaRing` (off by
 * default). It reads the setting, then `accounts.next {}` (recorded readings only, no CLI), and draws nothing when the
 * setting is off or the read fails. The arc is the share used; an unread quota draws "?", never 0%. A press opens the
 * Quota panel (`ai-accounts-quota`). It reads again when an account or its quota changes, through the same feeds the
 * plugin's other views follow, and never on a timer.
 */

export const quotaRingKey = 'ai-accounts.quotaRing'

/** The answer `accounts.next` gives, as both quota views store it. */
export const QuotaAnswer = Schema.Struct({
  next: Schema.NullOr(NextPick),
  others: Schema.Array(NextPick),
  spent: Schema.Array(SpentAccount),
})
export type QuotaAnswer = typeof QuotaAnswer.Type

export const RingMessage = UiSchema.TaggedEnum({
  Loaded: { next: Schema.NullOr(NextPick), spent: Schema.Array(SpentAccount) },
  Hidden: {},
  Pressed: {},
})
export type RingMessage = typeof RingMessage.Type

const ConfiguredRing = Schema.Struct({
  settings: Schema.Array(Schema.Struct({ value: Schema.NullOr(Schema.Boolean) })),
})

/** Reads `ai-accounts.quotaRing`, then `accounts.next {}` only when it is on. */
export const readQuotaRing = Effect.gen(function* () {
  const client = yield* KernelClient
  const configured = yield* client
    .invokeById('config.get', { keys: [quotaRingKey] }, { readOnly: true })
    .pipe(Effect.flatMap(Schema.decodeUnknownEffect(ConfiguredRing)))
  if (configured.settings[0]?.value !== true) return RingMessage.Hidden()
  const answer = yield* client.invoke(accountsNext, {})

  return RingMessage.Loaded({ next: answer.next, spent: answer.spent })
}).pipe(
  // A status the page cannot read draws nothing, as the setting off does: it never claims a quota or an account.
  Effect.match({ onFailure: () => RingMessage.Hidden(), onSuccess: message => message }),
)

export const liveQuotaRing = LiveRead.follow({
  changes: changeEvents({
    watch: [accountWatch(change => change !== 'working')],
    reloads: true,
    settings: key => key === quotaRingKey,
  }),
  read: readQuotaRing,
  failed: () => RingMessage.Hidden(),
})

const usePercent = (usedPercent: number | null) => Math.max(0, Math.min(100, usedPercent ?? 0))

const styles = {
  button: css.class({
    position: 'relative',
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    flex: 'none',
    minWidth: '28px',
    minHeight: '28px',
    padding: 0,
    border: 0,
    borderRadius: 'sm',
    backgroundColor: 'transparent',
    color: 'fg-muted',
    font: 'inherit',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover', color: 'fg' },
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus', outlineOffset: '-2px' },
    phone: { minWidth: '44px', minHeight: '44px', width: '44px', height: '44px' },
    touch: { minHeight: '44px' },
  }),
  mark: css.class({ position: 'relative', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flex: 'none' }),
  svg: css.class({ display: 'block', flex: 'none' }),
  track: css.class({ stroke: 'border-strong' }),
  arc: css.class({ stroke: 'fg-muted' }),
  arcAccent: css.class({ stroke: 'accent' }),
  unknown: css.class({
    position: 'absolute',
    inset: 0,
    display: 'grid',
    placeItems: 'center',
    color: 'fg-muted',
    fontSize: '3xs',
    fontWeight: 'medium',
    lineHeight: 'none',
  }),
}

/** The ring mark: a track and an arc for what is used. */
export const quotaRingMark = <M>(h: Html.H<M>, input: { readonly usedPercent: number | null; readonly size: number; readonly accent?: boolean }) => {
  const radius = 8.5
  const circumference = 2 * Math.PI * radius
  const dash = input.usedPercent === null ? null : `${(usePercent(input.usedPercent) / 100) * circumference} ${circumference}`
  return h
    .el('svg')
    .attr('viewBox', '0 0 24 24')
    .attr('width', String(input.size))
    .attr('height', String(input.size))
    .attr('aria-hidden', 'true')
    .attr('focusable', 'false')
    .attr('class', styles.svg)
    .children(
      h
        .el('circle')
        .attr('class', styles.track)
        .attrs({ cx: '12', cy: '12', r: String(radius), fill: 'none', 'stroke-width': '3' }),
      dash !== null &&
        h
          .el('circle')
          .attr('class', input.accent === true ? styles.arcAccent : styles.arc)
          .attrs({
            cx: '12',
            cy: '12',
            r: String(radius),
            fill: 'none',
            'stroke-width': '3',
            'stroke-dasharray': dash,
            transform: 'rotate(-90 12 12)',
          }),
    )
}

const ringWords = (next: NextPick | null, spent: boolean) => {
  if (next === null && spent) return 'No account has quota left. Open Quota to see when each one resets.'
  if (next === null) return 'No account available. Open Quota to add or sign in to an account.'
  if (next.usedPercent === null) return `Quota: ${next.name}, usage unknown`
  return `Quota: ${next.name}, ${Math.round(next.usedPercent)} percent used`
}

const Model = Schema.Struct({ shown: Schema.Boolean, next: Schema.NullOr(NextPick), spent: Schema.Boolean })

const Def = Html.component({ name: 'QuotaRing', model: Model, message: RingMessage, events: IslandEvents })

export const QuotaRing = Def.make({
  init: $ => $.set({ shown: false, next: null, spent: false }),
  update: {
    Loaded: ($, { next, spent }) => $.evolve({ shown: true, next, spent: spent.length > 0 }),
    Hidden: $ => $.evolve({ shown: false, next: null, spent: false }),
    Pressed: $ => $.emit(IslandEvents.OpenPanel({ kind: 'ai-accounts-quota', params: {} })),
  },
  subscriptions: () => [Subscription.make('quota', liveQuotaRing)],
  view: (h, model) => {
    if (!model.shown) return h.span.attr('data-quota-ring-off', '').attr('hidden', '')
    const next = model.next
    const percent = next?.usedPercent ?? null
    const unknown = percent === null
    const words = ringWords(next, model.spent)
    const mark = h.span
      .class(styles.mark)
      .children(quotaRingMark(h, { usedPercent: percent, size: 20 }), unknown && h.span.class(styles.unknown).attr('aria-hidden', 'true').children('?'))
    return h.button
      .attr('type', 'button')
      .attr('data-quota-ring', next === null ? 'none' : next.account)
      .attr('data-quota-usage', unknown ? 'unknown' : String(Math.round(percent ?? 0)))
      .attr('aria-label', words)
      .attr('data-tip', words)
      .class(styles.button)
      .on('click', RingMessage.Pressed())
      .children(mark)
  },
})

export default { component: QuotaRing, events: IslandEvents } satisfies IslandModule
