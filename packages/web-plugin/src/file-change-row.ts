import type { View } from '@effect/ui'
import type { Html } from '@effect/ui/html'
import { css } from '@notrecode/design/css'
import { classes, truncate } from './design.ts'
import { FileIcons } from './file-icons.ts'

/** A changed file as a list of changes draws it: its path, its change status and its counted lines. */
export interface FileChange {
  readonly path: string
  readonly status?: 'added' | 'modified' | 'deleted' | 'renamed' | undefined
  readonly additions?: number | undefined
  readonly deletions?: number | undefined
}

const styles = {
  resultName: css.class({
    flex: 'none',
    maxWidth: '70%',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    fontSize: 'sm',
  }),
  changeName: css.class({ flex: '1 1 0px', minWidth: 0 }),
  resultFolder: css.class({ flex: '1 1 0px', minWidth: 0, fontSize: 'sm', color: 'fg-subtle' }),
  changeCounts: css.class({ flex: 'none', display: 'inline-flex', gap: 0.5, fontFamily: 'mono', fontSize: 'xs', fontVariantNumeric: 'tabular-nums' }),
  additions: css.class({ color: 'success-ink' }),
  deletions: css.class({ color: 'danger-ink' }),
  // No colour of its own: a second atomic `color` would race the status colour in the one stylesheet (main drew D grey).
  letter: css.class({
    flex: 'none',
    width: '14px',
    marginInlineStart: 'auto',
    fontFamily: 'mono',
    fontSize: 'xs',
    fontWeight: 'semibold',
    textAlign: 'center',
  }),
  struck: css.class({ textDecoration: 'line-through' }),
  total: css.class({
    display: 'inline-flex',
    alignItems: 'center',
    gap: 0.5,
    fontSize: 'xs',
    color: 'fg-muted',
    fontVariantNumeric: 'tabular-nums',
  }),
}

const statusLetter = { added: 'A', modified: 'M', deleted: 'D', renamed: 'R' } as const
const statusLabel = { added: 'added', modified: 'modified', deleted: 'deleted', renamed: 'renamed' } as const

const visibleCounts = (additions: number | undefined, deletions: number | undefined) => {
  const hideAdditions = additions === 0 && deletions !== undefined && deletions > 0
  const hideDeletions = deletions === 0 && additions !== undefined && additions > 0
  return { additions: hideAdditions ? undefined : additions, deletions: hideDeletions ? undefined : deletions }
}

const nameOf = (path: string) => path.slice(path.lastIndexOf('/') + 1)
const folderOf = (path: string) =>
  path.startsWith('/') ? (path === '/' ? '/' : path.slice(0, Math.max(1, path.lastIndexOf('/')))) : path.slice(0, Math.max(0, path.lastIndexOf('/')))

/** The children of a changed file's row: typed icon, name first, quiet folder, +N −M, status letter. */
export const fileChangeCells = <Msg>(h: Html.H<Msg>, input: { readonly change: FileChange; readonly folder: boolean }): View.Children<Msg, never> => {
  const change = input.change
  const icon = FileIcons.file({ path: change.path, ignored: false })
  const tone = change.status === undefined ? false : classes(FileIcons.status(change.status), change.status === 'deleted' && styles.struck)
  const counts = visibleCounts(change.additions, change.deletions)
  return [
    h.span.attr('aria-hidden', 'true').attr('data-files-icon', icon.kind).class(icon.className),
    h.span.class(classes(input.folder ? styles.resultName : styles.changeName, truncate, tone)).children(nameOf(change.path)),
    input.folder && h.span.class(classes(styles.resultFolder, truncate)).children(folderOf(change.path)),
    (counts.additions !== undefined || counts.deletions !== undefined) &&
      h.span
        .class(styles.changeCounts)
        .children(
          counts.additions !== undefined && h.span.class(styles.additions).children(`+${counts.additions}`),
          counts.deletions !== undefined && h.span.class(styles.deletions).children(`−${counts.deletions}`),
        ),
    change.status !== undefined &&
      h.span
        .attr('aria-label', statusLabel[change.status])
        .class(classes(styles.letter, FileIcons.status(change.status)))
        .children(statusLetter[change.status]),
  ]
}

/** One total line: '7 files changed +120 −34'. */
export const fileChangeTotal = <Msg>(h: Html.H<Msg>, changes: ReadonlyArray<FileChange>) => {
  const count = changes.length
  const additions = changes.reduce((sum, change) => sum + (change.additions ?? 0), 0)
  const deletions = changes.reduce((sum, change) => sum + (change.deletions ?? 0), 0)
  const additionsGiven = changes.some(change => change.additions !== undefined)
  const deletionsGiven = changes.some(change => change.deletions !== undefined)
  const counts = visibleCounts(additionsGiven ? additions : undefined, deletionsGiven ? deletions : undefined)
  return h.span
    .attr('data-file-change-total', '')
    .class(styles.total)
    .children(
      `${count} file${count === 1 ? '' : 's'} changed`,
      (counts.additions !== undefined || counts.deletions !== undefined) &&
        h.span
          .class(styles.changeCounts)
          .children(
            counts.additions !== undefined && h.span.class(styles.additions).children(`+${counts.additions}`),
            counts.deletions !== undefined && h.span.class(styles.deletions).children(`−${counts.deletions}`),
          ),
    )
}
