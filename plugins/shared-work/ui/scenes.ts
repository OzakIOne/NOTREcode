import { defineScenes } from '@notrecode/ui-scenes/contracts'
import type { SharedRole } from '../src/contracts.ts'

/**
 * The Shared page's scenes (`plugins/shared-work/src/ui/shared.ts`, Workstreams › Shared): a kept connection that does not
 * answer, joined with nothing shared, and a shared list in its four row states — free with Take, held with
 * the time its claim has left, handed in with its pull request, and done — on a desktop and a phone. A scene answers
 * `sharedWork.list` with what the service sends, so the `.effect` test, the viewer and the screenshots draw the same rows.
 * The clock is fixed: `now` is the list's own. Not joined yet (the invite field) is a typed failure a fixture cannot send:
 * `shared-page.effect.test.ts` draws it, and the scratch app's pictures show it.
 *
 * A maintainer's page carries two sections below its list (Choose tasks, then Invite a contributor), and a camera sees
 * 800 px of it: the desktop scene holds three rows and one task to pick, so the whole page — the sections included — is on
 * its first screen. The phone scene keeps every row state, because a phone's picture is the island's whole box. The
 * invitation itself is drawn once a person presses Invite, which is a press this viewer cannot make: the picture frames
 * the section, and `shared-page.effect.test.ts` draws the masked link that follows the press.
 */

const hour = 3_600_000
const now = 1_766_000_000_000

const row = (id: string, title: string, text: string) => ({ id, title, text, done: false, claim: null, pullRequest: null, canTake: true, avatarInitial: null })

/** Who the pictures are on this installation, and what the page turns its maintainer's verbs on. */
const me = (role: SharedRole) => ({ name: 'sam', role })

/** The one row state a desktop picture shows of each of the four: free with Take, held with its time left, done. */
const free = row('ab12cd34', 'Fix the broken links on the install page', 'Three links point at the old docs host.')
const taken = {
  ...row('pq56rs78', 'Write the plugin guide intro', ''),
  claim: { number: 2, holder: 'sam', state: 'taken' as const, endsAt: now + 50 * hour },
  canTake: false,
  avatarInitial: 'S',
}
const handedIn = {
  ...row('tk90vw12', 'Speed up the search index', ''),
  claim: { number: 1, holder: 'kim', state: 'handed-in' as const, endsAt: now + hour },
  pullRequest: 42,
  canTake: false,
  avatarInitial: 'K',
}
const done = { ...row('xy34za56', 'Rename the settings page', ''), done: true, pullRequest: 37, canTake: false }

const list = {
  _tag: 'List' as const,
  tag: 'shared-list-1',
  version: 3,
  epoch: 'epoch-1',
  now,
  workspace: 'acme-docs',
  // The contributor's list: the chooser is the maintainer's alone, so these pictures show the rows anybody sees.
  me: me('contributor'),
  items: [free, row('ef56ab78', 'Add a phone screenshot to the quick start', 'The quick start shows only the desktop layout.'), taken, handedIn, done],
}

type Listed = typeof list
const nothing: Listed['items'] = []

/** The same list on the maintainer's installation, whose page also picks tasks to share and invites a person. */
const maintained = { ...list, me: me('maintainer') }
/** The maintainer's page on one screen: three rows, one task to pick, then the invitation section, with nothing below the fold. */
const maintainedOnOneScreen = { ...maintained, items: [free, taken, done] }

/** The open tasks the maintainer picks from: a task already on the list is not offered a second time. */
const openTasks = {
  items: [{ id: 'mn12pq34', title: 'Rewrite the install steps' }],
}

const listed = (output: Listed) => [
  { operation: 'sharedWork.list', reply: { ok: true as const, output } },
  { operation: 'sharedWork.openTasks', reply: { ok: true as const, output: openTasks } },
]
const unanswered = [
  {
    operation: 'sharedWork.list',
    reply: { ok: false as const, error: 'The shared work service did not answer. Check that it is running and reachable, then try again.' },
  },
]

export default defineScenes({
  plugin: 'shared-work',
  scenes: [
    {
      id: 'shared-work-error',
      label: 'The kept connection does not answer: the reason, Retry, a new invite link',
      state: 'error',
      viewport: 'desktop',
      fixtures: unanswered,
    },
    {
      id: 'shared-work-nothing',
      label: 'Joined, nothing shared yet',
      state: 'empty',
      viewport: 'desktop',
      fixtures: listed({ ...maintained, items: nothing }),
    },
    { id: 'shared-work-loading', label: 'Reading shared work', state: 'loading', viewport: 'desktop', fixtures: [] },
    {
      id: 'shared-work-populated',
      label: 'Free, held and done, with Choose tasks and Invite a contributor on one screen',
      state: 'populated',
      viewport: 'desktop',
      fixtures: listed(maintainedOnOneScreen),
    },
    {
      id: 'shared-work-phone',
      label: 'The maintainer’s page on a phone: every row state, the chooser and the invitation section',
      state: 'phone',
      viewport: 'phone',
      fixtures: listed(maintained),
    },
    {
      id: 'shared-work-contributor',
      label: 'A contributor’s page: the same rows, and no Choose tasks',
      state: 'populated',
      viewport: 'desktop',
      fixtures: [{ operation: 'sharedWork.list', reply: { ok: true as const, output: list } }],
    },
  ],
})
