import type { View } from '@effect/ui'
import type { Html } from '@effect/ui/html'
import { css } from '@notrecode/design/css'

const svgStyle = css.class({ display: 'block', width: '100%', height: 'auto', overflow: 'visible' })
export const chartSvg = <M>(
  h: Html.H<M>,
  size: { readonly w: number; readonly h: number },
  label: string,
  children: ReadonlyArray<View.Content<M> | null>,
  cls: string = svgStyle,
) =>
  h
    .el('svg')
    .attr('viewBox', `0 0 ${size.w} ${size.h}`)
    .attr('role', 'img')
    .attr('class', cls)
    .children(h.el('title').children(label), ...children)

export type DotState = 'passed' | 'failed' | 'pending'
const ink = {
  passed: css.class({ color: 'success-ink' }),
  failed: css.class({ color: 'danger-ink' }),
  pending: css.class({ color: 'fg-muted' }),
  value: css.class({ color: 'graph-1' }),
}
const layout = css.class({
  display: 'flex',
  flexDirection: 'column',
  gap: 1.5,
  width: '100%',
  maxWidth: '24rem',
  minWidth: 0,
  fontSize: 'sm',
  color: 'fg',
  overflowWrap: 'anywhere',
  fontVariantNumeric: 'tabular-nums',
})
const legend = css.class({ display: 'flex', flexWrap: 'wrap', gap: 3, fontSize: 'xs', color: 'fg-muted' })
const caption = css.class({ color: 'fg-muted', fontSize: 'xs' })
const line = css.class({ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 2fr) minmax(0, 1fr)', alignItems: 'center', gap: 2 })
const right = css.class({ textAlign: 'right' })
const mark = <M>(h: Html.H<M>, x: number, y: number, state: DotState | 'value') => {
  const group = h.el('g').attr('class', ink[state]).attr('transform', `translate(${x} ${y})`)
  if (state === 'failed')
    return group.children(h.el('path').attrs({ d: 'M-3 -3L3 3M3 -3L-3 3', stroke: 'currentColor', 'stroke-width': '2.2', 'stroke-linecap': 'round' }))
  return group.children(h.el('circle').attrs({ cx: '0', cy: '0', r: '3.5', stroke: 'currentColor', fill: state === 'pending' ? 'none' : 'currentColor' }))
}
// Only the outer image is announced. The same sentence remains available without SVG.
const figure = <M>(h: Html.H<M>, title: string, summary: string, body: ReadonlyArray<View.Content<M>>) =>
  h.div
    .class(layout)
    .attr('role', 'img')
    .attr('aria-label', title + ' — ' + summary)
    .children(
      h.div
        .class(layout)
        .attr('aria-hidden', 'true')
        .children(h.strong.children(title), ...body),
    )
const grid = <M>(h: Html.H<M>, states: ReadonlyArray<DotState | 'value'>, label: string) =>
  chartSvg(
    h,
    { w: 240, h: 12 * Math.ceil(states.length / 20) },
    label,
    states.map((state, i) => mark(h, 6 + (i % 20) * 12, 6 + Math.floor(i / 20) * 12, state)),
  )
const count = (n: number) => (Number.isSafeInteger(n) && n > 0 ? n : 0)
/** At most 100 positions. The final position may stand for fewer units. */
export const DotMatrix = <M>(h: Html.H<M>, input: { title: string; value: number; total: number }) => {
  const total = count(input.total),
    value = Math.min(total, count(input.value))
  const unit = Math.max(1, Math.ceil(total / 100))
  const n = Math.ceil(total / unit)
  const filled = value === total ? n : Math.round(value / unit)
  const summary =
    total === 0
      ? 'No observations'
      : `${value} of ${total} · one dot = ${unit}${total % unit ? ' (last = ' + (total % unit) + ')' : ''}${value !== total && value % unit ? ' · rounded' : ''}`
  return figure(h, input.title, summary, [
    ...(n
      ? [
          grid(
            h,
            Array.from({ length: n }, (_, i) => (i < filled ? 'value' : 'pending')),
            summary,
          ),
        ]
      : []),
    h.span.class(caption).children(summary),
  ])
}
/** Oldest to newest, in reading order. Never collapse a failure into a neighbouring success. */
export const DotStrip = <M>(h: Html.H<M>, input: { title: string; states: readonly DotState[]; unit: 'day' | 'run' }) => {
  const states = input.states.slice(-40)
  const n = (state: DotState) => states.filter(s => s === state).length
  if (!states.length) return figure(h, input.title, 'No observations', [h.span.class(caption).children('No observations')])
  const period = `Last ${states.length} ${input.unit}${states.length === 1 ? '' : 's'} · one dot per ${input.unit}`
  const summary = `${period} · ${n('passed')} passed, ${n('failed')} failed, ${n('pending')} pending`
  const key = (state: DotState, symbol: string) => h.span.children(h.span.class(ink[state]).children(symbol), ` ${n(state)} ${state}`)
  return figure(h, input.title, summary, [
    h.span.class(caption).children(period),
    grid(h, states, summary),
    h.div.class(legend).children(key('passed', '●'), key('failed', '×'), key('pending', '○')),
  ])
}
/** One position per labelled value, with a common domain including zero. */
export const DotPlot = <M>(h: Html.H<M>, input: { title: string; values: ReadonlyArray<{ label: string; value: number }> }) => {
  const rows = input.values.slice(0, 8).filter(row => Number.isFinite(row.value))
  const values = rows.map(row => row.value)
  const lo = Math.min(0, ...values),
    hi = Math.max(0, ...values)
  const scale = Math.max(Math.abs(lo), hi, 1)
  const summary = rows.map(row => row.label + ' ' + row.value).join(', ') || 'No observations'
  const note = rows.length
    ? `One dot per value · scale ${lo} to ${hi}${rows.length < input.values.length ? ' · showing ' + rows.length + ' of ' + input.values.length : ''}`
    : 'No observations'
  return figure(h, input.title, summary + (rows.length < input.values.length ? ' · ' + note : ''), [
    ...rows.map(row =>
      h.div
        .class(line)
        .children(
          h.span.children(row.label),
          chartSvg(h, { w: 160, h: 14 }, row.label, [
            h.el('path').attrs({ d: 'M6 7H154', stroke: 'currentColor', opacity: '0.25' }),
            mark(h, 6 + (148 * (row.value / scale - lo / scale)) / (hi / scale - lo / scale || 1), 7, 'value'),
          ]),
          h.span.class(right).children(String(row.value)),
        ),
    ),
    h.span.class(caption).children(note),
  ])
}
