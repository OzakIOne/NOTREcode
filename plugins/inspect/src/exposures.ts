import type { Exposure } from '@notrecode/runtime-contracts/exposure'
import { inspectHide, uiProvenance, uiRegions } from './contracts.ts'

/** One item per line: the plugin, its version, what the item says it is, and what code it loads. */
const itemLine = '{plugin.id}@{plugin.version|default:?}\t{itemId}\t{title|default:?}\t{loads}\ton by {plugin.enabledBy|default:?}\thidden {layout.hidden}'

/** One region per line: its name, the plugins that fill it, then how many items it holds, `1 item` and `2 items`. */
const regionLine = '{regionId}\t{plugins|join:, }\t{items|count} {items|count|map:1=item,*=items}'

/** The inspector's reads and its one write, on every channel: `notre ui regions`, `notre ui provenance <region>`, MCP, agents and the palette. */
export const inspectExposures: ReadonlyArray<Exposure> = [
  {
    _tag: 'Tool',
    operation: uiRegions.id,
    cli: { capabilities: [] },
    render: {
      _tag: 'Text',
      lines: [{ each: 'regions', lines: [regionLine], empty: 'no plugin fills a region of this page.' }],
    },
  },
  {
    _tag: 'Tool',
    operation: uiProvenance.id,
    cli: { path: ['ui', 'provenance'], positional: ['regionId'], capabilities: [] },
    render: {
      _tag: 'Text',
      lines: [
        '{regionId}',
        {
          each: 'items',
          lines: [itemLine],
          empty: 'no plugin item in {regionId}; only the shell draws there. `notre ui regions` lists the regions a plugin fills.',
        },
      ],
    },
  },
  { _tag: 'Tool', operation: inspectHide.id, cli: { positional: ['regionId', 'itemId'], capabilities: [] } },
]
