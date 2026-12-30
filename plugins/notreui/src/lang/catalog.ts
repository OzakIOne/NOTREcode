import { aliases } from './aliases.ts'

/**
 * The closed catalog: every component a program may name. The one list of them: the drawings (`ui/registry.ts`) are typed
 * by these names, so one without a drawing, or a drawing nobody lists, does not compile. No drawing code here, so
 * `notreui.check` reads the catalog on the server without loading the web's.
 */
const componentNames = [
  // Layout
  'Card',
  'Header',
  'Section',
  'Group',
  'Row',
  'Columns',
  'Grid',
  'Divider',
  'Spacer',
  'Tabs',
  'Accordion',
  'Panel',
  'Disclosure',
  'Kanban',
  // Content
  'Text',
  'Markdown',
  'Rich',
  'Code',
  'DiffCard',
  'Quote',
  'Notice',
  'Badge',
  'Status',
  'Tags',
  'KeyValue',
  'Comparison',
  'TestRun',
  'Runs',
  'Changes',
  'List',
  'Item',
  'Timeline',
  'Event',
  'Steps',
  'Avatar',
  'Image',
  'Gallery',
  'Carousel',
  'Video',
  'Link',
  'Sources',
  // Charts
  'LineChart',
  'AreaChart',
  'BarChart',
  'StackedBarChart',
  'DonutChart',
  'ScatterChart',
  'FunnelChart',
  'Heatmap',
  'Sparkline',
  'Ring',
  'Gauge',
  'Series',
  // Tables and figures
  'Table',
  'DataTable',
  'Metric',
  'Metrics',
  'Progress',
  'BarList',
  'ShareBar',
  'ProductCard',
  'Ticker',
  'Weather',
  // Buttons and fields
  'Suggestions',
  'Actions',
  'Button',
  'Submit',
  'Input',
  'TextArea',
  'Select',
  'MultiSelect',
  'Segmented',
  'Radio',
  'Toggle',
  'Checkbox',
  'Stepper',
  'Slider',
  'Checklist',
  'Step',
] as const

/** A component by its canonical name (`Card`, `LineChart`, …). */
export type ComponentName = (typeof componentNames)[number]

/**
 * Upstream's question components, left out on purpose: a card shows, and an agent that needs an answer asks with
 * `questions.ask`, which waits for it, lists it in the inbox and relays a subagent's question. `notreui.check` names the
 * way to ask instead of guessing a near name.
 */
const notPorted: ReadonlyArray<string> = ['Choice', 'Option', 'Options', 'OptionList', 'Form', 'Wizard']

/** Every name a program may write, with the component it draws. */
const canonical: ReadonlyMap<string, ComponentName> = new Map([...componentNames.map(name => [name, name] as const), ...aliases])

/** The canonical name a program's name resolves to, or `null` outside the catalog. */
const canonicalName = (name: string): ComponentName | null => canonical.get(name) ?? null

/** Every name a program may write, aliases included, sorted: what `notreui.check` and the instructions list. */
const catalogNames = (): ReadonlyArray<string> => [...canonical.keys()].sort()

/** The catalog as one namespace: importers destructure what they read (`const { canonicalName } = Catalog`). */
export class Catalog {
  static readonly canonicalName = canonicalName
  static readonly names = catalogNames
  static readonly notPorted = notPorted
  /** Each other name a program may write, with the component it draws. */
  static readonly aliases = aliases
}
