import { aliases } from './lang/aliases.ts'
import { Coerce } from './lang/coerce.ts'
import { evaluateProgram } from './lang/evaluate.ts'
import { parseProgram } from './lang/parse.ts'
import { Shapes } from './lang/shapes.ts'
import { emptyScope, type Value } from './lang/types.ts'

const { formatNumber, isAction, isBinding, isComponent, isOptions, list, number, text, unbind } = Coerce
const { cellText, changes, isList, levelOf, pairsOf, seriesName, seriesOf, tableData, testRun, titled, toneNamed } = Shapes

/**
 * A card's content as Markdown, for a surface that draws no card (the terminal): figures, tables, progress and lists
 * keep every value, a chart becomes the table of its numbers, and a component with no form of its own gives its words.
 * What only a press does (a button's action) is left out.
 */

type Args = ReadonlyArray<Value>
type Blocks = ReadonlyArray<string>

const oneLine = (value: string): string => value.replace(/\s*\n\s*/gu, ' ').trim()

/** A value as words on one line; a component gives the words of its arguments (`Badge("Slower", "danger")` → `Slower`). */
const words = (value: Value | undefined): string => {
  const v = unbind(value)
  return isComponent(v) ? oneLine(blocksOf(v).join(' ').replace(/^- /u, '')) : oneLine(text(v))
}

/** A row's fields in order, from the component, the list or the map a program writes it as. */
const fieldsOf = (value: Value): Args => {
  const v = unbind(value)
  if (isComponent(v)) return v.args
  if (isList(v)) return v
  return isOptions(v) ? Object.values(v) : [v]
}

const present = (parts: Blocks): Blocks => parts.filter(part => part !== '')
const bullets = (rows: Blocks): Blocks => (rows.length === 0 ? [] : [rows.map(row => `- ${row}`).join('\n')])
const heading = (title: string | null): Blocks => (title === null || title === '' ? [] : [`**${oneLine(title)}**`])
const pair = (label: string, value: string): string => present([label, value]).join(': ')

const grid = (head: Blocks, rows: ReadonlyArray<Blocks>): Blocks => {
  const line = (cells: Blocks) => `| ${cells.map(cell => oneLine(cell).replace(/\|/gu, '\\|')).join(' | ')} |`
  return head.length === 0 ? [] : [[line(head), line(head.map(() => '---')), ...rows.map(row => line(head.map((_, at) => row[at] ?? '')))].join('\n')]
}

const metric = (args: Args): string => {
  const change = isList(unbind(args[2])) ? '' : words(args[2])
  return `${pair(words(args[0]), words(args[1]))}${change === '' ? '' : ` (${change})`}`
}

const level = (args: Args): Blocks => {
  const read = levelOf(args)
  if (read === null) return bullets(present([words(args[0])]))
  const percent = `${formatNumber(read.pct)}%`
  return bullets([pair(read.label ?? '', read.valueText === percent ? percent : `${percent} (${read.valueText})`)])
}

/** `title — detail · more`: a list item, an event or a step on one line, without the icon or tone that only paints it. */
const row = (value: Value, shown: number): string => {
  const [title, ...rest] = present(
    fieldsOf(value)
      .slice(0, shown)
      .filter(part => !isAction(part))
      .map(words),
  )
  return title === undefined ? '' : rest.length === 0 ? title : `${title} — ${rest.join(' · ')}`
}

const rows = (args: Args, shown: number): Blocks => {
  const { title, rest } = titled(args)
  return [...heading(title), ...bullets(present(list(rest[0]).map(item => row(item, shown))))]
}

const pairs = (args: Args): Blocks => {
  const { title, rest } = titled(args)
  return [...heading(title), ...bullets(pairsOf(rest[0]).map(each => pair(each.label, text(each.raw))))]
}

const table = (args: Args): Blocks => {
  const { title, rest } = titled(args)
  const data = tableData(rest)
  if (data === null) return anything(args)
  const caption = rest.map(unbind).find(isOptions)?.['caption']
  return [
    ...heading(title),
    ...grid(
      data.head,
      data.rows.map(cells => cells.map(cell => (isComponent(unbind(cell)) ? cellText(cell) : words(cell)))),
    ),
    ...present([words(caption)]),
  ]
}

const chart = (args: Args): Blocks => {
  const { title, rest } = titled(args)
  const { labels, series } = seriesOf(rest)
  const only = series.length === 1 ? series[0] : undefined
  if (only !== undefined && only.name === '') return [...heading(title), ...bullets(labels.map((label, at) => pair(label, text(only.raw[at]))))]
  return [
    ...heading(title),
    ...grid(
      ['', ...series.map(seriesName)],
      labels.map((label, at) => [label, ...series.map(each => text(each.raw[at]))]),
    ),
  ]
}

const steps = (args: Args): Blocks => {
  const current = Math.round(number(args[1]))
  const mark = (at: number) => (at < current ? '✓' : at === current ? '→' : '·')
  return bullets(list(args[0]).map((item, at) => `${mark(at)} ${row(item, 2)}`))
}

const notice = (args: Args): Blocks => {
  const body = args.length === 2 && toneNamed(args[1]) !== null ? '' : words(args[1])
  return [`> ${present([words(args[0]), body]).join(' — ')}`]
}

/** A container or a component with no form of its own: its words on one line, then what it holds, in order. */
const anything = (args: Args): Blocks => {
  const said: Array<string> = []
  const held: Array<string> = []
  for (const arg of args) {
    const v = unbind(arg)
    if (isAction(v) || v === null || typeof v === 'boolean') continue
    if (isComponent(v)) held.push(...blocksOf(v))
    else if (isList(v)) held.push(...(v.some(item => isComponent(unbind(item))) ? v.flatMap(blocksOf) : bullets(present(v.map(item => row(item, 9))))))
    else if (isOptions(v)) continue
    else if (toneNamed(v) === null || said.length === 0) said.push(words(v))
  }
  return [...present([present(said).join(' — ')]), ...held]
}

/** A container that names its content: the title as a heading of its own, then the content. */
const section = (args: Args): Blocks => {
  const { title, rest } = titled(args)
  return [...heading(title), ...anything(rest)]
}

const code = (args: Args): Blocks => [`\`\`\`${words(args[1])}\n${text(args[0])}\n\`\`\``]

/** `Tabs(names, contents)`: a terminal shows every tab, one under the other. */
const tabs = (args: Args): Blocks => list(args[0]).flatMap((name, at) => [...heading(words(name)), ...blocksOf(list(args[1])[at] ?? null)])

const testRunText = (args: Args): Blocks => {
  const data = testRun(args)
  if (data === null) return []
  const parts: Array<string> = []
  if (data.tests.failed > 0) parts.push(`${String(data.tests.failed)} failed`)
  parts.push(`${String(data.tests.passed)} passed`)
  if (data.tests.skipped > 0) parts.push(`${String(data.tests.skipped)} skipped`)
  const summary = `${parts.join(', ')}${data.duration === null ? '' : ` in ${data.duration}`}`
  const failures = data.failures.map(failure => present([failure.location ?? failure.file, failure.name, failure.message]).join(' — '))
  return present([summary, ...bullets(failures)])
}

const changesText = (args: Args): Blocks => {
  const files = args.length === 1 ? changes(args[0]) : null
  if (files === null) return []
  if (files.length === 0) return ['No changes']
  const additions = files.reduce((sum, file) => sum + (file.additions ?? 0), 0)
  const deletions = files.reduce((sum, file) => sum + (file.deletions ?? 0), 0)
  const counts = present([
    files.some(file => file.additions !== undefined) ? `+${String(additions)}` : '',
    files.some(file => file.deletions !== undefined) ? `−${String(deletions)}` : '',
  ]).join(' ')
  const total = `${String(files.length)} file${files.length === 1 ? '' : 's'} changed${counts === '' ? '' : `, ${counts}`}`
  const rows = files.map(file => {
    const own = present([
      file.additions === undefined ? '' : `+${String(file.additions)}`,
      file.deletions === undefined ? '' : `−${String(file.deletions)}`,
    ]).join(' ')
    return present([file.path, own]).join(' — ')
  })
  return present([total, ...bullets(rows)])
}

const forms: ReadonlyMap<string, (args: Args) => Blocks> = new Map([
  ['Card', section],
  ['Section', section],
  ['Metrics', (args: Args) => bullets(list(args[0]).map(item => metric(fieldsOf(item))))],
  ['Metric', (args: Args) => bullets([metric(args)])],
  ['Progress', level],
  ['Ring', level],
  ['Gauge', level],
  ['Table', table],
  ['DataTable', table],
  ['KeyValue', pairs],
  ['Comparison', pairs],
  ['BarList', pairs],
  ['DonutChart', pairs],
  ['FunnelChart', pairs],
  ['ShareBar', pairs],
  ['LineChart', chart],
  ['AreaChart', chart],
  ['BarChart', chart],
  ['StackedBarChart', chart],
  [
    'Sparkline',
    (args: Args) =>
      present([
        list(titled(args).rest[0])
          .map(value => formatNumber(number(value)))
          .join(' → '),
      ]),
  ],
  ['Runs', (args: Args) => rows(args, 3)],
  ['TestRun', testRunText],
  ['Changes', changesText],
  ['List', (args: Args) => rows(args, 3)],
  ['Item', (args: Args) => bullets([row([...args], 3)])],
  ['Timeline', (args: Args) => rows(args, 3)],
  ['Steps', steps],
  ['Notice', notice],
  ['Badge', (args: Args) => present([words(args[0])])],
  ['Status', (args: Args) => present([words(args[0])])],
  ['Text', (args: Args) => present([text(args[0])])],
  ['Markdown', (args: Args) => present([text(args[0])])],
  ['Tags', (args: Args) => present([list(args[0]).map(words).join(', ')])],
  ['Code', code],
  ['Tabs', tabs],
  ['Button', () => []],
  ['Buttons', () => []],
  ['Suggestions', () => []],
])

const blocksOf = (value: Value): Blocks => {
  const v = unbind(value)
  if (v === null || isAction(v) || isBinding(v)) return []
  if (isList(v)) return v.flatMap(blocksOf)
  if (!isComponent(v)) return isOptions(v) ? [] : present([text(v)])
  return (forms.get(aliases.get(v.name) ?? v.name) ?? anything)(v.args)
}

/** The Markdown `source` reads as. A program that draws nothing is shown as it was written, so its content is never lost. */
export const cardText = (source: string): string => {
  const { root } = evaluateProgram(parseProgram(source), { card: emptyScope, shared: emptyScope })
  const blocks = blocksOf(root)
  return blocks.length === 0 ? `\`\`\`\n${source}\n\`\`\`` : blocks.join('\n\n')
}
