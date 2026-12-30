import { type FileChange, fileChangeCells, fileChangeTotal } from './file-change-row.ts'
import { type KitEntry, kitLayout } from './kit.ts'

const changes: ReadonlyArray<FileChange> = [
  { path: 'src/queue/retry.ts', status: 'added', additions: 42 },
  { path: 'packages/web-plugin/src/card-tabs.ts', status: 'modified', additions: 18, deletions: 6 },
  { path: 'plugins/tools-core/src/ui/old-files.ts', status: 'deleted', deletions: 120 },
  { path: 'apps/web/src/kit-panel.tsx', status: 'renamed', additions: 4, deletions: 2 },
]

export const fileChangeRowKit: KitEntry = {
  id: 'file-change-row',
  title: 'File change row',
  group: 'Display',
  source: "import { fileChangeCells, fileChangeTotal } from '@notrecode/web-plugin/file-change-row'",
  covers: ['@notrecode/web-plugin/file-change-row', '@notrecode/web-plugin/file-icons'],
  description:
    'A changed file as a list of changes draws it: its typed icon, the name in its change status colour with a quiet folder after it, its +N −M counts and its status letter; and one total line over several files.',
  keywords: ['diff', 'changed files', 'status', 'additions', 'deletions', 'file icon'],
  props: [
    { name: 'change', type: 'FileChange', description: 'path, optional status (added, modified, deleted, renamed), additions and deletions.' },
    { name: 'folder', type: 'boolean', description: 'Shows the folder dimmed and truncated after the name.' },
  ],
  usage: 'h.li.children(...fileChangeCells(h, { change, folder: true }))',
  examples: [
    {
      id: 'changes',
      label: 'Four changed files and their total',
      states: ['default'],
      code: 'h.div.children(...changes.flatMap(change => fileChangeCells(h, { change, folder: true })), fileChangeTotal(h, changes))',
      render: h =>
        h.div.class(kitLayout.column).children(
          ...changes.map(change =>
            h.div
              .key(change.path)
              .class(kitLayout.row)
              .children(...fileChangeCells(h, { change, folder: true })),
          ),
          fileChangeTotal(h, changes),
        ),
    },
  ],
}
