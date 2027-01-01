import { defineScenes } from '@notrecode/ui-scenes/contracts'
import type { SharedRole } from '../src/contracts.ts'

/**
 * The Shared page's scenes (`plugins/shared-work/src/ui/shared.ts`, Workstreams › Shared): a kept connection that does not
 * answer, joined with nothing shared, and a shared list in its four row states — free with Take, held with
 * the time its claim has left, handed in with its pull request, and done — on a desktop and a phone. A scene answers
 * `sharedWork.list` with what the service sends, so the `.effect` test, the viewer and the screenshots draw the same rows.
 * The clock is fixed: `now` is the list's own. Not joined yet (the invite field) is a typed failure a fixture cannot send:
 * `shared-page.effect.test.ts` draws it, and the scratch app's pictures show it.
 */

const hour = 3_600_000
const now = 1_766_000_000_000

const row = (id: string, title: string, text: string) => ({ id, title, text, done: false, claim: null, pullRequest: null, canTake: true, avatarInitial: null })

/** Who the pictures are on this installation, and what the page turns its maintainer's verbs on. */
const me = (role: SharedRole) => ({ name: 'sam', role })

const list = {
  _tag: 'List' as const,
  tag: 'shared-list-1',
  version: 3,
  epoch: 'epoch-1',
  now,
  workspace: 'acme-docs',
  // The contributor's list: the chooser is the maintainer's alone, so these pictures show the rows anybody sees.
  me: me('contributor'),
  items: [
    row('ab12cd34', 'Fix the broken links on the install page', 'Three links point at the old docs host.'),
    row('ef56ab78', 'Add a phone screenshot to the quick start', 'The quick start shows only the desktop layout.'),
    {
      ...row('pq56rs78', 'Write the plugin guide intro', ''),
      claim: { number: 2, holder: 'sam', state: 'taken', endsAt: now + 50 * hour },
      canTake: false,
      avatarInitial: 'S',
    },
    {
      ...row('tk90vw12', 'Speed up the search index', ''),
      claim: { number: 1, holder: 'kim', state: 'handed-in', endsAt: now + hour },
      pullRequest: 42,
      canTake: false,
      avatarInitial: 'K',
    },
    { ...row('xy34za56', 'Rename the settings page', ''), done: true, pullRequest: 37, canTake: false },
  ],
}

type Listed = typeof list
const nothing: Listed['items'] = []

/** The same list on the maintainer's installation, whose page also picks tasks to share and invites a person. */
const maintained = { ...list, me: me('maintainer') }

/** The open tasks the maintainer picks from: a task already on the list is not offered a second time. */
const openTasks = {
  items: [
    { id: 'mn12pq34', title: 'Rewrite the install steps' },
    { id: 'rs34tv56', title: 'Add a search box to the docs' },
  ],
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
      label: 'Free, held, handed in and done, and Choose tasks on a maintainer’s page',
      state: 'populated',
      viewport: 'desktop',
      fixtures: listed(maintained),
    },
    { id: 'shared-work-phone', label: 'The shared list on a phone', state: 'phone', viewport: 'phone', fixtures: listed(maintained) },
    {
      id: 'shared-work-contributor',
      label: 'A contributor’s page: the same rows, and no Choose tasks',
      state: 'populated',
      viewport: 'desktop',
      fixtures: [{ operation: 'sharedWork.list', reply: { ok: true as const, output: list } }],
    },
  ],
})
