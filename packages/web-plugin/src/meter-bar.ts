import type { Html } from '@effect/ui/html'
import { Meter, Progress } from '@effect/ui-kit'
import { css } from '@notrecode/design/css'

type MeterBarTone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger'

/**
 * A quantity against its limit as a thin bar (GitHub's storage meter, Linear's cycle progress): a muted track, a fill in
 * one of the tokens a view already paints with, no label inside it. The caller writes the number (`42%`, `3/7`) in its
 * own text next to the bar. The kit's `Meter` or `Progress` gives the role, clamps the value to `0..max` and sets
 * `aria-valuenow`, `aria-valuemin` and `aria-valuemax`.
 */
const styles = {
  track: css.class({
    display: 'block',
    boxSizing: 'border-box',
    width: '100%',
    height: '4px',
    borderRadius: 'xs',
    backgroundColor: 'bg-muted',
    overflow: 'hidden',
    '&[data-size="md"]': { height: '6px' },
    '&[data-size="lg"]': { height: '8px' },
  }),
  fill: css.class({
    display: 'block',
    backgroundColor: 'fg-muted',
    '&[data-tone="accent"]': { backgroundColor: 'accent' },
    '&[data-brand="claude"]': { backgroundColor: 'maker-anthropic' },
    '&[data-brand="codex"]': { backgroundColor: 'maker-openai' },
    '&[data-brand="opencode"]': { backgroundColor: 'maker-opencode' },
    '&[data-brand="google"]': { backgroundColor: 'maker-google' },
    '&[data-brand="mistral"]': { backgroundColor: 'maker-mistral' },
    '&[data-brand="vibe"]': { backgroundColor: 'maker-mistral' },
    '&[data-brand="deepseek"]': { backgroundColor: 'maker-deepseek' },
    '&[data-tone="success"]': { backgroundColor: 'success' },
    '&[data-tone="warning"]': { backgroundColor: 'warning' },
    '&[data-tone="danger"]': { backgroundColor: 'danger' },
  }),
}

/**
 * `auto`: the share of `max` read against the thresholds, so a budget or a quota keeps its ramp without painting the fill.
 * `health` is the same ramp starting green, for a level where low is good news (a machine's CPU, memory, disk).
 */
const toneOf = (input: {
  readonly tone: MeterBarTone | 'auto' | 'health'
  readonly share: number
  readonly thresholds: { readonly warning: number; readonly danger: number }
}): MeterBarTone => {
  if (input.tone !== 'auto' && input.tone !== 'health') return input.tone
  if (input.share >= input.thresholds.danger) return 'danger'
  if (input.share >= input.thresholds.warning) return 'warning'
  return input.tone === 'health' ? 'success' : 'accent'
}

export const meterBar = <Msg>(
  h: Html.H<Msg>,
  input: {
    /** Required when several bars render side by side. */
    readonly key?: string
    readonly value: number
    /** Default 100. */
    readonly max?: number
    /** `progressbar` for work toward done (sub-items), `meter` (the default) for a level that stands still. */
    readonly role?: 'meter' | 'progressbar'
    /** The accessible name: the bar has no visible label. */
    readonly label: string
    readonly valueText?: string
    /** Default `neutral`. */
    readonly tone?: MeterBarTone | 'auto' | 'health'
    /** Shares of `max` for `auto` and `health`; default `{ warning: 0.8, danger: 1 }`. */
    readonly thresholds?: { readonly warning: number; readonly danger: number }
    /** Track height: `sm` 4 px (default), `md` 6 px, `lg` 8 px. */
    readonly size?: 'sm' | 'md' | 'lg'
    /** Provider brand key (`claude`, `codex`, `google`…): tints healthy `accent` bars with the maker's brand colour. */
    readonly brand?: string | null
  },
) => {
  const max = input.max ?? 100
  const props = { value: input.value, min: 0, max, ...(input.valueText === undefined ? {} : { valueText: input.valueText }) }
  const tone = toneOf({
    tone: input.tone ?? 'neutral',
    share: max <= 0 ? 0 : input.value / max,
    thresholds: input.thresholds ?? { warning: 0.8, danger: 1 },
  })
  const track = h.div
    .class(styles.track)
    .attr('data-size', input.size ?? 'sm')
    .attr('aria-label', input.label)
  const fill = h.div
    .class(styles.fill)
    .attr('data-tone', tone)
    .attr('data-brand', tone === 'accent' && input.brand !== undefined && input.brand !== null ? input.brand : undefined)
  const keyed = input.key === undefined ? {} : { key: input.key }
  return input.role === 'progressbar'
    ? Progress(h, { ...keyed, props, view: bar => bar.root(track).children(bar.indicator(fill)) })
    : Meter(h, { ...keyed, props, view: bar => bar.root(track).children(bar.indicator(fill)) })
}
