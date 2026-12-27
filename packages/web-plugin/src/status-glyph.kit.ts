import { type KitEntry, kitLayout } from './kit.ts'
import { crossGlyph, diamondGlyph, dotGlyph, tickGlyph } from './status-glyph.ts'

export const statusGlyphKit: KitEntry = {
  id: 'status-glyph',
  title: 'Status glyph',
  group: 'Display',
  source: "import { crossGlyph, diamondGlyph, dotGlyph, tickGlyph } from '@notrecode/web-plugin/status-glyph'",
  covers: ['@notrecode/web-plugin/status-glyph'],
  description:
    'A row’s state said by shape without colour, in a 16 px box: a diamond waits on the person, a dot works, a cross stopped or failed, a check finished.',
  keywords: ['glyph', 'status', 'state', 'diamond', 'dot', 'cross', 'check'],
  props: [
    { name: 'diamondGlyph(h)', type: 'Html.Element', description: 'Waiting for the person: a hollow diamond in the attention colour.' },
    { name: 'dotGlyph(h)', type: 'Html.Element', description: 'Working: a filled 8 px dot in the accent.' },
    { name: 'crossGlyph(h)', type: 'Html.Element', description: 'Stopped or failed: a cross in the danger ink.' },
    { name: 'tickGlyph(h)', type: 'Html.Element', description: 'Finished: a check in the success ink.' },
  ],
  usage: 'h.span.class(styles.line).children(diamondGlyph(h), words)',
  examples: [
    {
      id: 'shapes',
      label: 'Every shape',
      states: ['variant'],
      code: 'h.div.class(kitLayout.row).children(diamondGlyph(h), dotGlyph(h), crossGlyph(h), tickGlyph(h))',
      render: h => h.div.class(kitLayout.row).children(diamondGlyph(h), dotGlyph(h), crossGlyph(h), tickGlyph(h)),
    },
  ],
}
