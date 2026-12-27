import { type ScreenRow, type ScreenSpec, ScreenSpecs } from '@notrecode/cli-plugin/tui'
import { Schema } from 'effect'
import { PullRequestSummary } from '../pull-request-contracts.ts'

/**
 * The Pull requests screen: the pull requests GitHub holds for the open thread's workspace, from
 * `thread.pullRequest.list` — number, title, state, the branch it goes from and the forge it lives on. Enter on a row
 * reads that branch again through the same operation and shows the URL to open; `o` publishes the workspace's bookmark
 * as a new pull request, armed on the first press and run on the second, because opening one is visible to everyone with
 * repository access.
 *
 * The second read is `threads.get`: the keys act on a thread (`thread.pullRequest.list` takes one, and
 * `thread.pullRequest.open` takes one and a title), and the operation's own output names only the pull requests — the
 * thread's title is the pull request's title, so opening one asks nothing the reader has to retype.
 *
 * Every refusal is the operation's own, and it names one next step: an installation with no token reference reads
 * `workspace.pullRequests.github.secret` and the `notre config set` that turns publishing on, a workspace with no GitHub origin
 * names the `git remote add origin` it needs, and an empty list says which key opens the first pull request.
 */

/** `thread.pullRequest.list` as it answers: every pull request of the thread workspace repository. */
const Listed = Schema.Struct({ pullRequests: Schema.Array(PullRequestSummary) })

/** `threads.get`, reduced to what a key reads: the thread it acts on and the title a new pull request takes. */
const Thread = Schema.Struct({ id: Schema.String, title: Schema.String })

/** What a row's keys read. `number` 0 is the row a workspace with no pull request lists, which names no branch. */
const RowKey = Schema.Struct({
  thread: Schema.String,
  threadTitle: Schema.String,
  number: Schema.Int,
  head: Schema.String,
  base: Schema.String,
})

const keyOf = (row: ScreenRow) => ScreenSpecs.decode(RowKey, row.data)

/** The forge every pull request here lives on: the only implementation `thread.pullRequest.*` has today. */
const forge = 'github'

/** What opens the first pull request, in the words of the key, the forge and the branch it publishes. */
const nothingYet = 'o opens one on github from the bookmark'

const pullRequestRow = (pullRequest: Schema.Schema.Type<typeof PullRequestSummary>, thread: { readonly id: string; readonly title: string }): ScreenRow => ({
  key: `#${pullRequest.number}`,
  label: `#${pullRequest.number} ${pullRequest.state} · ${pullRequest.title}`,
  detail: `${pullRequest.head} → ${pullRequest.base} · ${forge} · ⏎ shows its URL`,
  data: { thread: thread.id, threadTitle: thread.title, number: pullRequest.number, head: pullRequest.head, base: pullRequest.base },
})

/** One row per pull request, or the one row that names what opens the first. */
const rows = (output: Schema.Json, also?: Schema.Json): ReadonlyArray<ScreenRow> => {
  const { pullRequests } = ScreenSpecs.decode(Listed, output)
  const thread = also === undefined ? { id: '', title: '' } : ScreenSpecs.decode(Thread, also)
  // A screen reloaded after its thread was closed reads no thread: the rows then act on nothing and say so.
  if (pullRequests.length === 0)
    return [
      {
        key: 'no-pull-request',
        label: '○ no pull request yet',
        detail: nothingYet,
        data: { thread: thread.id, threadTitle: thread.title, number: 0, head: '', base: '' },
      },
    ]
  return pullRequests.map(pullRequest => pullRequestRow(pullRequest, thread))
}

/** The URL of the branch a row names, read again through the list, and what to do with it. */
const urlText = (output: Schema.Json): string => {
  const { pullRequests } = ScreenSpecs.decode(Listed, output)
  if (pullRequests.length === 0) return 'no pull request for this branch any more · o opens one for the workspace bookmark'
  return pullRequests
    .map(pullRequest =>
      [
        `#${pullRequest.number} ${pullRequest.state} · ${pullRequest.title}`,
        pullRequest.url,
        `${pullRequest.head} → ${pullRequest.base} · c copies the URL`,
      ].join('\n'),
    )
    .join('\n\n')
}

/** The pull request that was just published: what it is, where, and who can see it. */
const openedText = (output: Schema.Json): string => {
  const pullRequest = ScreenSpecs.decode(PullRequestSummary, output)
  return [
    `#${pullRequest.number} ${pullRequest.state} · ${pullRequest.title}`,
    pullRequest.url,
    `${pullRequest.head} → ${pullRequest.base} · everyone with repository access sees it now`,
    'more commits on the branch land in it: this opens a second pull request only for another branch',
  ].join('\n')
}

/** What Enter reads: the branch of the picked row, or why there is nothing to show. */
const showInput = (row: ScreenRow): Schema.Json => {
  const key = keyOf(row)
  if (key.number === 0) throw new Error('no pull request to show yet: o opens the first one for this workspace bookmark')
  return { thread: key.thread, head: key.head, state: 'all' }
}

/** What `o` sends, or why this row cannot open one: a refusal reads as the next step, never as a dead end. */
const openInput = (row: ScreenRow): Schema.Json => {
  const key = keyOf(row)
  if (key.thread === '') throw new Error('open a thread first: `/pr` publishes the workspace of the thread you are reading')
  return { thread: key.thread, title: key.threadTitle === '' ? `Pull request for ${key.thread}` : key.threadTitle, confirm: true }
}

/** The thread's pull requests on its forge, and the two things a person does with one. */
const pullRequestsScreen: ScreenSpec = {
  id: 'pull-requests',
  title: 'Pull requests',
  slash: 'pr',
  load: { operation: 'thread.pullRequest.list', input: context => ({ thread: context.thread ?? '', state: 'all' }) },
  also: { operation: 'threads.get', input: context => ({ thread: context.thread ?? '' }) },
  rows,
  actions: [
    {
      key: 'return',
      label: 'Show the URL',
      operation: 'thread.pullRequest.list',
      input: showInput,
      confirm: false,
      after: 'result',
      format: urlText,
    },
    {
      key: 'o',
      label: 'Open a pull request',
      operation: 'thread.pullRequest.open',
      input: openInput,
      confirm: true,
      after: 'result',
      format: openedText,
    },
  ],
}

export default pullRequestsScreen
