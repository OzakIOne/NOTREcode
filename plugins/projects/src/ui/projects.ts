import { Command, Component, Subscription, UiSchema } from '@effect/ui'
import { Html, HtmlCommand } from '@effect/ui/html'
import { folderPicker } from '@notrecode/web-plugin/folder-picker'
import { IslandEvents, IslandInstance, type IslandModule, IslandParams } from '@notrecode/web-plugin'
import { KernelClient } from '@notrecode/web-plugin/client'
import { changeEvents } from '@notrecode/web-plugin/change-signals'
import { LiveRead } from '@notrecode/web-plugin/live-read'
import { PanelUrl } from '@notrecode/web-plugin/url-state'
import { KnownProject, projectsList } from '@notrecode/threads/projects'
import { Clock, Effect, Option, Schema, Stream } from 'effect'
import { PartValue, type UnknownPart, UnknownPartValue } from '../contracts.ts'
import { projectsListView } from './list.ts'
import { ListSummaryParts, isPartName, nameOfPath, readSummaryRows, summaryChanges, tabRef, unknownFromError } from './shared.ts'
import { projectsPageView } from './page.ts'
import { styles } from './styles.ts'

/**
 * The Projects panel (`projects` panel kind): with no `project` param it lists every known project, needs-you-first;
 * with one it is that project's page whose tabs come from the plugin slot `project.tabs`. The selected project and tab
 * live in the panel's URL (`p.projects.<panel>.project`, `.tab`), so a link opens the same page and tab, and two panels
 * keep their own. Each summary part is one live `projects.summary` read; a whole list longer than 50 is split into
 * calls of 50. A part that fails keeps what it last showed.
 */

export const ProjectsMessage = UiSchema.TaggedEnum({
  Opened: { project: Schema.String, tab: Schema.String, scope: Schema.String },
  UrlRead: { project: Schema.String, tab: Schema.String },
  UrlChanged: { project: Schema.String, tab: Schema.String },
  LoadedProjects: { projects: Schema.Array(KnownProject), now: Schema.Number },
  ProjectsFailed: { message: Schema.String, hint: Schema.String },
  LoadedPart: { part: Schema.String, rows: Schema.Array(Schema.Struct({ project: Schema.String, value: PartValue })), now: Schema.Number },
  PartFailed: { part: Schema.String, projects: Schema.Array(Schema.String), value: UnknownPartValue },
  OpenProject: { project: Schema.String },
  Back: {},
  ChoseTab: { tab: Schema.String, focus: Schema.optionalKey(Schema.Boolean) },
  ToggledActions: { open: Schema.Boolean },
  PickedAction: { action: Schema.String },
  ClosedImage: {},
  ImageChosen: { path: Schema.String, image: Schema.NullOr(Schema.String) },
  AddedProject: { path: Schema.String },
  OpenedPicker: {},
  SectionAsked: { event: IslandEvents },
})

/** The panel's shareable state: the project it shows (`''` for the list) and its selected tab. */
export const projectsUrl = PanelUrl.make({
  plugin: 'projects',
  fields: { project: Schema.String, tab: Schema.String },
  defaults: { project: '', tab: '' },
})

const ProjectProblem = Schema.Struct({ message: Schema.String, hint: Schema.String })

const ProjectsModel = Schema.Struct({
  project: Schema.String,
  tab: Schema.String,
  scope: Schema.String,
  projects: Schema.Array(KnownProject),
  projectsLoaded: Schema.Boolean,
  projectsProblem: Schema.NullOr(ProjectProblem),
  threads: Schema.Record(Schema.String, PartValue),
  reviews: Schema.Record(Schema.String, PartValue),
  pullRequests: Schema.Record(Schema.String, PartValue),
  history: Schema.Record(Schema.String, PartValue),
  now: Schema.Number,
  actionsOpen: Schema.Boolean,
  imageOpen: Schema.Boolean,
  reload: Schema.Number,
})
type ProjectsModel = typeof ProjectsModel.Type

/** The panel's own params (`project`, `tab`) and its instance scope (unique control ids per panel). */
export class ReadPanel extends Command.Service<ReadPanel>()('projects-island/ReadPanel', {
  args: {},
  success: ProjectsMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const params = yield* IslandParams
      const instance = yield* Effect.serviceOption(IslandInstance)
      const scope = Option.match(instance, {
        onNone: () => '',
        onSome: found => found.id.replace(/[^\w-]/gu, '-'),
      })

      return () => Effect.succeed(ProjectsMessage.Opened({ project: params['project'] ?? '', tab: params['tab'] ?? '', scope }))
    }),
  )
}

const OpenAddPicker = Command.make('projects/OpenAddPicker', { args: {} }, () =>
  Effect.sync(() => {
    folderPicker.open('projects-add')
    return Component.noop
  }),
)

const mergeRows = (current: Readonly<Record<string, PartValue>>, rows: ReadonlyArray<{ readonly project: string; readonly value: PartValue }>) => {
  const next = { ...current }
  for (const row of rows) next[row.project] = row.value
  return next
}

const keepLastKnown = (current: Readonly<Record<string, PartValue>>, projects: ReadonlyArray<string>, value: UnknownPart) => {
  const next = { ...current }
  for (const project of projects) {
    const existing = next[project]
    if (existing === undefined || existing._tag === 'Unknown') next[project] = value
  }
  return next
}

const ProjectsDef = Html.component({ name: 'Projects', model: ProjectsModel, message: ProjectsMessage, events: IslandEvents })

export const ProjectsNoDeps = ProjectsDef.make({
  init: $ =>
    $.set({
      project: '',
      tab: '',
      scope: '',
      projects: [],
      projectsLoaded: false,
      projectsProblem: null,
      threads: {},
      reviews: {},
      pullRequests: {},
      history: {},
      now: 0,
      actionsOpen: false,
      imageOpen: false,
      reload: 0,
    }).run(ReadPanel.make({})),
  update: {
    Opened: ($, { project, tab, scope }) =>
      $.evolve({ project, tab, scope }).run(projectsUrl.load(values => ProjectsMessage.UrlRead({ project: values.project, tab: values.tab }))),
    UrlRead: ($, { project, tab }) =>
      $.evolve({
        project: $.model.project === '' ? project : $.model.project,
        tab: $.model.tab === '' ? tab : $.model.tab,
      }),
    UrlChanged: ($, { project, tab }) => $.evolve({ project, tab, actionsOpen: false, imageOpen: false }),
    LoadedProjects: ($, { projects, now }) => $.evolve({ projects, projectsLoaded: true, now, projectsProblem: null }),
    ProjectsFailed: ($, { message, hint }) => $.evolve({ projectsProblem: { message, hint } }),
    LoadedPart: ($, { part, rows, now }) => {
      if (!isPartName(part)) return $
      if (part === 'threads') return $.evolve({ threads: mergeRows($.model.threads, rows), now })
      if (part === 'reviews') return $.evolve({ reviews: mergeRows($.model.reviews, rows), now })
      if (part === 'pullRequests') return $.evolve({ pullRequests: mergeRows($.model.pullRequests, rows), now })
      if (part === 'history') return $.evolve({ history: mergeRows($.model.history, rows), now })
      return $
    },
    PartFailed: ($, { part, projects, value }) => {
      if (!isPartName(part)) return $
      if (part === 'threads') return $.evolve({ threads: keepLastKnown($.model.threads, projects, value) })
      if (part === 'reviews') return $.evolve({ reviews: keepLastKnown($.model.reviews, projects, value) })
      if (part === 'pullRequests') return $.evolve({ pullRequests: keepLastKnown($.model.pullRequests, projects, value) })
      if (part === 'history') return $.evolve({ history: keepLastKnown($.model.history, projects, value) })
      return $
    },
    OpenProject: ($, { project }) =>
      $.evolve({ project, tab: '', actionsOpen: false, imageOpen: false })
        .run(projectsUrl.save({ project, tab: '' }, 'push'))
        .emit(IslandEvents.PanelMoved({ params: { project, tab: '' } })),
    Back: $ =>
      $.evolve({ project: '', tab: '', actionsOpen: false, imageOpen: false })
        .run(projectsUrl.save({ project: '', tab: '' }, 'push'))
        .emit(IslandEvents.PanelMoved({ params: { project: '', tab: '' } })),
    ChoseTab: ($, { tab, focus }) => {
      const step = $.evolve({ tab, actionsOpen: false })
        .run(projectsUrl.save({ tab }, 'replace'))
        .emit(IslandEvents.PanelMoved({ params: { tab } }))
      return focus === true ? step.run(HtmlCommand.Focus.make({ ref: tabRef($.model.scope, tab) }).pipe(Command.asNoop)) : step
    },
    ToggledActions: ($, { open }) => $.evolve({ actionsOpen: open }),
    PickedAction: ($, { action }) => {
      if (action === 'change-image') return $.evolve({ actionsOpen: false, imageOpen: true })
      if (action === 'remove-image')
        return $.evolve({ actionsOpen: false }).emit(
          IslandEvents.RunCommand({ command: 'threads.project.image', input: { path: $.model.project, image: null } }),
        )
      return $.evolve({ actionsOpen: false })
    },
    ClosedImage: $ => $.evolve({ imageOpen: false }),
    ImageChosen: ($, { path, image }) =>
      $.evolve({ imageOpen: false }).emit(IslandEvents.RunCommand({ command: 'threads.project.image', input: { path, image } })),
    AddedProject: $ => $.evolve({ reload: $.model.reload + 1 }),
    OpenedPicker: $ => $.run(OpenAddPicker.make({})),
    SectionAsked: ($, { event }) => $.emit(event),
  },
  subscriptions: $ => {
    const projects = $.model.projects.map(each => each.path)
    const url = Subscription.make(
      'projects-url',
      projectsUrl.changes.pipe(Stream.map(values => ProjectsMessage.UrlChanged({ project: values.project, tab: values.tab }))),
    )
    const list = Subscription.make('projects-list', $.model.reload, () =>
      LiveRead.follow({
        changes: changeEvents({ watch: ['threads.watch'], reloads: true }),
        read: KernelClient.use(client =>
          client
            .invoke(projectsList, {})
            .pipe(Effect.flatMap(listed => Effect.map(Clock.currentTimeMillis, now => ProjectsMessage.LoadedProjects({ projects: listed.projects, now })))),
        ),
        failed: error => {
          const value = unknownFromError(error)
          return ProjectsMessage.ProjectsFailed({ message: value.message, hint: value.hint })
        },
      }),
    )
    if ($.model.project !== '' || projects.length === 0) return [url, list]
    const summaries = ListSummaryParts.map(part =>
      Subscription.make('projects-summary', [part, ...projects], () =>
        LiveRead.follow({
          changes: summaryChanges(part),
          read: KernelClient.use(client => readSummaryRows(client, part, projects)).pipe(
            Effect.map(({ rows, now }) => ProjectsMessage.LoadedPart({ part, rows, now })),
          ),
          failed: error => ProjectsMessage.PartFailed({ part, projects, value: unknownFromError(error) }),
        }),
      ),
    )
    return [url, list, ...summaries]
  },
  view: (h, model) => {
    if (model.project === '')
      return h.div.class(styles.root).children(
        projectsListView(h, {
          model: {
            projects: model.projects,
            projectsLoaded: model.projectsLoaded,
            threads: model.threads,
            reviews: model.reviews,
            pullRequests: model.pullRequests,
            history: model.history,
            problem: model.projectsProblem,
            now: model.now,
          },
          onOpen: project => ProjectsMessage.OpenProject({ project }),
          onAdded: path => ProjectsMessage.AddedProject({ path }),
          onOpenPicker: () => ProjectsMessage.OpenedPicker(),
        }),
      )
    const known = model.projects.find(each => each.path === model.project)
    return h.div.class(styles.root).children(
      projectsPageView(h, {
        project: model.project,
        name: known?.name ?? nameOfPath(model.project),
        image: known?.image ?? null,
        imageSource: known?.imageSource ?? null,
        tab: model.tab,
        actionsOpen: model.actionsOpen,
        imageOpen: model.imageOpen,
        scope: model.scope,
        onBack: () => ProjectsMessage.Back(),
        onChooseTab: (tab, focus) => ProjectsMessage.ChoseTab({ tab, ...(focus === true ? { focus: true } : {}) }),
        onToggleActions: open => ProjectsMessage.ToggledActions({ open }),
        onPickAction: action => ProjectsMessage.PickedAction({ action }),
        onCloseImage: () => ProjectsMessage.ClosedImage(),
        onImageChosen: (path, image) => ProjectsMessage.ImageChosen({ path, image }),
        onSectionAsked: event => ProjectsMessage.SectionAsked({ event }),
      }),
    )
  },
})

/** The Projects panel as an Effect UI island: its reads go through the page's connection. */
const Projects = ProjectsNoDeps.pipe(Component.provide([ReadPanel.layer], { local: true }))

export default { component: Projects, events: IslandEvents } satisfies IslandModule
