/**
 * What the registry's operations offer each channel, as data: the built-in turns these entries into the exposure
 * contribution when the mcp built-in is active, so this package never imports the CLI.
 */

export type ProcessRegistryExposureEntry = {
  readonly _tag: 'Tool'
  readonly operation: string
  readonly title: string
  readonly readOnly: boolean
  readonly destructive?: boolean
  readonly cli: { readonly path: ReadonlyArray<string>; readonly positional?: ReadonlyArray<string> }
  readonly render: { readonly _tag: 'Text'; readonly lines: ReadonlyArray<unknown> }
}

const stopLines = [
  {
    each: 'items',
    lines: [
      '{outcome|pad:14}{id|pad:22}{kind|pad:14}{pid}',
      { status: '[[  {leftover}]]' },
      { status: '  {message}' },
      { status: '[[  children: {children|join}]]' },
    ],
    empty: '✓ nothing to stop',
  },
  { when: '{applied|no:1}', lines: ['next: run it again with --confirm to act'] },
]

/** `mao ps`: every maocode process of this host. `mao ps stop <id>` and `mao ps reap`: previews unless `--confirm`. */
export const processRegistryExposureEntries = [
  {
    _tag: 'Tool',
    operation: 'processRegistry.list',
    title: 'maocode processes',
    readOnly: true,
    cli: { path: ['ps'] },
    render: {
      _tag: 'Text',
      lines: [
        {
          each: 'entries',
          lines: [
            '{id|pad:22}{kind|pad:14}{state|pad:14}[[{owner.kind} {owner.id}]]',
            { status: '[[  home {home}]][[  {address}]][[  build {build}]]' },
            { status: '[[  leftover: {leftover}]]' },
          ],
          empty: '✓ no maocode process runs on this host',
        },
        { when: '{entries|count:leftover|map:0=,*=1}', lines: ['next: mao ps reap (a preview), then mao ps reap --confirm'] },
      ],
    },
  },
  {
    _tag: 'Tool',
    operation: 'processRegistry.stop',
    title: 'Stop maocode processes',
    readOnly: false,
    destructive: true,
    cli: { path: ['ps', 'stop'], positional: ['ids'] },
    render: { _tag: 'Text', lines: stopLines },
  },
  {
    _tag: 'Tool',
    operation: 'processRegistry.reap',
    title: 'Stop leftover maocode processes',
    readOnly: false,
    destructive: true,
    cli: { path: ['ps', 'reap'] },
    render: { _tag: 'Text', lines: stopLines },
  },
] as const satisfies ReadonlyArray<ProcessRegistryExposureEntry>
