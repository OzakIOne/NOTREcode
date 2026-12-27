import type { View } from '@effect/ui'
import type { Html } from '@effect/ui/html'
import { css } from '@notrecode/design/css'
import { chartSvg as svgOf } from '@notrecode/web-plugin/charts'
import { srOnly } from '@notrecode/web-plugin/design'
import { Coerce } from '../../lang/coerce.ts'
import { type Pair, type Series, type SeriesData, Shapes, type Tone } from '../../lang/shapes.ts'
import type { Value } from '../../lang/types.ts'
import type { Renderers } from '../render-types.ts'

const { formatNumber, isOptions, list, number, text, unbind } = Coerce
const { field, grouped, heatOf, isList, levelOf, pairsOf, scatterOf, seriesFrom, seriesName, seriesOf, titled, toneNamed } = Shapes

/**
 * The SVG chart engine and the chart renderers, ported from `rune-betterui` `charts.js` and the chart parts of
 * `components.js` (MIT): the same scales (`niceMax`, `bounds`) and shapes, with a monotone curve where upstream's
 * overshot its points, drawn as inline SVG with Effect UI builders instead of a rasterised image. Every chart scales to its box through its `viewBox`; series paint through
 * `currentColor` from a token class (`graph-1` … `graph-6`, the house's chart inks, or a status tone), so a theme
 * switch repaints them and no colour is ever written as hex. Axis figures, labels and legends are HTML text beside
 * the plot, and each chart carries an SVG `<title>` and a visually hidden table of its values.
 */

type Node<M> = View.Content<M>

// ---------------------------------------------------------------- numbers

const round2 = (n: number): number => Math.round(n * 100) / 100

/** The axis's top: 1, 2, 2.5, 5 or 10 times a power of ten, at or above `v`. */
const niceMax = (v: number): number => {
  if (!(v > 0)) return 1
  const e = Math.pow(10, Math.floor(Math.log10(v)))
  const m = v / e
  const step = [1, 2, 2.5, 5].find(limit => m <= limit) ?? 10
  return step * e
}

/**
 * The value range a plot spans: from zero when the data sits near it (or `zeroBase`), otherwise a band rounded out to a
 * step of the range, so a series that moves between 96 and 104 is not drawn as a flat line on top of a tall empty box.
 */
/** The low and high ends of a plot's value axis. */
interface Range {
  readonly lo: number
  readonly hi: number
}

const bounds = (values: ReadonlyArray<number>, zeroBase: boolean): Range => {
  let lo = Infinity
  let hi = -Infinity
  for (const v of values) {
    if (v < lo) lo = v
    if (v > hi) hi = v
  }
  if (!Number.isFinite(lo)) return { lo: 0, hi: 1 }
  if (zeroBase || (lo >= 0 && lo < hi * 0.35)) lo = Math.min(0, lo)
  if (hi === lo) hi = lo + 1
  if (lo === 0) return { lo: 0, hi: niceMax(hi) }
  if (lo < 0 && hi <= 0) return { lo: -niceMax(-lo), hi: 0 }
  if (lo < 0) return { lo: -niceMax(-lo), hi: niceMax(hi) }
  const step = niceMax((hi - lo) / 4) / 2
  return { lo: Math.floor(lo / step) * step, hi: Math.ceil(hi / step) * step }
}

/** An axis figure: thousands, millions and billions to one decimal (`12.5K`), smaller numbers as the card prints them. */
const formatAxis = (v: number): string => {
  const x = Math.abs(v)
  if (x >= 1e9) return `${Math.round(v / 1e8) / 10}B`
  if (x >= 1e6) return `${Math.round(v / 1e5) / 10}M`
  if (x >= 1e3) return `${Math.round(v / 100) / 10}K`
  return formatNumber(v)
}

type Point = readonly [number, number]

const linePath = (points: ReadonlyArray<Point>): string => points.map(([x, y], index) => `${index === 0 ? 'M' : 'L'}${round2(x)} ${round2(y)}`).join(' ')

/**
 * A monotone cubic through the points (Steffen's tangents, as d3's `curveMonotoneX`): smooth, yet each segment stays
 * between its two values, so the curve never draws a peak or dip the data does not have.
 */
const smoothPath = (points: ReadonlyArray<Point>): string => {
  const first = points[0]
  if (first === undefined) return ''
  const n = points.length
  const xs = points.map(p => p[0])
  const ys = points.map(p => p[1])
  const h = (i: number) => (xs[i + 1] ?? 0) - (xs[i] ?? 0)
  const slope = (i: number) => (h(i) === 0 ? 0 : ((ys[i + 1] ?? 0) - (ys[i] ?? 0)) / h(i))
  const tangents = points.map((_, i) => {
    if (i === 0) return slope(0)
    if (i === n - 1) return slope(n - 2)
    const s0 = slope(i - 1)
    const s1 = slope(i)
    if (s0 * s1 <= 0) return 0
    const p = (s0 * h(i) + s1 * h(i - 1)) / (h(i - 1) + h(i))
    return (Math.sign(s0) + Math.sign(s1)) * Math.min(Math.abs(s0), Math.abs(s1), 0.5 * Math.abs(p))
  })
  let d = `M${round2(first[0])} ${round2(first[1])}`
  for (let i = 0; i < n - 1; i++) {
    const third = h(i) / 3
    const x0 = xs[i] ?? 0
    const x1 = xs[i + 1] ?? 0
    const y0 = ys[i] ?? 0
    const y1 = ys[i + 1] ?? 0
    d += ` C${round2(x0 + third)} ${round2(y0 + (tangents[i] ?? 0) * third)} ${round2(x1 - third)} ${round2(y1 - (tangents[i + 1] ?? 0) * third)} ${round2(x1)} ${round2(y1)}`
  }
  return d
}

/** An arc's path on a circle, angles in radians clockwise from twelve o'clock. */
const arcPath = (cx: number, cy: number, r: number, from: number, to: number): string => {
  const x0 = cx + r * Math.sin(from)
  const y0 = cy - r * Math.cos(from)
  const x1 = cx + r * Math.sin(to)
  const y1 = cy - r * Math.cos(to)
  const large = to - from > Math.PI ? 1 : 0
  return `M${round2(x0)} ${round2(y0)} A${r} ${r} 0 ${large} 1 ${round2(x1)} ${round2(y1)}`
}

// ---------------------------------------------------------------- tones

/** The series inks in order; an "Other" entry takes the neutral tone. */
const seriesTones = [
  css.class({ color: 'graph-1' }),
  css.class({ color: 'graph-2' }),
  css.class({ color: 'graph-3' }),
  css.class({ color: 'graph-4' }),
  css.class({ color: 'graph-5' }),
  css.class({ color: 'graph-6' }),
] as const

/** A tone as a mark's ink (a bar, a ring, a dot): the status fills. */
export const markTones = {
  accent: css.class({ color: 'accent' }),
  success: css.class({ color: 'success' }),
  warning: css.class({ color: 'warning' }),
  danger: css.class({ color: 'danger' }),
  info: css.class({ color: 'info' }),
  neutral: css.class({ color: 'fg-subtle' }),
} satisfies { readonly [T in Tone]: string }

/** A tone as text (a delta, a caption): the status inks, which keep their contrast on the page. */
export const textTones = {
  accent: css.class({ color: 'accent' }),
  success: css.class({ color: 'success-ink' }),
  warning: css.class({ color: 'warning-ink' }),
  danger: css.class({ color: 'danger-ink' }),
  info: css.class({ color: 'info-ink' }),
  neutral: css.class({ color: 'fg-muted' }),
} satisfies { readonly [T in Tone]: string }

/** The graph ink a colour names (`"graph-3"`, `"3"`, `3`) as an index from 0, or `null`. */
const graphNamed = (color: Value | undefined): number | null => {
  const graph = /^(?:graph-?)?([1-6])$/.exec(text(unbind(color)).trim().toLowerCase())
  return graph === null ? null : Number(graph[1]) - 1
}

/**
 * The inks a chart's series or slices draw with, in order: a requested graph ink (`"graph-3"`, `3`) or tone
 * (`"success"`), otherwise the next graph ink no series named, so an automatic ink never repeats one the program chose.
 * Past the free inks they repeat (the checker warns about a line or area chart with more than six series). A hex colour
 * is not honoured: the card only paints with the theme's tokens.
 */
const inksOf = (colors: ReadonlyArray<Value | undefined>): ReadonlyArray<string> => {
  const named = new Set(colors.map(graphNamed))
  const free = seriesTones.flatMap((ink, i) => (named.has(i) ? [] : [ink]))
  const pool = free.length > 0 ? free : seriesTones
  let next = 0
  return colors.map(color => {
    const graph = graphNamed(color)
    if (graph !== null) return seriesTones[graph] ?? seriesTones[0]
    const tone = toneNamed(color)
    if (tone !== null) return markTones[tone]
    const ink = pool[next % pool.length] ?? seriesTones[0]
    next += 1
    return ink
  })
}

/** How many series or slices get an ink of their own; the rest fold into a neutral "Other". */
const MAX_INKS = seriesTones.length

/**
 * Bar and donut entries past six fold into one neutral entry, so no two entries share an ink: a seventh entry alone
 * keeps its name, more become "Other" with their sum.
 */
const foldPast = <A>(items: ReadonlyArray<A>, merge: (rest: ReadonlyArray<A>) => A): ReadonlyArray<A> =>
  items.length <= MAX_INKS ? items : [...items.slice(0, MAX_INKS), merge(items.slice(MAX_INKS))]

// ---------------------------------------------------------------- reading data

/** The series past six as one: alone it keeps its name, several sum into "Other"; either way it draws neutral. */
const foldSeries = (rest: ReadonlyArray<Series>): Series => {
  const only = rest.length === 1 ? rest[0] : undefined
  if (only !== undefined) return { ...only, color: 'neutral' }
  const count = Math.max(0, ...rest.map(s => s.values.length))
  const values = Array.from({ length: count }, (_, i) => rest.reduce((sum, s) => sum + (s.values[i] ?? 0), 0))
  return seriesFrom(`Other (${rest.length})`, values, 'neutral')
}

/** The slices past six as one: alone it keeps its name, several sum into "Other"; either way it draws neutral. */
const foldPairs = (rest: ReadonlyArray<Pair>): Pair => {
  const only = rest.length === 1 ? rest[0] : undefined
  if (only !== undefined) return { ...only, extra: 'neutral' }
  const value = rest.reduce((sum, item) => sum + item.value, 0)
  return { label: `Other (${rest.length})`, value, raw: value, extra: 'neutral', members: rest.map(item => item.label) }
}

// ---------------------------------------------------------------- frame

const styles = {
  figure: css.class({ display: 'flex', flexDirection: 'column', gap: 1, margin: 0, minWidth: 0, width: '100%' }),
  title: css.class({ margin: 0, color: 'fg', fontSize: 'base', fontWeight: 'medium', lineHeight: 'snug' }),
  plot: css.class({ display: 'grid', gridTemplateColumns: 'auto minmax(0, 1fr)', columnGap: 1, rowGap: 0.5, minWidth: 0 }),
  yAxis: css.class({
    display: 'flex',
    flexDirection: 'column',
    justifyContent: 'space-between',
    alignItems: 'flex-end',
    minWidth: '28px',
    color: 'fg-muted',
    fontFamily: 'mono',
    fontSize: '3xs',
    lineHeight: 'none',
    fontVariantNumeric: 'tabular-nums',
  }),
  rowLabels: css.class({
    display: 'flex',
    flexDirection: 'column',
    justifyContent: 'space-around',
    alignItems: 'flex-end',
    maxWidth: '96px',
    color: 'fg-muted',
    fontSize: '3xs',
    lineHeight: 'none',
  }),
  xAxis: css.class({ display: 'flex', justifyContent: 'space-between', gap: 0.5, minWidth: 0, color: 'fg-muted', fontSize: '3xs', lineHeight: 'none' }),
  xCell: css.class({ flex: '1 1 0', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', textAlign: 'center' }),
  xEdge: css.class({ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }),
  figures: css.class({ fontFamily: 'mono', fontVariantNumeric: 'tabular-nums' }),
  grid: css.class({ color: 'border' }),
  track: css.class({ color: 'bg-muted' }),
  legend: css.class({ display: 'flex', flexWrap: 'wrap', columnGap: 1.75, rowGap: 0.5, margin: 0, padding: 0, listStyle: 'none' }),
  legendItem: css.class({ display: 'inline-flex', alignItems: 'center', gap: 0.75, minWidth: 0 }),
  dot: css.class({ flex: 'none', width: '8px', height: '8px', borderRadius: 'full', backgroundColor: 'currentColor' }),
  legendLine: css.class({ flex: 'none', width: '16px', height: '10px', overflow: 'visible' }),
  legendLabel: css.class({ color: 'fg-muted', fontSize: 'xs' }),
  legendValue: css.class({ color: 'fg', fontSize: 'xs', fontWeight: 'medium', fontFamily: 'mono', fontVariantNumeric: 'tabular-nums' }),
  // Donut and funnel: the shape and a list of rows, side by side when there is room.
  split: css.class({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 2.5 }),
  ring: css.class({ position: 'relative', flex: 'none', width: '132px', height: '132px' }),
  ringCenter: css.class({
    position: 'absolute',
    inset: 0,
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
    textAlign: 'center',
  }),
  ringValue: css.class({ color: 'fg', fontSize: 'lg', fontWeight: 'medium', fontFamily: 'mono', fontVariantNumeric: 'tabular-nums', lineHeight: 'tight' }),
  ringCaption: css.class({ color: 'fg-muted', fontSize: '2xs' }),
  rows: css.class({ display: 'flex', flexDirection: 'column', gap: 0.75, flex: '1 1 160px', minWidth: 0, margin: 0, padding: 0, listStyle: 'none' }),
  row: css.class({ display: 'flex', alignItems: 'center', gap: 1, minWidth: 0 }),
  rowMembers: css.class({ display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', color: 'fg-subtle', fontSize: 'xs' }),
  rowLabel: css.class({ flex: '1 1 auto', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: 'fg', fontSize: 'md' }),
  rowValue: css.class({
    flex: 'none',
    whiteSpace: 'nowrap',
    color: 'fg',
    fontSize: 'md',
    fontWeight: 'medium',
    fontFamily: 'mono',
    fontVariantNumeric: 'tabular-nums',
  }),
  rowShare: css.class({ minWidth: '36px', textAlign: 'end', color: 'fg-muted', fontSize: 'xs', fontFamily: 'mono', fontVariantNumeric: 'tabular-nums' }),
  scale: css.class({
    display: 'flex',
    justifyContent: 'space-between',
    color: 'fg-muted',
    fontSize: '3xs',
    fontFamily: 'mono',
    fontVariantNumeric: 'tabular-nums',
  }),
  gauge: css.class({ position: 'relative', width: '100%', maxWidth: '220px', marginInline: 'auto' }),
  gaugeCenter: css.class({
    position: 'absolute',
    insetInline: 0,
    bottom: '18%',
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    textAlign: 'center',
  }),
  ringSmall: css.class({ position: 'relative', flex: 'none', width: '72px', height: '72px' }),
  ringSmallValue: css.class({ color: 'fg', fontSize: 'sm', fontWeight: 'medium', fontFamily: 'mono', fontVariantNumeric: 'tabular-nums' }),
  ringLine: css.class({ display: 'flex', alignItems: 'center', gap: 1.5, minWidth: 0 }),
  ringLabel: css.class({ color: 'fg', fontSize: 'md' }),
  sparkline: css.class({ display: 'block', width: '100%', maxWidth: '160px', height: 'auto' }),
}

/** The stroke a line, axis or ring draws with: thin, and as thin at every size. */
const strokeAttrs = (width: number) => ({
  fill: 'none',
  stroke: 'currentColor',
  'stroke-width': String(width),
  'vector-effect': 'non-scaling-stroke',
  'stroke-linecap': 'round',
  'stroke-linejoin': 'round',
})

/** Horizontal gridlines at each `y`, in the border ink. */
const gridLines = <M>(h: Html.H<M>, width: number, ys: ReadonlyArray<number>) =>
  h
    .el('g')
    .attr('class', styles.grid)
    .children(
      ys.map((y, index) =>
        h
          .el('line')
          .key(String(index))
          .attrs({ x1: '0', x2: String(width), y1: String(round2(y)), y2: String(round2(y)), ...strokeAttrs(1) }),
      ),
    )

/** How a legend key draws its series: a dot (points, bars), a line, a dashed line, or a line over its fill (area). */
type LegendMark = 'dot' | 'line' | 'dash' | 'area'

interface LegendItem {
  readonly label: string
  readonly tone: string
  readonly mark?: LegendMark
}

/** A legend key that looks like the series it names, so a dashed or filled series is told apart without its colour. */
const legendKey = <M>(h: Html.H<M>, mark: LegendMark) =>
  mark === 'dot'
    ? h.span.class(styles.dot).attr('aria-hidden', 'true')
    : h
        .el('svg')
        .attr('class', styles.legendLine)
        .attrs({ viewBox: '0 0 16 10', 'aria-hidden': 'true', 'data-notreui-key': mark })
        .children(
          mark === 'area' && h.el('rect').attrs({ x: '0', y: '5', width: '16', height: '5', fill: 'currentColor', 'fill-opacity': '0.3' }),
          h.el('line').attrs({ x1: '1', y1: '5', x2: '15', y2: '5', ...strokeAttrs(2), ...(mark === 'dash' ? { 'stroke-dasharray': '4 3' } : {}) }),
        )

const legendOf = <M>(h: Html.H<M>, items: ReadonlyArray<LegendItem>) =>
  h.ul
    .class(styles.legend)
    .attr('data-notreui-legend', '')
    .children(
      items.map((item, index) =>
        h.li
          .key(String(index))
          .class(styles.legendItem, item.tone)
          .children(legendKey(h, item.mark ?? 'dot'), h.span.class(styles.legendLabel).children(item.label)),
      ),
    )

/** The values as a table only a screen reader reads: the chart's numbers as text. */
const valueTable = <M>(h: Html.H<M>, caption: string, head: ReadonlyArray<string>, rows: ReadonlyArray<ReadonlyArray<string>>) =>
  h.table
    .class(srOnly)
    .attr('data-notreui-values', '')
    .children(
      h.caption.children(caption),
      h.thead.children(h.tr.children(head.map((cell, index) => h.th.key(String(index)).attr('scope', 'col').children(cell)))),
      h.tbody.children(
        rows.map((row, index) =>
          h.tr
            .key(String(index))
            .children(row.map((cell, j) => (j === 0 ? h.th.key(String(j)).attr('scope', 'row').children(cell) : h.td.key(String(j)).children(cell)))),
        ),
      ),
    )

const yAxisOf = <M>(h: Html.H<M>, lo: number, hi: number) =>
  h.div
    .class(styles.yAxis)
    .attr('aria-hidden', 'true')
    .children(h.span.key('hi').children(formatAxis(hi)), h.span.key('mid').children(formatAxis((hi + lo) / 2)), h.span.key('lo').children(formatAxis(lo)))

/** Labels under the plot: every one under a bar's slot, or the first, every `n`-th and the last along a line. */
const xAxisOf = <M>(h: Html.H<M>, labels: ReadonlyArray<string>, centered: boolean) => {
  if (labels.length === 0) return null
  const every = Math.max(1, Math.ceil(labels.length / 8))
  const axis = h.div.class(styles.xAxis).attr('aria-hidden', 'true')
  if (centered)
    return axis.children(
      labels.map((label, index) =>
        h.span
          .key(String(index))
          .class(styles.xCell)
          .children(index % every === 0 ? label : ''),
      ),
    )
  const shown = labels.filter((_, index) => index % every === 0 || index === labels.length - 1)
  return axis.children(shown.map((label, index) => h.span.key(String(index)).class(styles.xEdge).children(label)))
}

const figureOf = <M>(h: Html.H<M>, kind: string, title: string | null, children: ReadonlyArray<Node<M> | null>) =>
  h.figure
    .class(styles.figure)
    .attr('data-notreui-chart', kind)
    .children(title !== null && h.figcaption.class(styles.title).children(title), ...children)

/** The y axis beside the plot and the x axis under it, inset by the axis's width. */
const plotOf = <M>(h: Html.H<M>, range: { readonly lo: number; readonly hi: number }, svg: Node<M>, xAxis: Node<M> | null) =>
  h.div.class(styles.plot).children(yAxisOf(h, range.lo, range.hi), svg, xAxis !== null && h.span.attr('aria-hidden', 'true'), xAxis)

const seriesTable = <M>(h: Html.H<M>, caption: string, data: SeriesData) =>
  valueTable(
    h,
    caption,
    ['', ...data.series.map(seriesName)],
    data.labels.map((label, i) => [label, ...data.series.map(s => (s.values[i] === undefined ? '' : formatNumber(s.values[i] ?? 0)))]),
  )

// ---------------------------------------------------------------- line and area

const LINE = { w: 640, h: 220, top: 10, bottom: 6, side: 6 } as const

const lineChart = <M>(h: Html.H<M>, args: ReadonlyArray<Value>, area: boolean) => {
  const { title, rest } = titled(args)
  const data = seriesOf(rest)
  const count = Math.max(0, ...data.series.map(s => s.values.length))
  if (data.series.length === 0 || count === 0) return null
  const inks = inksOf(data.series.map(s => s.color))
  const smooth = data.opts['smooth'] !== false
  const range = bounds(
    data.series.flatMap(s => s.values),
    area || Boolean(unbind(data.opts['zero'])),
  )
  const plotH = LINE.h - LINE.top - LINE.bottom
  const x = (i: number) => (count === 1 ? LINE.w / 2 : LINE.side + (i * (LINE.w - 2 * LINE.side)) / (count - 1))
  const y = (v: number) => LINE.top + ((range.hi - v) / (range.hi - range.lo)) * plotH
  const base = y(Math.max(range.lo, Math.min(range.hi, 0)))
  const marks = data.series.map((series, s) => {
    const points = series.values.map((v, i): Point => [x(i), y(v)])
    const d = smooth ? smoothPath(points) : linePath(points)
    const last = points[points.length - 1]
    const dots = points.length <= 16 ? points : last === undefined ? [] : [last]
    return h
      .el('g')
      .key(String(s))
      .attr('class', inks[s] ?? seriesTones[0])
      .children(
        // Only the first series is filled: overlapping fills would mix into a colour no series has.
        area &&
          s === 0 &&
          points.length > 1 &&
          h.el('path').attrs({
            d: `${d} L${round2(last?.[0] ?? 0)} ${round2(base)} L${round2(points[0]?.[0] ?? 0)} ${round2(base)} Z`,
            fill: 'currentColor',
            'fill-opacity': '0.22',
            stroke: 'none',
          }),
        h
          .el('path')
          .attr('data-notreui-mark', 'line')
          // The unfilled series of an area chart are dashed, so they do not read as the fill's edge.
          .attrs({ d, ...strokeAttrs(2), ...(area && s > 0 ? { 'stroke-dasharray': '6 4' } : {}) }),
        ...dots.map(([cx, cy], i) =>
          h
            .el('circle')
            .key(`p${i}`)
            .attr('data-notreui-mark', 'point')
            .attrs({ cx: String(round2(cx)), cy: String(round2(cy)), r: '3.5', fill: 'currentColor' }),
        ),
      )
  })
  const label = title ?? (area ? 'Area chart' : 'Line chart')
  const svg = svgOf(h, LINE, label, [gridLines(h, LINE.w, [LINE.top, LINE.top + plotH / 2, LINE.top + plotH]), ...marks])
  return figureOf(h, area ? 'area' : 'line', title, [
    data.series.length > 1 || data.series[0]?.name !== ''
      ? legendOf(
          h,
          data.series.map((s, i): LegendItem => ({
            label: seriesName(s, i),
            tone: inks[i] ?? seriesTones[0],
            mark: area ? (i === 0 ? 'area' : 'dash') : 'line',
          })),
        )
      : null,
    plotOf(h, range, svg, xAxisOf(h, data.labels, false)),
    seriesTable(h, label, data),
  ])
}

// ---------------------------------------------------------------- bars

const BAR = { w: 640, h: 200, top: 8, bottom: 2 } as const

const barChart = <M>(h: Html.H<M>, args: ReadonlyArray<Value>) => {
  const { title, rest } = titled(args)
  const read = seriesOf(rest)
  const data = { ...read, series: foldPast(read.series, foldSeries) }
  const count = Math.max(0, ...data.series.map(s => s.values.length))
  if (data.series.length === 0 || count === 0) return null
  const inks = inksOf(data.series.map(s => s.color))
  const range = bounds(
    data.series.flatMap(s => s.values),
    true,
  )
  const plotH = BAR.h - BAR.top - BAR.bottom
  const y = (v: number) => BAR.top + ((range.hi - v) / (range.hi - range.lo)) * plotH
  const zero = y(0)
  const n = data.series.length
  const slot = BAR.w / count
  const groupW = Math.min(slot * 0.62, 30 * n + 6 * (n - 1))
  const gap = n > 1 ? 4 : 0
  const barW = Math.max(1, (groupW - gap * (n - 1)) / n)
  const highlightRaw = data.opts['highlight']
  const highlight = highlightRaw === undefined || n > 1 ? -1 : data.labels.indexOf(text(unbind(highlightRaw)))
  const marks = data.series.map((series, s) =>
    h
      .el('g')
      .key(String(s))
      .attr('class', inks[s] ?? seriesTones[0])
      .children(
        series.values.map((v, i) => {
          const x = i * slot + (slot - groupW) / 2 + s * (barW + gap)
          const top = Math.min(y(v), zero)
          const height = Math.max(Math.abs(zero - y(v)), v === 0 ? 0 : 1)
          return h
            .el('rect')
            .key(String(i))
            .attr('data-notreui-mark', 'bar')
            .attrs({
              x: String(round2(x)),
              y: String(round2(top)),
              width: String(round2(barW)),
              height: String(round2(height)),
              rx: String(Math.min(2, barW / 2)),
              fill: 'currentColor',
            })
            .attr('opacity', highlight >= 0 && highlight !== i ? '0.35' : '1')
        }),
      ),
  )
  const label = title ?? 'Bar chart'
  const svg = svgOf(h, BAR, label, [gridLines(h, BAR.w, [BAR.top, BAR.top + plotH / 2, BAR.top + plotH]), ...marks])
  return figureOf(h, 'bar', title, [
    n > 1
      ? legendOf(
          h,
          data.series.map((s, i) => ({ label: seriesName(s, i), tone: inks[i] ?? seriesTones[0] })),
        )
      : null,
    plotOf(h, range, svg, xAxisOf(h, data.labels, true)),
    seriesTable(h, label, data),
  ])
}

const stackedBarChart = <M>(h: Html.H<M>, args: ReadonlyArray<Value>) => {
  const { title, rest } = titled(args)
  const read = seriesOf(rest)
  const data = { ...read, series: foldPast(read.series, foldSeries) }
  const count = Math.max(0, ...data.series.map(s => s.values.length))
  if (data.series.length === 0 || count === 0) return null
  const inks = inksOf(data.series.map(s => s.color))
  const totals = Array.from({ length: count }, (_, i) => {
    const values = data.series.map(s => s.values[i] ?? 0)
    return { up: values.filter(v => v > 0).reduce((a, b) => a + b, 0), down: values.filter(v => v < 0).reduce((a, b) => a + b, 0) }
  })
  const range = bounds(
    totals.flatMap(t => [t.up, t.down]),
    true,
  )
  const plotH = BAR.h - BAR.top - BAR.bottom
  const y = (v: number) => BAR.top + ((range.hi - v) / (range.hi - range.lo)) * plotH
  const slot = BAR.w / count
  const barW = Math.min(slot * 0.62, 64)
  const highlightRaw = unbind(data.opts['highlight'])
  const highlight = highlightRaw === null ? -1 : typeof highlightRaw === 'number' ? highlightRaw : data.labels.indexOf(text(highlightRaw))
  const up = Array.from({ length: count }, () => 0)
  const down = Array.from({ length: count }, () => 0)
  const marks = data.series.map((series, s) =>
    h
      .el('g')
      .key(String(s))
      .attr('class', inks[s] ?? seriesTones[0])
      .children(
        series.values.map((v, i) => {
          if (v === 0) return null
          const from = v > 0 ? (up[i] ?? 0) : (down[i] ?? 0)
          const to = from + v
          if (v > 0) up[i] = to
          else down[i] = to
          const top = Math.min(y(from), y(to))
          return h
            .el('rect')
            .key(String(i))
            .attr('data-notreui-mark', 'bar')
            .attrs({
              x: String(round2(i * slot + (slot - barW) / 2)),
              y: String(round2(top)),
              width: String(round2(barW)),
              height: String(round2(Math.max(1, Math.abs(y(from) - y(to))))),
              fill: 'currentColor',
            })
            .attr('opacity', highlight >= 0 && highlight !== i ? '0.35' : '1')
        }),
      ),
  )
  const label = title ?? 'Stacked bar chart'
  const svg = svgOf(h, BAR, label, [gridLines(h, BAR.w, [BAR.top, BAR.top + plotH / 2, BAR.top + plotH]), ...marks])
  return figureOf(h, 'stacked', title, [
    data.series.length > 1 || data.series[0]?.name !== ''
      ? legendOf(
          h,
          data.series.map((s, i) => ({ label: seriesName(s, i), tone: inks[i] ?? seriesTones[0] })),
        )
      : null,
    plotOf(h, range, svg, xAxisOf(h, data.labels, true)),
    seriesTable(h, label, data),
  ])
}

// ---------------------------------------------------------------- donut

const pairText = (pair: Pair): string => (typeof pair.raw === 'string' && pair.raw.trim() !== '' ? pair.raw : grouped(pair.value))

/** Whole percentages of the total that add up to exactly 100 (largest remainder), so a ring's rows never claim 101%. */
const sharesOf = (values: ReadonlyArray<number>): ReadonlyArray<number> => {
  const total = values.reduce((a, b) => a + b, 0)
  if (total <= 0) return values.map(() => 0)
  const exact = values.map(v => (v / total) * 100)
  const shares = exact.map(Math.floor)
  const order = exact.map((e, i) => ({ i, rest: e - Math.floor(e) })).sort((a, b) => b.rest - a.rest)
  for (const { i } of order.slice(0, 100 - shares.reduce((a, b) => a + b, 0))) shares[i] = (shares[i] ?? 0) + 1
  return shares
}

/** What an "Other" entry holds, for its tooltip and the values table (`Other (2): Podcast, Print`). */
const membersText = (pair: Pair): string => `${pair.label}: ${(pair.members ?? []).join(', ')}`

const donutChart = <M>(h: Html.H<M>, args: ReadonlyArray<Value>) => {
  const { title, rest } = titled(args)
  const items = foldPast(pairsOf(rest[0]), foldPairs)
  // Words with no figure in them (`"no data"`) are no slices: a ring of nothing would claim a total of 0.
  if (items.every(item => item.value === 0 && typeof item.raw !== 'number')) return null
  const centerRaw = unbind(rest[1])
  const total = items.reduce((sum, item) => sum + Math.max(0, item.value), 0)
  const shares = sharesOf(items.map(item => Math.max(0, item.value)))
  const tones = inksOf(items.map(item => item.extra))
  const stroke = 22
  const r = 100 - stroke / 2 - 2
  const gapAngle = items.filter(item => item.value > 0).length > 1 ? 0.045 : 0
  let at = 0
  const segments = items.map((item, i) => {
    if (item.value <= 0 || total <= 0) return null
    const sweep = (item.value / total) * Math.PI * 2
    const from = at + gapAngle / 2
    const to = at + sweep - gapAngle / 2
    at += sweep
    const shape =
      sweep >= Math.PI * 2 - 1e-6
        ? h.el('circle').attrs({ cx: '100', cy: '100', r: String(r) })
        : h.el('path').attrs({ d: arcPath(100, 100, r, from, Math.max(from, to)) })
    return h
      .el('g')
      .key(String(i))
      .attr('class', tones[i] ?? seriesTones[0])
      .children(
        shape
          .attr('data-notreui-mark', 'segment')
          .attrs({ fill: 'none', stroke: 'currentColor', 'stroke-width': String(stroke) })
          .children(item.members !== undefined && h.el('title').children(membersText(item))),
      )
  })
  const label = title ?? 'Donut chart'
  const svg = svgOf(h, { w: 200, h: 200 }, label, [
    h
      .el('g')
      .attr('class', styles.track)
      .children(h.el('circle').attrs({ cx: '100', cy: '100', r: String(r), fill: 'none', stroke: 'currentColor', 'stroke-width': String(stroke) })),
    ...segments,
  ])
  const center = centerRaw === null ? grouped(total) : text(centerRaw)
  return figureOf(h, 'donut', title, [
    h.div.class(styles.split).children(
      h.div.class(styles.ring).children(
        svg,
        h.div
          .class(styles.ringCenter)
          .attr('aria-hidden', 'true')
          .children(h.span.class(styles.ringValue).children(center), centerRaw === null && h.span.class(styles.ringCaption).children('Total')),
      ),
      h.ul
        .class(styles.rows)
        .attr('aria-hidden', 'true')
        .children(
          items.map((item, i) =>
            h.li
              .key(String(i))
              .class(styles.row, tones[i] ?? seriesTones[0])
              .attr('data-tip', item.members === undefined ? undefined : membersText(item))
              .children(
                h.span.class(styles.dot),
                h.span
                  .class(styles.rowLabel)
                  // What "Other" holds is written out, not only in a tooltip a phone cannot hover.
                  .children(item.label, item.members !== undefined && h.span.class(styles.rowMembers).children(item.members.join(', '))),
                h.span.class(styles.rowValue).children(pairText(item)),
                h.span.class(styles.rowShare).children(total > 0 ? `${shares[i] ?? 0}%` : ''),
              ),
          ),
        ),
    ),
    valueTable(
      h,
      label,
      ['', 'Value', 'Share'],
      items.map((item, i) => [item.members === undefined ? item.label : membersText(item), pairText(item), total > 0 ? `${shares[i] ?? 0}%` : '']),
    ),
  ])
}

// ---------------------------------------------------------------- scatter

const scatterChart = <M>(h: Html.H<M>, args: ReadonlyArray<Value>) => {
  const { title, opts, rawSeries } = scatterOf(args)
  const series = rawSeries.map(s => ({
    ...s,
    points: s.points.map((p): Point => {
      const v = unbind(p)
      if (isList(v)) return [number(v[0]), number(v[1])]
      if (isOptions(v)) return [number(field(v, 'x')), number(field(v, 'y', 'value'))]
      return [number(v), 0]
    }),
  }))
  if (series.length === 0 || !series.some(s => s.points.length > 0)) return null
  const zero = Boolean(unbind(opts['zero']))
  const xs = bounds(
    series.flatMap(s => s.points.map(p => p[0])),
    zero,
  )
  const ys = bounds(
    series.flatMap(s => s.points.map(p => p[1])),
    zero,
  )
  const pad = 8
  const plotW = LINE.w - 2 * pad
  const plotH = LINE.h - 2 * pad
  const x = (v: number) => pad + ((v - xs.lo) / (xs.hi - xs.lo)) * plotW
  const y = (v: number) => pad + ((ys.hi - v) / (ys.hi - ys.lo)) * plotH
  const label = title ?? 'Scatter chart'
  const inks = inksOf(series.map(s => s.color))
  const svg = svgOf(h, LINE, label, [
    gridLines(h, LINE.w, [pad, pad + plotH / 2, pad + plotH]),
    ...series.map((s, i) =>
      h
        .el('g')
        .key(String(i))
        .attr('class', inks[i] ?? seriesTones[0])
        .children(
          s.points.map(([px, py], j) =>
            h
              .el('circle')
              .key(String(j))
              .attr('data-notreui-mark', 'point')
              .attrs({ cx: String(round2(x(px))), cy: String(round2(y(py))), r: '4', fill: 'currentColor', 'fill-opacity': '0.85' }),
          ),
        ),
    ),
  ])
  const named = series.map((s, i) => ({ ...s, name: s.name === '' ? `Series ${i + 1}` : s.name }))
  return figureOf(h, 'scatter', title, [
    series.length > 1 || series[0]?.name !== ''
      ? legendOf(
          h,
          named.map((s, i) => ({ label: s.name, tone: inks[i] ?? seriesTones[0] })),
        )
      : null,
    plotOf(
      h,
      ys,
      svg,
      h.div
        .class(styles.xAxis, styles.figures)
        .attr('aria-hidden', 'true')
        .children(
          h.span.key('lo').children(formatAxis(xs.lo)),
          h.span.key('mid').children(formatAxis((xs.lo + xs.hi) / 2)),
          h.span.key('hi').children(formatAxis(xs.hi)),
        ),
    ),
    valueTable(
      h,
      label,
      ['Series', 'x', 'y'],
      named.flatMap(s => s.points.map(([px, py]) => [s.name, formatNumber(px), formatNumber(py)])),
    ),
  ])
}

// ---------------------------------------------------------------- funnel

const funnelChart = <M>(h: Html.H<M>, args: ReadonlyArray<Value>) => {
  const { title, rest } = titled(args)
  const items = pairsOf(rest[0])
  if (items.length === 0) return null
  const tones = inksOf(items.map(item => item.extra))
  const W = 640
  const stageH = 40
  const gap = 4
  const maxW = W * 0.84
  const minW = Math.min(56, maxW * 0.12)
  const top = Math.max(0, ...items.map(item => item.value), 0)
  const widthOf = (v: number) => (top <= 0 ? minW : minW + (maxW - minW) * (Math.max(0, v) / top))
  const H = items.length * stageH + (items.length - 1) * gap
  const first = items[0]?.value ?? 0
  const label = title ?? 'Funnel chart'
  const svg = svgOf(
    h,
    { w: W, h: H },
    label,
    items.map((item, i) => {
      const w0 = widthOf(item.value)
      const next = items[i + 1]
      const w1 = next === undefined ? w0 : Math.min(w0, widthOf(next.value))
      const y0 = i * (stageH + gap)
      const y1 = y0 + stageH
      const d = `M${round2((W - w0) / 2)} ${y0} L${round2((W + w0) / 2)} ${y0} L${round2((W + w1) / 2)} ${y1} L${round2((W - w1) / 2)} ${y1} Z`
      return h
        .el('g')
        .key(String(i))
        .attr('class', tones[i] ?? seriesTones[0])
        .children(h.el('path').attr('data-notreui-mark', 'stage').attrs({ d, fill: 'currentColor' }))
    }),
  )
  const share = (item: Pair) => (first > 0 ? `${Math.round((Math.max(0, item.value) / first) * 100)}%` : '')
  return figureOf(h, 'funnel', title, [
    svg,
    h.ul
      .class(styles.rows)
      .attr('aria-hidden', 'true')
      .children(
        items.map((item, i) =>
          h.li
            .key(String(i))
            .class(styles.row, tones[i] ?? seriesTones[0])
            .children(
              h.span.class(styles.dot),
              h.span.class(styles.rowLabel).children(item.label),
              h.span.class(styles.rowValue).children(pairText(item)),
              h.span.class(styles.rowShare).children(share(item)),
            ),
        ),
      ),
    valueTable(
      h,
      label,
      ['Stage', 'Value', 'Of first'],
      items.map(item => [item.label, pairText(item), share(item)]),
    ),
  ])
}

// ---------------------------------------------------------------- heatmap

const heatmap = <M>(h: Html.H<M>, args: ReadonlyArray<Value>) => {
  const { title, opts, rowLabels, colLabels, rawMatrix } = heatOf(args)
  const matrix = list(unbind(rawMatrix)).map(row => {
    const v = unbind(row)
    return isList(v)
      ? v.map(cell => {
          const c = unbind(cell)
          return c === null || c === '' ? null : number(c)
        })
      : []
  })
  if (matrix.length === 0 || !matrix.some(row => row.length > 0)) return null
  const rows = rowLabels ?? matrix.map((_, i) => String(i + 1))
  while (matrix.length < rows.length) matrix.push([])
  while (rows.length < matrix.length) rows.push(String(rows.length + 1))
  const nC = Math.max(colLabels.length, ...matrix.map(row => row.length), 1)
  while (colLabels.length < nC) colLabels.push(String(colLabels.length + 1))
  const present = matrix.flat().filter((v): v is number => v !== null)
  const lo = opts['min'] !== undefined ? number(opts['min']) : Math.min(...present)
  const hi = opts['max'] !== undefined ? number(opts['max']) : Math.max(...present)
  const cellW = 40
  const cellH = 28
  const named = toneNamed(field(opts, 'colorHi', 'high', 'to', 'color'))
  const tone = named === null ? markTones.accent : markTones[named]
  const cells = matrix.flatMap((row, r) =>
    row.map((v, c) => {
      const attrs = { x: String(c * cellW + 1), y: String(r * cellH + 1), width: String(cellW - 2), height: String(cellH - 2), rx: '2' }
      if (v === null)
        return h
          .el('rect')
          .key(`${r}-${c}`)
          .attr('class', styles.track)
          .attrs({ ...attrs, fill: 'currentColor' })
      const t = hi > lo ? Math.max(0, Math.min(1, (v - lo) / (hi - lo))) : 1
      return h
        .el('rect')
        .key(`${r}-${c}`)
        .attr('data-notreui-mark', 'cell')
        .attrs({ ...attrs, fill: 'currentColor', 'fill-opacity': String(round2(0.1 + 0.9 * t)) })
    }),
  )
  const label = title ?? 'Heatmap'
  const svg = svgOf(h, { w: nC * cellW, h: rows.length * cellH }, label, [h.el('g').attr('class', tone).children(cells)])
  return figureOf(h, 'heatmap', title, [
    h.div.class(styles.plot).children(
      h.span.attr('aria-hidden', 'true'),
      h.div
        .class(styles.xAxis)
        .attr('aria-hidden', 'true')
        .children(colLabels.map((l, i) => h.span.key(String(i)).class(styles.xCell).children(l))),
      h.div
        .class(styles.rowLabels)
        .attr('aria-hidden', 'true')
        .children(rows.map((l, i) => h.span.key(String(i)).class(styles.xEdge).children(l))),
      svg,
      h.span.attr('aria-hidden', 'true'),
      h.div
        .class(styles.scale)
        .attr('aria-hidden', 'true')
        .children(h.span.key('lo').children(formatAxis(lo)), h.span.key('hi').children(formatAxis(hi))),
    ),
    valueTable(
      h,
      label,
      ['', ...colLabels],
      rows.map((rowLabel, r) => [
        rowLabel,
        ...colLabels.map((_, c) => {
          const v = matrix[r]?.[c]
          return v === null || v === undefined ? '' : formatNumber(v)
        }),
      ]),
    ),
  ])
}

// ---------------------------------------------------------------- small charts

/** A trend as a small line and area (120 × 36), no dots and no axes: what a metric or a ticker draws beside its value. */
const sparklineSvg = <M>(h: Html.H<M>, values: ReadonlyArray<number>, tone: string, label: string) => {
  const W = 120
  const H = 36
  const range = bounds(values, false)
  const x = (i: number) => (values.length === 1 ? W / 2 : 2 + (i * (W - 4)) / (values.length - 1))
  const y = (v: number) => 3 + ((range.hi - v) / (range.hi - range.lo)) * (H - 6)
  const points = values.map((v, i): Point => [x(i), y(v)])
  const d = smoothPath(points)
  const last = points[points.length - 1]
  return h
    .el('svg')
    .attr('viewBox', `0 0 ${W} ${H}`)
    .attr('role', 'img')
    .attr('class', `${styles.sparkline} ${tone}`)
    .attr('data-notreui-chart', 'sparkline')
    .children(
      h.el('title').children(label),
      points.length > 1 &&
        h.el('path').attrs({
          d: `${d} L${round2(last?.[0] ?? 0)} ${H} L${round2(points[0]?.[0] ?? 0)} ${H} Z`,
          fill: 'currentColor',
          'fill-opacity': '0.12',
          stroke: 'none',
        }),
      h
        .el('path')
        .attr('data-notreui-mark', 'line')
        .attrs({ d, ...strokeAttrs(1.5) }),
    )
}

const numbersOf = (value: Value | undefined): ReadonlyArray<number> => list(unbind(value)).map(number)

const sparkline = <M>(h: Html.H<M>, args: ReadonlyArray<Value>) => {
  const { title, rest } = titled(args)
  const values = numbersOf(rest[0])
  if (values.length === 0) return null
  const named = toneNamed(rest[1])
  const rising = (values[values.length - 1] ?? 0) >= (values[0] ?? 0)
  const tone = named === null ? (rising ? markTones.accent : markTones.danger) : markTones[named]
  const label = `${title ?? 'Trend'}: ${values.map(formatNumber).join(', ')}`
  return sparklineSvg(h, values, tone, label)
}

const ringOf = <M>(h: Html.H<M>, args: ReadonlyArray<Value>) => {
  const level = levelOf(args)
  if (level === null) return null
  const tone = markTones[toneNamed(level.tone) ?? 'accent']
  const r = 50
  const stroke = 10
  const sweep = (level.pct / 100) * Math.PI * 2
  const value =
    level.pct >= 100
      ? h.el('circle').attrs({ cx: '60', cy: '60', r: String(r) })
      : level.pct <= 0
        ? null
        : h.el('path').attrs({ d: arcPath(60, 60, r, 0, sweep) })
  const label = `${level.label ?? 'Progress'}: ${level.valueText}`
  return h.div
    .class(styles.ringLine)
    .attr('data-notreui-chart', 'ring')
    .children(
      h.div.class(styles.ringSmall).children(
        svgOf(h, { w: 120, h: 120 }, label, [
          h
            .el('g')
            .attr('class', styles.track)
            .children(h.el('circle').attrs({ cx: '60', cy: '60', r: String(r), fill: 'none', stroke: 'currentColor', 'stroke-width': String(stroke) })),
          value === null
            ? null
            : h
                .el('g')
                .attr('class', tone)
                .children(
                  value
                    .attr('data-notreui-mark', 'arc')
                    .attrs({ fill: 'none', stroke: 'currentColor', 'stroke-width': String(stroke), 'stroke-linecap': 'round' }),
                ),
        ]),
        h.div.class(styles.ringCenter).attr('aria-hidden', 'true').children(h.span.class(styles.ringSmallValue).children(level.valueText)),
      ),
      level.label !== null && h.span.class(styles.ringLabel).attr('aria-hidden', 'true').children(level.label),
    )
}

const gaugeOf = <M>(h: Html.H<M>, args: ReadonlyArray<Value>) => {
  const level = levelOf(args)
  if (level === null) return null
  const auto = level.pct >= 85 ? 'danger' : level.pct >= 65 ? 'warning' : 'accent'
  const tone = markTones[toneNamed(level.tone) ?? auto]
  const start = (-2 * Math.PI) / 3
  const end = (2 * Math.PI) / 3
  const at = start + ((end - start) * level.pct) / 100
  const stroke = 16
  const label = `${level.label ?? 'Gauge'}: ${level.valueText}`
  return h.figure
    .class(styles.figure)
    .attr('data-notreui-chart', 'gauge')
    .children(
      h.div.class(styles.gauge).children(
        svgOf(h, { w: 200, h: 150 }, label, [
          h
            .el('g')
            .attr('class', styles.track)
            .children(
              h.el('path').attrs({
                d: arcPath(100, 100, 80, start, end),
                fill: 'none',
                stroke: 'currentColor',
                'stroke-width': String(stroke),
                'stroke-linecap': 'round',
              }),
            ),
          level.pct <= 0
            ? null
            : h
                .el('g')
                .attr('class', tone)
                .children(
                  h
                    .el('path')
                    .attr('data-notreui-mark', 'arc')
                    .attrs({
                      d: arcPath(100, 100, 80, start, at),
                      fill: 'none',
                      stroke: 'currentColor',
                      'stroke-width': String(stroke),
                      'stroke-linecap': 'round',
                    }),
                ),
        ]),
        h.div
          .class(styles.gaugeCenter)
          .attr('aria-hidden', 'true')
          .children(h.span.class(styles.ringValue).children(level.valueText), level.label !== null && h.span.class(styles.ringCaption).children(level.label)),
      ),
    )
}

export const chartRenderers = {
  LineChart: (ctx, args) => lineChart(ctx.h, args, false),
  AreaChart: (ctx, args) => lineChart(ctx.h, args, true),
  BarChart: (ctx, args) => barChart(ctx.h, args),
  StackedBarChart: (ctx, args) => stackedBarChart(ctx.h, args),
  DonutChart: (ctx, args) => donutChart(ctx.h, args),
  ScatterChart: (ctx, args) => scatterChart(ctx.h, args),
  FunnelChart: (ctx, args) => funnelChart(ctx.h, args),
  Heatmap: (ctx, args) => heatmap(ctx.h, args),
  Sparkline: (ctx, args) => sparkline(ctx.h, args),
  Ring: (ctx, args) => ringOf(ctx.h, args),
  Gauge: (ctx, args) => gaugeOf(ctx.h, args),
  // `Series` is data a chart reads: drawn on its own, it shows nothing.
  Series: () => null,
} satisfies Renderers

/** What the other data components share with the chart engine: the figures, the tones, the pairs and the small trend. */
export class Chart {
  static readonly isList = isList
  static readonly grouped = grouped
  static readonly toneNamed = toneNamed
  static readonly pairsOf = pairsOf
  static readonly titled = titled
  static readonly valueTable = valueTable
  static readonly sparklineSvg = sparklineSvg
  static readonly levelOf = levelOf
}
