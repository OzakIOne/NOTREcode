import { foldLine } from './fold-line.ts'
import { type KitEntry, kitLayout } from './kit.ts'

export const foldLineKit: KitEntry = {
  id: 'fold-line',
  title: 'Fold line',
  group: 'Navigation',
  source: "import { foldLine } from '@notrecode/web-plugin/fold-line'",
  covers: ['@notrecode/web-plugin/fold-line'],
  description: 'The line that folds a block: a quiet chevron and a label, turning a quarter when open. The summary of a details element.',
  keywords: ['fold', 'details', 'summary', 'more', 'collapse', 'expand'],
  props: [
    { name: 'h', type: 'Html.H<Msg>', description: 'The html constructor of the view.' },
    { name: 'label', type: 'string', description: 'The words of the line, for example "3 more files".' },
  ],
  usage: "h.details.children(foldLine(h, '3 more files'), h.ul.children(...rest))",
  examples: [
    {
      id: 'closed',
      label: 'Folded line over the rows it hides',
      states: ['default', 'open'],
      code: "h.details.children(foldLine(h, '3 more files'), h.ul.children(...rest))",
      render: (h, _act) =>
        h.div
          .class(kitLayout.column)
          .children(h.details.children(foldLine(h, '3 more files'), h.ul.children(h.li.children('src/f5.ts'), h.li.children('src/f6.ts')))),
    },
  ],
}
