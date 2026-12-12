import { defineOperation } from '@notrecode/kernel'
import { Schema } from 'effect'
import { GitCommandFailed, JjCommandFailed } from './command-errors.ts'

/**
 * The version-control history of one repository, for either system: the revision graph a person reads in the VCS graph
 * panel and an agent reads with `vcs.log`, the one revision `vcs.show` details, and the writes the panel offers. Git is
 * the default backend; a jj repository reads through jj when the plugin's jj backend is on (a colocated checkout is
 * then Jujutsu's). Git's uncommitted changes are the revision `@`, as jj's working copy is.
 */

const mutates = 'Writes the repository: runs only when the user asked for it.'

/** The system that owns a repository root. */
export const VcsKind = Schema.Literals(['jj', 'git'])
export type VcsKind = typeof VcsKind.Type

const Root = Schema.optionalKey(
  Schema.Trimmed.check(Schema.isNonEmpty()).annotate({
    description:
      'Absolute path of a repository or any folder inside it. Omit it for the thread’s workspace or project folder (`thread`), else this installation’s workspace root.',
  }),
)
const Thread = Schema.optionalKey(
  Schema.Trimmed.check(Schema.isNonEmpty()).annotate({
    description: 'A thread whose workspace, else whose project folder, is in the repository, when `root` is omitted.',
  }),
)

/** A revision as a caller names it: a jj revset or a git revision, never an option. */
const RevisionRef = Schema.Trimmed.check(Schema.isNonEmpty(), Schema.isMaxLength(1_000), Schema.isPattern(/^[^-]/)).annotate({
  description: 'A change id, commit id, bookmark or (jj) revset; `@` is the working copy (git: the uncommitted changes). It cannot start with `-`.',
})

/** A bookmark (jj) or a branch (git) pointing at a revision. `remote` is null for a local one. */
export const VcsRef = Schema.Struct({ name: Schema.String, remote: Schema.NullOr(Schema.String) })
export type VcsRef = typeof VcsRef.Type

/** One lane segment of a graph row: from a lane at the row's top (or node) to a lane at its bottom. */
export const VcsGraphLink = Schema.Struct({
  from: Schema.Int,
  to: Schema.Int,
  /** 0 for the trunk, 1…6 for side branches (`graph-1`…`graph-6`). */
  color: Schema.Int,
  /** The parent is outside the listed revisions: a short fading stub, not a lane. */
  terminal: Schema.Boolean,
})
export type VcsGraphLink = typeof VcsGraphLink.Type

/**
 * A workspace (jj) or worktree (git) whose working copy is a revision, and what to call it: a thread's own workspace is
 * named `thread-<id>`, so it reads its thread's title instead (`label`), and a thread nothing matches leaves the id's
 * short form. `name` is always the workspace's whole name, which a row keeps in its tooltip.
 */
export const VcsWorkspace = Schema.Struct({
  name: Schema.String,
  label: Schema.String,
  /** The thread the label came from; null when the name is not a thread workspace, or no thread answered. */
  thread: Schema.NullOr(Schema.String),
})
export type VcsWorkspace = typeof VcsWorkspace.Type

/** Where one revision sits in the graph: its lane and the lanes entering, crossing and leaving its row. */
export const VcsGraphRow = Schema.Struct({
  lane: Schema.Int,
  color: Schema.Int,
  laneCount: Schema.Int,
  incoming: Schema.Array(VcsGraphLink),
  passing: Schema.Array(VcsGraphLink),
  outgoing: Schema.Array(VcsGraphLink),
})
export type VcsGraphRow = typeof VcsGraphRow.Type

export const VcsRevision = Schema.Struct({
  /** The jj change id; the commit id for git, which has no change ids. */
  changeId: Schema.String,
  /** The shortest unique change-id prefix (jj) or the abbreviated commit id (git). */
  shortId: Schema.String,
  /** The start of `shortId` that alone names the revision (jj's shortest unique prefix); empty for git. */
  uniquePrefix: Schema.String,
  commitId: Schema.String,
  /** The description's first line; empty when the revision has none. */
  description: Schema.String,
  /** No content change against its parent: a fresh working copy or a description-only edit. */
  empty: Schema.Boolean,
  author: Schema.String,
  /** Author time, epoch milliseconds. */
  timestamp: Schema.Number,
  /** Parent commit ids, first parent first. */
  parents: Schema.Array(Schema.String),
  bookmarks: Schema.Array(VcsRef),
  tags: Schema.Array(Schema.String),
  /** Workspaces (jj) or worktrees (git) whose working copy is this revision, each with what to call it. */
  workspaces: Schema.Array(VcsWorkspace),
  /** The working copy of the checkout the log was read in (`@`, or git's `HEAD`). */
  workingCopy: Schema.Boolean,
  conflict: Schema.Boolean,
  immutable: Schema.Boolean,
  graph: VcsGraphRow,
})
export type VcsRevision = typeof VcsRevision.Type

/** A revision the panel's chips jump to; `changeId` is null when it is not among the listed revisions. */
export const VcsLandmark = Schema.Struct({
  id: Schema.Literals(['current', 'trunk-remote', 'trunk', 'default']),
  label: Schema.String,
  changeId: Schema.NullOr(Schema.String),
})
export type VcsLandmark = typeof VcsLandmark.Type

/**
 * Which checkout of its repository the graph reads: the repository's own folder (`root`), a jj workspace or a git
 * worktree beside it. `repository` is the main folder either way, `name` the workspace's or the worktree's.
 */
export const VcsCheckout = Schema.Struct({
  kind: Schema.Literals(['root', 'workspace', 'worktree']),
  name: Schema.String,
  repository: Schema.String,
})
export type VcsCheckout = typeof VcsCheckout.Type

/** The root resolved to no jj or git repository: the one next step names the path to pass. */
export class VcsRepositoryNotFound extends Schema.TaggedError<VcsRepositoryNotFound>()('VcsRepositoryNotFound', {
  path: Schema.String,
  message: Schema.String,
  hint: Schema.String,
}) {}

/** The operation has no meaning for this system (`vcs.undo`, `vcs.rebase` and the other jj rewrites on git). */
export class VcsUnsupported extends Schema.TaggedError<VcsUnsupported>()('VcsUnsupported', {
  vcs: VcsKind,
  message: Schema.String,
  hint: Schema.String,
}) {}

const VcsError = Schema.Union([VcsRepositoryNotFound, VcsUnsupported, JjCommandFailed, GitCommandFailed])

const Located = { root: Schema.String, vcs: VcsKind }

export const vcsLog = defineOperation({
  id: 'vcs.log',
  kind: 'query',
  description:
    "The revision graph of a jj or git repository, newest first: each revision's change and commit ids, first description line, author, time, parents, bookmarks (remote ones named with their remote), tags, the workspaces whose working copy it is, empty and conflict flags, and its graph lane. Without `revset` it lists what is not on the trunk yet — `trunk()..` the working copies and the local bookmarks — plus the trunk's last revisions (git: HEAD, the local branches, the remotes' trunks and every worktree's HEAD, under a first revision `@` \"Uncommitted changes\" when the working tree is dirty). Read-only.",
  input: Schema.Struct({
    root: Root,
    thread: Thread,
    revset: Schema.optionalKey(RevisionRef).annotate({
      description: 'A jj revset, or git revisions separated by spaces (`origin/main..HEAD`). Defaults to the current view described above.',
    }),
    limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1_000 }))).annotate({
      description: 'Most revisions to list; default 200.',
    }),
    hideEmpty: Schema.optionalKey(Schema.Boolean).annotate({
      description: 'Leave out revisions that change nothing (a parked `wip`), except the current one and those a bookmark names; default false.',
    }),
  }),
  output: Schema.Struct({
    ...Located,
    /** The revset or revision range that was read. */
    revset: Schema.String,
    revisions: Schema.Array(VcsRevision),
    /** More revisions matched than `limit` listed. */
    truncated: Schema.Boolean,
    landmarks: Schema.Array(VcsLandmark),
    checkout: VcsCheckout,
  }),
  error: VcsError,
})

export const VcsFileChange = Schema.Struct({
  path: Schema.String,
  status: Schema.Literals(['added', 'modified', 'deleted', 'renamed', 'copied']),
  /** Lines the revision added and removed in this file; null when the revision's patch was too large to count. */
  additions: Schema.NullOr(Schema.Int),
  deletions: Schema.NullOr(Schema.Int),
})
export type VcsFileChange = typeof VcsFileChange.Type

export const vcsShow = defineOperation({
  id: 'vcs.show',
  kind: 'query',
  description:
    "One revision of a jj or git repository: its whole description and the files it changed, with each file's status and its added and removed line counts. Read-only.",
  input: Schema.Struct({ root: Root, thread: Thread, revision: RevisionRef }),
  output: Schema.Struct({ ...Located, changeId: Schema.String, commitId: Schema.String, description: Schema.String, files: Schema.Array(VcsFileChange) }),
  error: VcsError,
})

const WriteOutput = Schema.Struct({
  ...Located,
  /** What the command printed, trimmed: jj and git report fetches, pushes and undos on stderr. */
  output: Schema.String,
})

export const vcsFetch = defineOperation({
  id: 'vcs.fetch',
  kind: 'mutation',
  description: `Fetches a jj or git repository's remotes (\`jj git fetch\`, \`git fetch\`): remote bookmarks and branches move, local work is untouched. ${mutates}`,
  input: Schema.Struct({
    root: Root,
    thread: Thread,
    remote: Schema.optionalKey(Schema.Trimmed.check(Schema.isNonEmpty(), Schema.isPattern(/^[^-]/))).annotate({
      description: 'One remote to fetch; default the system’s own default (jj: `git.fetch`, git: the upstream or origin).',
    }),
  }),
  output: WriteOutput,
  error: VcsError,
})

export const vcsPush = defineOperation({
  id: 'vcs.push',
  kind: 'mutation',
  description: `Pushes to a remote (\`jj git push\`, \`git push\`): without \`bookmark\`, jj pushes the tracked bookmarks that moved and git pushes the current branch to its upstream. Never forced. Requires \`confirm: true\`. ${mutates}`,
  input: Schema.Struct({
    root: Root,
    thread: Thread,
    bookmark: Schema.optionalKey(Schema.Trimmed.check(Schema.isNonEmpty(), Schema.isPattern(/^[^-]/))).annotate({
      description: 'One bookmark (jj) or branch (git) to push.',
    }),
    confirm: Schema.Literal(true).annotate({ description: 'Must be true: everyone with access to the remote sees what is pushed.' }),
  }),
  output: WriteOutput,
  error: VcsError,
})

export const vcsUndo = defineOperation({
  id: 'vcs.undo',
  kind: 'mutation',
  description: `Undoes the last jj operation (\`jj undo\`); \`jj redo\` or the operation log brings it back. Git has no operation log, so a git repository refuses. ${mutates}`,
  input: Schema.Struct({ root: Root, thread: Thread }),
  output: WriteOutput,
  error: VcsError,
})

/** DSH's lazy patch: one revision's unified diff, or one file's, read when a person opens it. */
export const vcsDiff = defineOperation({
  id: 'vcs.diff',
  kind: 'query',
  description:
    'The unified (git-format) patch of one revision of a jj or git repository, or of one file of it (`path`, relative to the root). Bounded: `truncated` says the patch was cut at its first 512 KB. Read-only.',
  input: Schema.Struct({
    root: Root,
    thread: Thread,
    revision: RevisionRef,
    path: Schema.optionalKey(Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(4_096))).annotate({
      description: 'One file, relative to the repository root.',
    }),
  }),
  output: Schema.Struct({ ...Located, patch: Schema.String, truncated: Schema.Boolean }),
  error: VcsError,
})

/** A name a bookmark or a tag takes: what jj accepts, never a flag. */
const RefName = Schema.Trimmed.check(Schema.isNonEmpty(), Schema.isMaxLength(200), Schema.isPattern(/^[^-\s][^\s]*$/)).annotate({
  description: 'A bookmark or tag name, such as `main` or `v1.2`.',
})

const OneRevision = Schema.Struct({ root: Root, thread: Thread, revision: RevisionRef })

/** DSH's Describe…: a revision's whole description, replaced. */
export const vcsDescribe = defineOperation({
  id: 'vcs.describe',
  kind: 'mutation',
  description: `Replaces the description of one jj revision (\`jj describe\`); \`vcs.undo\` reverts it. ${mutates}`,
  input: Schema.Struct({
    root: Root,
    thread: Thread,
    revision: RevisionRef,
    message: Schema.String.check(Schema.isMaxLength(20_000)).annotate({ description: 'The whole new description; an empty one clears it.' }),
  }),
  output: WriteOutput,
  error: VcsError,
})

/** DSH's Edit this change: the working copy moves onto the revision itself. */
export const vcsEdit = defineOperation({
  id: 'vcs.edit',
  kind: 'mutation',
  description: `Makes one jj revision the working copy, so file edits amend it (\`jj edit\`); \`vcs.undo\` moves back. ${mutates}`,
  input: OneRevision,
  output: WriteOutput,
  error: VcsError,
})

/** DSH's New change here: an empty child the working copy moves to. */
export const vcsNew = defineOperation({
  id: 'vcs.new',
  kind: 'mutation',
  description: `Starts an empty jj revision on top of one revision and moves the working copy to it (\`jj new\`). ${mutates}`,
  input: OneRevision,
  output: WriteOutput,
  error: VcsError,
})

/** DSH's Duplicate: a copy of the revision beside it, on the same parents. */
export const vcsDuplicate = defineOperation({
  id: 'vcs.duplicate',
  kind: 'mutation',
  description: `Copies one jj revision onto the same parents (\`jj duplicate\`); the original stays. ${mutates}`,
  input: OneRevision,
  output: WriteOutput,
  error: VcsError,
})

/** DSH's Revert onto @: a new revision that undoes this one's changes, on top of the working copy. */
export const vcsRevert = defineOperation({
  id: 'vcs.revert',
  kind: 'mutation',
  description: `Adds a revision that undoes one revision's changes, on top of the working copy (\`jj revert -o @\`; git: \`git revert --no-edit\`, a commit on HEAD). ${mutates}`,
  input: OneRevision,
  output: WriteOutput,
  error: VcsError,
})

/** DSH's Rebase branch onto… and a dropped revision: what moves is the revision, it with its descendants, or its whole branch. */
export const vcsRebase = defineOperation({
  id: 'vcs.rebase',
  kind: 'mutation',
  description: `Moves jj revisions onto another (\`jj rebase\`): \`revision\` alone (its children stay on its parent), \`source\` it with its descendants, or \`branch\` every revision of its branch not on the destination. Conflicts stay recorded in the revisions. ${mutates}`,
  input: Schema.Struct({
    root: Root,
    thread: Thread,
    revision: RevisionRef,
    onto: RevisionRef,
    what: Schema.optionalKey(Schema.Literals(['revision', 'source', 'branch'])).annotate({ description: 'What moves; default `source`.' }),
  }),
  output: WriteOutput,
  error: VcsError,
})

/** DSH's Set bookmark… and a dropped bookmark: creates the bookmark or moves it, backwards and sideways too. */
export const vcsBookmarkSet = defineOperation({
  id: 'vcs.bookmark.set',
  kind: 'mutation',
  description: `Creates a bookmark (jj) or branch (git) on one revision or moves it there, also backwards or sideways (\`jj bookmark set --allow-backwards\`, \`git branch --force\`). ${mutates}`,
  input: Schema.Struct({ root: Root, thread: Thread, name: RefName, revision: RevisionRef }),
  output: WriteOutput,
  error: VcsError,
})

/** A dropped tag: creates the tag or moves it (`jj tag set --allow-move`). */
export const vcsTagSet = defineOperation({
  id: 'vcs.tag.set',
  kind: 'mutation',
  description: `Creates a tag on one revision or moves it there (\`jj tag set --allow-move\`, \`git tag --force\`). ${mutates}`,
  input: Schema.Struct({ root: Root, thread: Thread, name: RefName, revision: RevisionRef }),
  output: WriteOutput,
  error: VcsError,
})

/** DSH's Abandon…: the revision leaves the history, its children move onto its parent. */
export const vcsAbandon = defineOperation({
  id: 'vcs.abandon',
  kind: 'mutation',
  description: `Abandons one jj revision: it leaves the history and its children move onto its parent (\`jj abandon\`); \`vcs.undo\` brings it back. Requires \`confirm: true\`. ${mutates}`,
  input: Schema.Struct({
    root: Root,
    thread: Thread,
    revision: RevisionRef,
    confirm: Schema.Literal(true).annotate({ description: 'Required: abandoning rewrites the history.' }),
  }),
  output: WriteOutput,
  error: VcsError,
})

export const vcsOperations = [
  vcsLog,
  vcsShow,
  vcsDiff,
  vcsFetch,
  vcsPush,
  vcsUndo,
  vcsDescribe,
  vcsEdit,
  vcsNew,
  vcsDuplicate,
  vcsRevert,
  vcsRebase,
  vcsBookmarkSet,
  vcsTagSet,
  vcsAbandon,
] as const
