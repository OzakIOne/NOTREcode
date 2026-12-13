import { HtmlLocator, HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import type { Task, TaskDetail } from '../src/contracts.ts'
import Island, { LoadTask, LoadTasks, Tasks, TasksMessage, TasksNoDeps } from '../src/ui/tasks.ts'
import { tasksPanel } from '../src/ui-metadata.ts'

/** The Tasks panel is task-collab's own Effect UI island: no frame, no served HTML, typed reads through its operations. */

const task = (id: string): Task => ({
  id,
  title: `Task ${id}`,
  pool: [],
  verification: { _tag: 'Command', command: 'pnpm test' },
  maxContributors: 4,
  doneWhen: 'review',
  state: 'open',
  publishedBy: { id: 'alice', kind: 'person' },
  publishedAt: 0,
  completedAt: null,
  activeContributors: 1,
  contributions: 1,
  lastVerification: null,
})

const detailOf = (id: string): TaskDetail => ({
  task: task(id),
  contributors: [],
  contributions: [
    {
      id: 'c1',
      task: id,
      participant: { id: 'agent:alpha', kind: 'agent' },
      summary: 'did the work',
      ref: null,
      at: 0,
      receipt: {
        id: 'r1',
        task: id,
        kind: 'contribution',
        subject: 'c1',
        participant: { id: 'agent:alpha', kind: 'agent' },
        text: 'did the work',
        at: 0,
        signer: 'installation:1',
        signature: 'sig',
        verified: true,
      },
    },
  ],
  verifications: [],
})

describe('Tasks is the task-collab plugin’s panel', () => {
  it('is a panel kind drawn by the plugin’s island', () => {
    assert.deepInclude(tasksPanel, { plugin: 'task-collab', id: 'task-collab.tasks', multiple: false })
    assert.deepStrictEqual(tasksPanel.source, { _tag: 'Island', module: '@notrecode/task-collab/ui/tasks' })
    assert.strictEqual(Island.component, Tasks)
  })

  // Writing-plugins rule 7: two panels keep their own read, their own failure and their own opened row.
  it.effect('two panels keep their own state: a failed read in one and an opened task in the other stay apart', () =>
    Effect.gen(function* () {
      const first = yield* HtmlScene.make(TasksNoDeps, {})
      const second = yield* HtmlScene.make(TasksNoDeps, {})
      first.resolve(LoadTasks, TasksMessage.Failed({ message: 'boom' }))
      second.resolve(LoadTasks, TasksMessage.Loaded({ tasks: [task('a1')] }))
      first.expect(HtmlLocator.role('alert')).toExist().expect(Locator.attr('data-task', 'a1')).toBeAbsent()
      second.expect(Locator.attr('data-task', 'a1')).toExist().expect(HtmlLocator.role('alert')).toBeAbsent()

      second.click(Locator.inside(Locator.attr('data-task', 'a1'), Locator.tag('button')))
      second.resolve(LoadTask, TasksMessage.LoadedDetail({ task: 'a1', detail: detailOf('a1') }))
      second.expect(Locator.attr('data-task-detail', 'a1')).toExist()
      first.expect(Locator.attr('data-task-detail', 'a1')).toBeAbsent().expect(HtmlLocator.role('alert')).toExist()
    }),
  )

  it.effect('a stale detail answer leaves the row opened since alone', () =>
    Effect.gen(function* () {
      const scene = yield* HtmlScene.make(TasksNoDeps, {})
      scene.resolve(LoadTasks, TasksMessage.Loaded({ tasks: [task('a1'), task('b2')] }))
      scene.click(Locator.inside(Locator.attr('data-task', 'a1'), Locator.tag('button')))
      scene.click(Locator.inside(Locator.attr('data-task', 'b2'), Locator.tag('button')))
      scene.resolve(LoadTask, TasksMessage.LoadedDetail({ task: 'a1', detail: detailOf('a1') }))
      scene.expect(Locator.attr('data-task-detail', 'a1')).toBeAbsent().expect(Locator.attr('data-task-detail-loading', '')).toExist()
    }),
  )
})
