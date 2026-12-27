import { DotMatrix, DotPlot, DotStrip } from './charts.ts'
import { css } from '@notrecode/design/css'
import { type KitEntry, type KitExample } from './kit.ts'

const matrix = { title: 'Checks complete', value: 730, total: 1000 }
const strip = {
  title: 'Build history',
  unit: 'run',
  states: [
    'passed',
    'passed',
    'failed',
    'passed',
    'passed',
    'passed',
    'passed',
    'failed',
    'passed',
    'passed',
    'passed',
    'passed',
    'passed',
    'passed',
    'failed',
    'passed',
    'passed',
    'passed',
    'pending',
    'pending',
  ],
} as const
const plot = {
  title: 'Build time in seconds',
  values: [
    { label: 'Web', value: 42 },
    { label: 'CLI', value: 18 },
    { label: 'Worker', value: 29 },
  ],
}
const example = (name: string, input: typeof matrix | typeof plot | typeof strip, render: KitExample['render']): KitExample => ({
  id: 'default',
  label: 'Example',
  states: ['default'],
  code: `${name}(h, ${JSON.stringify(input)})`,
  render,
})
const matrixExample = example('DotMatrix', matrix, h => DotMatrix(h, matrix))
const stripExample = example('DotStrip', strip, h => DotStrip(h, strip))
const plotExample = example('DotPlot', plot, h => DotPlot(h, plot))
const report = css.class({ display: 'flex', flexDirection: 'column', gap: 4, width: '100%', maxWidth: '24rem', minWidth: 0 })
const group: KitExample = {
  id: 'together',
  label: 'Build report',
  states: ['variant'],
  code: [matrixExample, stripExample, plotExample].map(e => e.code).join('\n'),
  render: h => h.div.class(report).children(DotMatrix(h, matrix), DotStrip(h, strip), DotPlot(h, plot)),
}
const entry = (id: string, title: string, description: string, item: KitExample, ...additional: KitExample[]): KitEntry => ({
  id,
  title,
  description,
  group: 'Display',
  source: `import { ${title.replace(' ', '')} } from '@notrecode/web-plugin/charts'`,
  covers: ['@notrecode/web-plugin/charts'],
  usage: item.code,
  examples: [item, ...additional],
})
export const dotKits: ReadonlyArray<KitEntry> = [
  entry('dot-matrix', 'Dot Matrix', 'Share of a whole in up to 100 dots. The caption gives the exact counts and scale.', matrixExample, group),
  entry('dot-strip', 'Dot Strip', 'Up to 40 recent days or runs, oldest first. Filled dots pass, crosses fail and rings are pending.', stripExample),
  entry('dot-plot', 'Dot Plot', 'Compare the first eight values on one scale including zero.', plotExample),
]
