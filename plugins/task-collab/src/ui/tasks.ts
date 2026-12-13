import { Command, Component, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { css } from '@notrecode/design/css'
import { IslandEvents, type IslandModule } from '@notrecode/web-plugin'
import { KernelClient } from '@notrecode/web-plugin/client'
import { describeError } from '@notrecode/web-plugin/errors'
import { panelClasses, PanelParts } from '@notrecode/web-plugin/panel'
import { Effect, Schema } from 'effect'
import { Task, TaskDetail, tasksGet, tasksList } from '../contracts.ts'

/**
 * The Tasks panel: backlog items published for other installations (`tasks.list`), and one task's contributions and
 * verifications with their receipt checks (`tasks.get`), read when its row opens. It only reads; claiming, contributing
 * and verifying stay operations an agent or the CLI runs.
 */

export const TasksMessage = UiSchema.TaggedEnum({
  Loaded: { tasks: Schema.Array(Task) },
  Failed: { message: Schema.String },
  Retried: {},
  Toggled: { task: Schema.String },
  /** `task` names the request it settles, so a stale answer leaves the row opened since alone. */
  LoadedDetail: { task: Schema.String, detail: TaskDetail },
  DetailFailed: { task: Schema.String, message: Schema.String },
})

export class LoadTasks extends Command.Service<LoadTasks>()('task-collab-island/LoadTasks', {
  args: {},
  success: TasksMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return () =>
        client.invoke(tasksList, {}).pipe(
          Effect.match({
            onSuccess: tasks => TasksMessage.Loaded({ tasks }),
            onFailure: error => TasksMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

export class LoadTask extends Command.Service<LoadTask>()('task-collab-island/LoadTask', {
  args: { task: Schema.String },
  success: TasksMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return ({ task }: { readonly task: string }) =>
        client.invoke(tasksGet, { task }).pipe(
          Effect.match({
            onSuccess: detail => TasksMessage.LoadedDetail({ task, detail }),
            onFailure: error => TasksMessage.DetailFailed({ task, message: describeError(error) }),
          }),
        )
    }),
  )
}

const styles = {
  toggle: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 0.5,
    boxSizing: 'border-box',
    width: '100%',
    minHeight: '44px',
    padding: 0,
    borderWidth: 0,
    backgroundColor: 'transparent',
    color: 'inherit',
    font: 'inherit',
    textAlign: 'start',
    cursor: 'pointer',
  }),
  receipts: css.class({ margin: 0, paddingLeft: 2, color: 'fg-muted', fontSize: 'sm', overflowWrap: 'anywhere' }),
}

const TasksModel = Schema.Struct({
  /** `null` until the first read settles: a first read never claims "none published". */
  tasks: Schema.NullOr(Schema.Array(Task)),
  error: Schema.String,
  /** The task whose contributions the panel shows or reads; `''` when none. */
  open: Schema.String,
  detail: Schema.NullOr(TaskDetail),
  detailLoading: Schema.Boolean,
  detailError: Schema.String,
})

type TasksModel = typeof TasksModel.Type

const TasksDef = Html.component({ name: 'Tasks', model: TasksModel, message: TasksMessage, events: IslandEvents })

const stateChip = (state: Task['state']): string => {
  if (state === 'completed') return panelClasses.chipSuccess
  if (state === 'verifying') return panelClasses.chipAccent
  if (state === 'cancelled') return panelClasses.chipDanger
  return panelClasses.chip
}

const detailView = TasksDef.fragment((h, model: TasksModel, task: string) => {
  if (model.detailLoading) return PanelParts.loading(h, { label: 'Reading the contributions', rows: 2, marker: 'data-task-detail-loading' })
  if (model.detailError !== '') return PanelParts.error(h, { message: model.detailError })
  const detail = model.detail
  if (detail === null) return []
  const lines = [
    ...detail.contributions.map(row => `${row.participant.id}: ${row.summary} (${row.receipt.verified ? 'signed' : 'signature invalid'})`),
    ...detail.verifications.map(row => `Verification ${row.attempt}: ${row.passed ? 'passed' : 'failed'}`),
  ]
  if (lines.length === 0) return h.p.attr('data-task-detail', task).class(panelClasses.note).children('No contribution yet.')
  return h.ul
    .attr('data-task-detail', task)
    .class(styles.receipts)
    .children(...lines.map((line, index) => h.li.key(String(index)).children(line)))
})

const rowView = TasksDef.fragment((h, model: TasksModel, task: Task) =>
  h.li
    .key(task.id)
    .attr('data-task', task.id)
    .class(panelClasses.row)
    .children(
      h.button
        .attr('type', 'button')
        .attr('aria-expanded', String(model.open === task.id))
        .class(styles.toggle)
        .on('click', TasksMessage.Toggled({ task: task.id }))
        .children(
          h.span.class(panelClasses.rowTitle).children(task.title),
          h.span
            .class(panelClasses.rowMeta)
            .children(
              h.span.attr('data-task-state', task.state).class(stateChip(task.state)).children(task.state),
              ` b:${task.id} · ${task.activeContributors}/${task.maxContributors} contributors · ${task.contributions} contributions`,
              task.lastVerification === null ? '' : ` · verification ${task.lastVerification}`,
            ),
        ),
      model.open === task.id ? detailView(h, model, task.id) : [],
    ),
)

const body = TasksDef.fragment((h, model: TasksModel) => {
  if (model.error !== '')
    return PanelParts.error(h, {
      message: model.error,
      id: 'tasks-error',
      recovery: 'Retry; if it fails again, check that task-collab is on in notre plugins list.',
      action: { label: 'Retry', onPress: TasksMessage.Retried() },
    })
  if (model.tasks === null) return PanelParts.loading(h, { label: 'Reading the published tasks', marker: 'data-tasks-loading' })
  if (model.tasks.length === 0) return PanelParts.empty(h, { title: 'No tasks published.', marker: 'data-tasks-empty' })
  return h.ul
    .attr('data-task-list', '')
    .attr('aria-live', 'polite')
    .class(panelClasses.list)
    .children(...model.tasks.map(task => rowView(h, model, task)))
})

export const TasksNoDeps = TasksDef.make({
  init: $ => $.set({ tasks: null, error: '', open: '', detail: null, detailLoading: false, detailError: '' }).run(LoadTasks.make()),
  update: {
    Loaded: ($, { tasks }) => $.evolve({ tasks, error: '' }),
    Failed: ($, { message }) => $.evolve({ error: message }),
    Retried: $ => $.evolve({ tasks: null, error: '' }).run(LoadTasks.make()),
    Toggled: ($, { task }) =>
      task === $.model.open
        ? $.evolve({ open: '', detail: null, detailLoading: false, detailError: '' })
        : $.evolve({ open: task, detail: null, detailLoading: true, detailError: '' }).run(LoadTask.make({ task })),
    LoadedDetail: ($, { task, detail }) => (task === $.model.open ? $.evolve({ detail, detailLoading: false }) : $.evolve({})),
    DetailFailed: ($, { task, message }) => (task === $.model.open ? $.evolve({ detailLoading: false, detailError: message }) : $.evolve({})),
  },
  view: (h, model) =>
    h.section
      .attr('data-tasks-panel', '')
      .attr('data-panel-page', '')
      .class(panelClasses.pageLane)
      .children(
        PanelParts.header(h, {
          title: 'Tasks',
          count: model.tasks === null ? undefined : model.tasks.length,
          subtitle: 'Backlog items published for other installations to contribute to.',
        }),
        body(h, model),
      ),
})

export const TasksEvents = IslandEvents

export const Tasks = TasksNoDeps.pipe(Component.provide([LoadTasks.layer, LoadTask.layer], { local: true }))

export default { component: Tasks, events: TasksEvents } satisfies IslandModule
