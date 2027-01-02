import type { Exposure } from '@notrecode/runtime-contracts/exposure'

/**
 * What the `texts` plugin offers each channel, as data: one `Tool` entry per operation, so `notre texts …`, the MCP tool,
 * the agent tool and the palette action all come from this file. The CLI prints the listing and the findings the way a
 * translator reads them; the catalogue is for a surface, and `texts.declarations` reaches no channel of its own.
 */

/** One exposure entry: a tool every channel gets, with the CLI spelling and the human rendering. */
type TextsExposureEntry = {
  readonly _tag: 'Tool'
  readonly operation: string
  readonly title: string
  readonly readOnly: boolean
  readonly cli: { readonly path: ReadonlyArray<string> }
  readonly render: { readonly _tag: 'Text'; readonly lines: ReadonlyArray<unknown> }
}

/**
 * `notre texts`: every text, with the English it starts from and the languages a layer writes. One line per key, its
 * languages as tags, and a stale one marked: what a translator reads before changing anything.
 */
export const textsExposureEntries = [
  {
    _tag: 'Tool',
    operation: 'texts.list',
    title: 'Texts',
    readOnly: true,
    cli: { path: ['texts'] },
    render: {
      _tag: 'Text',
      lines: [
        {
          each: 'texts',
          lines: ['{key}', '  en: {en}'],
          empty: 'no loaded plugin declares a text yet',
        },
        { when: '{texts|count|map:0=1,*=}', lines: ['next: notre texts --json lists each language’s message and whether it is stale'] },
      ],
    },
  },
  /** `notre texts check`: what is wrong with the catalogues, each finding with the step that fixes it. */
  {
    _tag: 'Tool',
    operation: 'texts.check',
    title: 'Check the catalogues',
    readOnly: true,
    cli: { path: ['texts', 'check'] },
    render: {
      _tag: 'Text',
      lines: [
        {
          each: 'findings',
          lines: ['{kind} {key}[[ ({language})]]', '  {problem}', '  next: {hint}'],
          empty: 'every catalogue is in order: no unknown key, no message outside the subset, no stale translation',
        },
      ],
    },
  },
  /** `notre texts catalogue`: what one surface renders from, in one language. */
  {
    _tag: 'Tool',
    operation: 'texts.catalogue',
    title: 'The catalogue a surface renders from',
    readOnly: true,
    cli: { path: ['texts', 'catalogue'] },
    render: {
      _tag: 'Text',
      lines: ['every loaded plugin’s texts, merged with the layers over them, as a surface renders them'],
    },
  },
  /** `notre texts set`: one text, one language, as this installation's override. */
  {
    _tag: 'Tool',
    operation: 'texts.set',
    title: 'Change one text',
    readOnly: false,
    cli: { path: ['texts', 'set'] },
    render: {
      _tag: 'Text',
      lines: ['{key} changed; its English stays the source a model reads: {en}'],
    },
  },
  /** `notre texts unset`: back to the next layer (a pack, the plugin's catalogue, then its English). */
  {
    _tag: 'Tool',
    operation: 'texts.unset',
    title: 'Drop an override of one text',
    readOnly: false,
    cli: { path: ['texts', 'unset'] },
    render: {
      _tag: 'Text',
      lines: ['{key} ({language}): the override is gone', 'next: notre texts --json shows what each layer says now'],
    },
  },
  /** `notre texts set-for-models`: the wording a model reads, which no pack can reach. */
  {
    _tag: 'Tool',
    operation: 'texts.setForModels',
    title: 'Change what a model reads',
    readOnly: false,
    cli: { path: ['texts', 'set-for-models'] },
    render: {
      _tag: 'Text',
      lines: ['{key}: models read {en}', 'next: notre texts unset --key {key} puts the source English back'],
    },
  },
  {
    _tag: 'Internal',
    operation: 'texts.declarations',
    reason:
      'the query other plugins contribute their texts to: the texts plugin reads it to list, check and render, and it names no place of its own on a channel',
  },
] as const satisfies ReadonlyArray<TextsExposureEntry | Exposure>
