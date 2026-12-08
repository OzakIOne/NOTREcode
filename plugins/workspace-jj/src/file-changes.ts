import type { VcsFileChange } from './vcs-contracts.ts'

/** A changed file as a summary line names it, before its lines are counted. */
type ChangedFile = Omit<VcsFileChange, 'additions' | 'deletions'>

const lines = (output: string) => output.split('\n').filter(line => line.trim().length > 0)

/** Git's status letters (`git diff --name-status`) and jj's (`jj diff --summary`) share their first letter. */
const statusOf = (letter: string): VcsFileChange['status'] => {
  if (letter === 'A') return 'added'
  if (letter === 'D') return 'deleted'
  if (letter === 'R') return 'renamed'
  if (letter === 'C') return 'copied'
  return 'modified'
}

/** `jj diff --summary`: one `M path` line per file. */
const fromJjSummary = (output: string): Array<ChangedFile> => lines(output).map(line => ({ path: line.slice(2), status: statusOf(line.slice(0, 1)) }))

/** `git diff --name-status -M`: a status, a tab, then one path or a rename's two, read as `old => new`. */
const fromGitNameStatus = (output: string): Array<ChangedFile> =>
  lines(output).map(line => {
    const [status = 'M', ...paths] = line.split('\t')
    return { path: paths.join(' => '), status: statusOf(status.slice(0, 1)) }
  })

/** One changed path exactly as the VCS names it: a rename's two endpoints kept apart, never a display summary. */
interface ExactPathChange {
  readonly path: string
  /** The path a rename or a copy moved the file from; null for every other status. */
  readonly previousPath: string | null
  readonly status: VcsFileChange['status']
}

const bracedRename = (path: string): { readonly from: string; readonly to: string } | undefined => {
  const match = /^\{(.*) => (.*)\}$/u.exec(path)
  return match === null || match[1] === undefined || match[2] === undefined ? undefined : { from: match[1], to: match[2] }
}

/**
 * `jj diff --summary`, exactly: a rename line is `R {old => new}`, which a display list keeps as one combined path. A
 * claim check needs both endpoints — the old file it removed and the new one it wrote — so this reads them apart.
 */
const exactFromJjSummary = (output: string): Array<ExactPathChange> =>
  lines(output).map(line => {
    const status = statusOf(line.slice(0, 1))
    const named = line.slice(2)
    const rename = bracedRename(named)
    if (rename !== undefined) return { path: rename.to, previousPath: rename.from, status }
    return { path: named, previousPath: null, status }
  })

/** `git diff --name-status -M`: a rename or copy names its two paths in two tab-separated columns. */
const exactFromGitNameStatus = (output: string): Array<ExactPathChange> =>
  lines(output).map(line => {
    const [status = 'M', ...paths] = line.split('\t')
    if (paths.length >= 2 && (status.startsWith('R') || status.startsWith('C')))
      return { path: paths[1] ?? '', previousPath: paths[0] ?? null, status: statusOf(status.slice(0, 1)) }
    return { path: paths.join(' => '), previousPath: null, status: statusOf(status.slice(0, 1)) }
  })

/** The changed files of a revision or a workspace, read from either VCS's own summary. */
export const FileChanges = { exactFromGitNameStatus, exactFromJjSummary, fromJjSummary, fromGitNameStatus, statusOf }
