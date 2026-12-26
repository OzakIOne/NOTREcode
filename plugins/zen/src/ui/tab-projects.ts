import { css } from '@notrecode/design/css'
import { Command, Component, UiSchema, type View } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { IslandEvents, type IslandModule } from '@notrecode/web-plugin'
import { KernelClient } from '@notrecode/web-plugin/client'
import { describeError } from '@notrecode/web-plugin/errors'
import { iconMasks } from '@notrecode/web-plugin/icons'
import { threadsList } from '@notrecode/threads/contracts'
import { threadsFacts } from '@notrecode/threads/facts'
import { projectsList } from '@notrecode/threads/projects'
import { Effect, Option, Schema } from 'effect'
import { zenStyles } from './zen-styles.ts'
import { filterPrs, formatRelativeTime, mergeThreadFacts, projectLabel, ZenPrItem, type ZenThreadFact, ZenThreadItem } from './zen-state.ts'

const projectImageMaxBytes = 256 * 1024
const projectImageAccept = 'image/png,image/jpeg,image/webp,image/svg+xml'

const ZenProjectRow = Schema.Struct({
  path: Schema.String,
  name: Schema.String,
  threads: Schema.Int,
  lastUsedAt: Schema.Int,
  image: Schema.NullOr(Schema.String),
})

const projectStyles = {
  monogram: css.class({
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    flex: 'none',
    width: '32px',
    height: '32px',
    overflow: 'hidden',
    borderRadius: 'md',
    backgroundColor: 'bg-muted',
    color: 'fg',
    fontSize: 'xs',
    fontWeight: 'semibold',
  }),
  image: css.class({ display: 'block', width: '100%', height: '100%', objectFit: 'cover' }),
  avatarButton: css.class({
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    flex: 'none',
    minWidth: '44px',
    minHeight: '44px',
    padding: 0,
    borderWidth: 0,
    borderRadius: 'md',
    backgroundColor: 'transparent',
    cursor: 'pointer',
    _hover: { opacity: 0.85 },
    _active: { opacity: 0.75 },
  }),
  imageSheet: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 0.75,
    flex: 'none',
    marginInline: 1.5,
    marginBottom: 1,
    padding: 1.5,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'lg',
    backgroundColor: 'bg-raised',
  }),
  imagePreview: css.class({
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    alignSelf: 'center',
    width: '96px',
    height: '96px',
    overflow: 'hidden',
    borderRadius: 'lg',
    backgroundColor: 'bg-muted',
    color: 'fg',
    fontSize: 'xl',
    fontWeight: 'semibold',
  }),
  imagePreviewPic: css.class({ display: 'block', width: '100%', height: '100%', objectFit: 'cover' }),
  fileInput: css.class({
    position: 'absolute',
    width: '1px',
    height: '1px',
    overflow: 'hidden',
    clipPath: 'inset(50%)',
    whiteSpace: 'nowrap',
  }),
  imageError: css.class({ margin: 0, color: 'danger-ink', fontSize: 'xs', lineHeight: 'snug', overflowWrap: 'anywhere' }),
  imageActions: css.class({ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 0.75 }),
  revisionBlock: css.class({ display: 'flex', flexDirection: 'column', gap: 0.25, flex: 'none' }),
}

const StewardPrRead = Schema.Struct({
  state: Schema.String,
  title: Schema.String,
  url: Schema.NullOr(Schema.String),
  review: Schema.NullOr(Schema.String),
  head: Schema.NullOr(Schema.String),
  checks: Schema.Literals(['none', 'pending', 'passing', 'failing']),
  failingChecks: Schema.Array(Schema.String),
})

const StewardRead = Schema.Struct({
  id: Schema.String,
  config: Schema.Struct({
    repo: Schema.String,
    number: Schema.Int,
    threadId: Schema.String,
  }),
  phase: Schema.String,
  pr: Schema.NullOr(StewardPrRead),
  summary: Schema.String,
  lastCheckedAt: Schema.NullOr(Schema.Int),
})
type Steward = typeof StewardRead.Type

const decodeStewards = Schema.decodeUnknownOption(Schema.Array(StewardRead))

const ReviewSummaryRead = Schema.Struct({
  id: Schema.String,
  runId: Schema.String,
  threadId: Schema.String,
  agent: Schema.String,
  status: Schema.String,
  round: Schema.Int,
  createdAt: Schema.Number,
  files: Schema.Int,
  comments: Schema.Int,
})
type ReviewSummary = typeof ReviewSummaryRead.Type

const decodeReviews = Schema.decodeUnknownOption(Schema.Array(ReviewSummaryRead))

const PendingReview = Schema.Struct({
  id: Schema.String,
  threadId: Schema.String,
  agent: Schema.String,
  round: Schema.Int,
  createdAt: Schema.Number,
  files: Schema.Int,
  comments: Schema.Int,
})
type PendingReviewValue = typeof PendingReview.Type

const VcsBookmarkRead = Schema.Struct({ name: Schema.String })

const VcsRevisionRead = Schema.Struct({
  changeId: Schema.String,
  shortId: Schema.optionalKey(Schema.String),
  description: Schema.String,
  author: Schema.optionalKey(Schema.String),
  timestamp: Schema.optionalKey(Schema.Number),
  bookmarks: Schema.optionalKey(Schema.Array(VcsBookmarkRead)),
})
type VcsRevisionValue = typeof VcsRevisionRead.Type

const VcsLogAnswer = Schema.Struct({ revisions: Schema.Array(VcsRevisionRead) })
const decodeVcsLog = Schema.decodeUnknownOption(VcsLogAnswer)

const ZenRevision = Schema.Struct({
  changeId: Schema.String,
  shortId: Schema.String,
  description: Schema.String,
  author: Schema.String,
  timestamp: Schema.Number,
  bookmarks: Schema.Array(Schema.String),
})
type RevisionItem = typeof ZenRevision.Type

const ProjectSubtab = Schema.Literals(['overview', 'threads', 'prs', 'history'])
type ProjectSubtabValue = typeof ProjectSubtab.Type

const projectSubtabs: ReadonlyArray<{ readonly value: ProjectSubtabValue; readonly label: string }> = [
  { value: 'overview', label: 'Overview' },
  { value: 'threads', label: 'Threads' },
  { value: 'prs', label: 'PRs' },
  { value: 'history', label: 'History' },
]

const checkLabels = {
  none: 'No checks',
  pending: 'Pending',
  passing: 'Passing',
  failing: 'Failing',
} satisfies Readonly<Record<'none' | 'pending' | 'passing' | 'failing', string>>

const ProjectsTabModel = Schema.Struct({
  projects: Schema.Array(ZenProjectRow),
  threads: Schema.Array(ZenThreadItem),
  detailThreads: Schema.Array(ZenThreadItem),
  prs: Schema.Array(ZenPrItem),
  reviews: Schema.Array(PendingReview),
  revisions: Schema.Array(ZenRevision),
  loading: Schema.Boolean,
  detailLoading: Schema.Boolean,
  selectedProjectPath: Schema.NullOr(Schema.String),
  selectedPrId: Schema.NullOr(Schema.String),
  activeSubtab: ProjectSubtab,
  expandedRevisionId: Schema.NullOr(Schema.String),
  imageSheetOpen: Schema.Boolean,
  imageDraft: Schema.NullOr(Schema.String),
  imageError: Schema.String,
})
type ProjectsTabModelValue = typeof ProjectsTabModel.Type
type ThreadItem = typeof ZenThreadItem.Type
type PrItem = typeof ZenPrItem.Type
type ProjectItem = typeof ZenProjectRow.Type

const ProjectsTabMessage = UiSchema.TaggedEnum({
  ProjectsLoaded: { projects: Schema.Array(ZenProjectRow), threads: Schema.Array(ZenThreadItem) },
  RefreshPressed: {},
  ProjectOpened: { path: Schema.String },
  ProjectClosed: {},
  ProjectImageOpened: {},
  ProjectImageClosed: {},
  ProjectImageFilePicked: { file: Schema.instanceOf(File) },
  ProjectImagePicked: { image: Schema.NullOr(Schema.String), error: Schema.String },
  ProjectImageClearPressed: {},
  ProjectImageSavePressed: {},
  ProjectImageSaved: { projects: Schema.Array(ZenProjectRow) },
  ProjectImageRefused: { message: Schema.String },
  SubtabPicked: { subtab: ProjectSubtab },
  DetailLoaded: {
    threads: Schema.Array(ZenThreadItem),
    prs: Schema.Array(ZenPrItem),
    reviews: Schema.Array(PendingReview),
    revisions: Schema.Array(ZenRevision),
  },
  ThreadPressed: { threadId: Schema.String, title: Schema.String, project: Schema.String },
  ReviewOpened: { threadId: Schema.String, title: Schema.String, project: Schema.String },
  PrSelected: { id: Schema.NullOr(Schema.String) },
  PrPressed: {
    threadId: Schema.String,
    repo: Schema.String,
    number: Schema.Int,
    title: Schema.String,
    project: Schema.String,
  },
  PrFixPressed: {
    repo: Schema.String,
    number: Schema.Int,
    title: Schema.String,
    project: Schema.String,
    failingChecks: Schema.Array(Schema.String),
  },
  NewThreadPressed: { project: Schema.String },
  RevisionToggled: { changeId: Schema.String },
  RevisionJumped: { changeId: Schema.String },
  WorkRevisionPressed: { project: Schema.String, changeId: Schema.String, description: Schema.String },
})
type ProjectChild = View.Children<typeof ProjectsTabMessage.Type>[number]

const stewardToPr = (steward: Steward): PrItem => ({
  id: steward.id,
  repo: steward.config.repo,
  number: steward.config.number,
  title: steward.pr?.title ?? `${steward.config.repo}#${String(steward.config.number)}`,
  url: steward.pr?.url ?? null,
  state: steward.pr?.state ?? steward.phase,
  phase: steward.phase,
  head: steward.pr?.head ?? null,
  checks: steward.pr?.checks ?? 'none',
  failingChecks: steward.pr?.failingChecks ?? [],
  review: steward.pr?.review ?? null,
  summary: steward.summary,
  threadId: steward.config.threadId,
  updatedAt: steward.lastCheckedAt,
})

const toThreadItem = (thread: { readonly id: string; readonly title: string; readonly project: string | null; readonly updatedAt: number }): ThreadItem => ({
  id: thread.id,
  title: thread.title,
  project: thread.project,
  updatedAt: thread.updatedAt,
  state: 'idle',
  waitingOn: '',
  activity: '',
  settled: false,
  unread: false,
  host: '',
})

const toPendingReview = (review: ReviewSummary): PendingReviewValue => ({
  id: review.id,
  threadId: review.threadId,
  agent: review.agent,
  round: review.round,
  createdAt: review.createdAt,
  files: review.files,
  comments: review.comments,
})

const toRevisionItem = (revision: VcsRevisionValue): RevisionItem => ({
  changeId: revision.changeId,
  shortId: revision.shortId !== undefined && revision.shortId !== '' ? revision.shortId : revision.changeId.slice(0, 8),
  description: revision.description,
  author: revision.author ?? '',
  timestamp: revision.timestamp ?? 0,
  bookmarks: (revision.bookmarks ?? []).map(bookmark => bookmark.name),
})

const loadThreads = (client: KernelClient['Service'], projectPath: string): Effect.Effect<Array<ThreadItem>> =>
  client.invoke(threadsList, projectPath === '' ? { roots: true, limit: 200 } : { project: projectPath, roots: true, limit: 100 }).pipe(
    Effect.flatMap(({ threads }) => {
      const items: Array<ThreadItem> = threads.map(toThreadItem)
      if (items.length === 0) return Effect.succeed(items)
      return client.invoke(threadsFacts, { threads: items.map(item => item.id) }).pipe(
        Effect.map(({ facts }) => {
          const byThread: Record<string, typeof ZenThreadFact.Type> = {}
          for (const fact of facts) {
            byThread[fact.thread] = {
              state: fact.state,
              waitingOn: fact.waitingOn,
              activity: fact.activity,
              settled: fact.settled,
              unread: fact.unread,
              host: fact.host,
            }
          }
          return Array.from(mergeThreadFacts(items, byThread))
        }),
        Effect.orElseSucceed((): Array<ThreadItem> => items),
      )
    }),
    Effect.orElseSucceed((): Array<ThreadItem> => []),
  )

const loadPrs = (client: KernelClient['Service']): Effect.Effect<Array<PrItem>> =>
  client.invokeById('prSteward.list', {}, { readOnly: true }).pipe(
    Effect.map(raw =>
      Option.match(decodeStewards(raw), {
        onNone: (): Array<PrItem> => [],
        onSome: stewards => stewards.map(stewardToPr),
      }),
    ),
    Effect.orElseSucceed((): Array<PrItem> => []),
  )

const loadReviews = (client: KernelClient['Service']): Effect.Effect<Array<PendingReviewValue>> =>
  client.invokeById('reviews.list', { status: 'pending', limit: 100 }, { readOnly: true }).pipe(
    Effect.map(raw =>
      Option.match(decodeReviews(raw), {
        onNone: (): Array<PendingReviewValue> => [],
        onSome: reviews => reviews.filter(review => review.status === 'pending').map(toPendingReview),
      }),
    ),
    Effect.orElseSucceed((): Array<PendingReviewValue> => []),
  )

const loadRevisions = (client: KernelClient['Service'], projectPath: string): Effect.Effect<Array<RevisionItem>> =>
  client.invokeById('vcs.log', { root: projectPath, limit: 30, recordedOnly: true }, { readOnly: true }).pipe(
    Effect.map(raw =>
      Option.match(decodeVcsLog(raw), {
        onNone: (): Array<RevisionItem> => [],
        onSome: answer => answer.revisions.map(toRevisionItem),
      }),
    ),
    Effect.orElseSucceed((): Array<RevisionItem> => []),
  )

const toProjectItems = (
  loaded: ReadonlyArray<{
    readonly path: string
    readonly name: string
    readonly threads: number
    readonly lastUsedAt: number
    readonly image: string | null
  }>,
): Array<ProjectItem> =>
  loaded.map(project => ({
    path: project.path,
    name: project.name,
    threads: project.threads,
    lastUsedAt: project.lastUsedAt,
    image: project.image,
  }))

class LoadProjects extends Command.Service<LoadProjects>()('zen-projects/LoadProjects', {
  args: {},
  success: ProjectsTabMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return () => {
        const projects = client.invoke(projectsList, { images: true }).pipe(
          Effect.map(({ projects: loaded }): Array<ProjectItem> => toProjectItems(loaded)),
          Effect.orElseSucceed((): Array<ProjectItem> => []),
        )
        const threads = loadThreads(client, '')
        return Effect.all([projects, threads], { concurrency: 'unbounded' }).pipe(
          Effect.map(([loadedProjects, loadedThreads]) => ProjectsTabMessage.ProjectsLoaded({ projects: loadedProjects, threads: loadedThreads })),
        )
      }
    }),
  )
}

class LoadProjectDetail extends Command.Service<LoadProjectDetail>()('zen-projects/LoadProjectDetail', {
  args: { project: Schema.String },
  success: ProjectsTabMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return ({ project }: { readonly project: string }) =>
        Effect.all([loadThreads(client, project), loadPrs(client), loadReviews(client), loadRevisions(client, project)], { concurrency: 'unbounded' }).pipe(
          Effect.map(([threads, prs, reviews, revisions]) => ProjectsTabMessage.DetailLoaded({ threads, prs, reviews, revisions })),
        )
    }),
  )
}

class ReadProjectImage extends Command.Service<ReadProjectImage>()('zen-projects/ReadProjectImage', {
  args: { file: Schema.instanceOf(File) },
  success: ProjectsTabMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.succeed(({ file }: { readonly file: File }) => {
      if (file.size > projectImageMaxBytes) {
        return Effect.succeed(ProjectsTabMessage.ProjectImagePicked({ image: null, error: 'That picture is larger than 256 KB. Pick a smaller one.' }))
      }
      return Effect.callback<typeof ProjectsTabMessage.Type>(resume => {
        const reader = new FileReader()
        reader.onload = () => {
          const result = reader.result
          if (result === null || result instanceof ArrayBuffer) {
            resume(Effect.succeed(ProjectsTabMessage.ProjectImagePicked({ image: null, error: 'That picture could not be read. Pick it again.' })))
            return
          }
          resume(Effect.succeed(ProjectsTabMessage.ProjectImagePicked({ image: result, error: '' })))
        }
        reader.onerror = () =>
          resume(Effect.succeed(ProjectsTabMessage.ProjectImagePicked({ image: null, error: 'That picture could not be read. Pick it again.' })))
        reader.readAsDataURL(file)
        return Effect.sync(() => {
          reader.onload = null
          reader.onerror = null
        })
      })
    }),
  )
}

class SaveProjectImage extends Command.Service<SaveProjectImage>()('zen-projects/SaveProjectImage', {
  args: { path: Schema.String, image: Schema.NullOr(Schema.String) },
  success: ProjectsTabMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return ({ path, image }: { readonly path: string; readonly image: string | null }) =>
        client.invokeById('projects.setImage', { path, image }).pipe(
          Effect.flatMap(() => client.invoke(projectsList, { images: true })),
          Effect.map(({ projects: loaded }) => ProjectsTabMessage.ProjectImageSaved({ projects: toProjectItems(loaded) })),
          Effect.catch(error => Effect.succeed(ProjectsTabMessage.ProjectImageRefused({ message: describeError(error) }))),
        )
    }),
  )
}

const initialsOf = (name: string): string => {
  const parts = name
    .trim()
    .split(/[\s._-]+/u)
    .filter(part => part !== '')
  if (parts.length === 0) return '--'
  if (parts.length === 1) return (parts[0] ?? '').slice(0, 2).toUpperCase()
  return `${(parts[0] ?? '').slice(0, 1)}${(parts[1] ?? '').slice(0, 1)}`.toUpperCase()
}

const projectNameOf = (project: { readonly path: string; readonly name: string }): string => (project.name === '' ? projectLabel(project.path) : project.name)

const projectSummary = (threads: ReadonlyArray<ThreadItem>): string => {
  const working = threads.filter(thread => thread.state === 'working').length
  const waiting = threads.filter(thread => thread.state === 'waiting' || thread.waitingOn !== '').length
  if (working === 0 && waiting === 0) return 'Nothing waits'
  return `${String(working)} working · ${String(waiting)} waiting`
}

const threadMeta = (thread: ThreadItem): string => {
  if (thread.state === 'waiting' && thread.waitingOn !== '') return thread.waitingOn
  if (thread.activity !== '') return thread.activity
  if (thread.state === 'working') return 'Working'
  if (thread.state === 'failed') return 'Failed'
  if (thread.settled) return 'Settled'
  return 'Idle'
}

const showsStateDot = (thread: ThreadItem): boolean => thread.state === 'working' || thread.state === 'waiting' || thread.state === 'failed'

const prStatusText = (pr: PrItem): string => (pr.state.trim() === '' ? pr.phase : pr.state)

const prMeta = (pr: PrItem): string => `${pr.repo}#${String(pr.number)} · ${prStatusText(pr)}`

const prMatchesProject = (pr: PrItem, projectPath: string, projectName: string, threadIds: ReadonlySet<string>): boolean => {
  if (pr.threadId !== '' && threadIds.has(pr.threadId)) return true
  const repo = pr.repo.trim()
  if (repo === '') return false
  if (repo === projectPath || repo === projectName) return true
  return projectLabel(repo) === projectName
}

const revisionTime = (revision: RevisionItem): string => (revision.timestamp > 0 ? formatRelativeTime(revision.timestamp) : '')

const revisionMeta = (revision: RevisionItem): string => {
  const parts: Array<string> = [revision.shortId]
  if (revision.author !== '') parts.push(revision.author)
  const time = revisionTime(revision)
  if (time !== '') parts.push(time)
  return parts.join(' · ')
}

const ProjectsTabDef = Html.component({
  name: 'ProjectsTab',
  model: ProjectsTabModel,
  message: ProjectsTabMessage,
  events: IslandEvents,
})

const ProjectsTabNoDeps = ProjectsTabDef.make({
  init: $ =>
    $.set({
      projects: [],
      threads: [],
      detailThreads: [],
      prs: [],
      reviews: [],
      revisions: [],
      loading: true,
      detailLoading: false,
      selectedProjectPath: null,
      selectedPrId: null,
      activeSubtab: 'overview',
      expandedRevisionId: null,
      imageSheetOpen: false,
      imageDraft: null,
      imageError: '',
    }).run(LoadProjects.make()),
  update: {
    ProjectsLoaded: ($, { projects, threads }) => $.evolve({ projects, threads, loading: false }),
    RefreshPressed: $ => $.evolve({ loading: true }).run(LoadProjects.make()),
    ProjectOpened: ($, { path }) =>
      $.evolve({
        selectedProjectPath: path,
        selectedPrId: null,
        activeSubtab: 'overview',
        expandedRevisionId: null,
        detailLoading: true,
        detailThreads: [],
        prs: [],
        reviews: [],
        revisions: [],
        imageSheetOpen: false,
        imageDraft: null,
        imageError: '',
      }).run(LoadProjectDetail.make({ project: path })),
    ProjectClosed: $ =>
      $.evolve({
        selectedProjectPath: null,
        selectedPrId: null,
        activeSubtab: 'overview',
        expandedRevisionId: null,
        detailLoading: false,
        detailThreads: [],
        prs: [],
        reviews: [],
        revisions: [],
        imageSheetOpen: false,
        imageDraft: null,
        imageError: '',
      }),
    ProjectImageOpened: $ => $.evolve({ imageSheetOpen: true, imageDraft: null, imageError: '' }),
    ProjectImageClosed: $ => $.evolve({ imageSheetOpen: false, imageDraft: null, imageError: '' }),
    ProjectImageFilePicked: ($, { file }) => $.evolve({ imageError: '' }).run(ReadProjectImage.make({ file })),
    ProjectImagePicked: ($, { image, error }) => (image === null ? $.evolve({ imageError: error }) : $.evolve({ imageDraft: image, imageError: error })),
    ProjectImageClearPressed: $ => {
      if ($.model.selectedProjectPath === null) return $
      return $.evolve({ imageError: '' }).run(SaveProjectImage.make({ path: $.model.selectedProjectPath, image: null }))
    },
    ProjectImageSavePressed: $ => {
      const draft = $.model.imageDraft
      if ($.model.selectedProjectPath === null || draft === null) return $
      return $.evolve({ imageError: '' }).run(SaveProjectImage.make({ path: $.model.selectedProjectPath, image: draft }))
    },
    ProjectImageSaved: ($, { projects }) => $.evolve({ projects, imageSheetOpen: false, imageDraft: null, imageError: '' }),
    ProjectImageRefused: ($, { message }) => $.evolve({ imageError: message }),
    SubtabPicked: ($, { subtab }) => $.evolve({ activeSubtab: subtab, selectedPrId: null }),
    PrSelected: ($, { id }) => $.evolve({ selectedPrId: id }),
    PrFixPressed: ($, { repo, number, title, project, failingChecks }) =>
      $.emit(
        IslandEvents.RunCommand({
          command: 'page.thread.new',
          input: {
            project,
            draft: `Fix failing checks on PR ${repo}#${String(number)} (${title})${failingChecks.length > 0 ? `: ${failingChecks.join(', ')}` : ''}`,
          },
        }),
      ),
    DetailLoaded: ($, { threads, prs, reviews, revisions }) => {
      if ($.model.selectedProjectPath === null) return $
      return $.evolve({ detailThreads: threads, prs, reviews, revisions, detailLoading: false })
    },
    ThreadPressed: ($, { threadId, title, project }) => $.emit(IslandEvents.OpenPanel({ kind: 'thread', params: { threadId, title, project } })),
    ReviewOpened: ($, { threadId, title, project }) => {
      if (threadId === '') {
        return $.emit(IslandEvents.RunCommand({ command: 'page.thread.new', input: { project, draft: `Review ${title}` } }))
      }
      return $.emit(IslandEvents.OpenPanel({ kind: 'thread', params: { threadId, title, project } }))
    },
    PrPressed: ($, { threadId, repo, number, title, project }) => {
      if (threadId !== '') return $.emit(IslandEvents.OpenPanel({ kind: 'thread', params: { threadId, title, project } }))
      return $.emit(
        IslandEvents.RunCommand({
          command: 'page.thread.new',
          input: { project, draft: `Work on PR ${repo}#${String(number)}: ${title}` },
        }),
      )
    },
    NewThreadPressed: ($, { project }) => $.emit(IslandEvents.RunCommand({ command: 'page.thread.new', input: { project } })),
    RevisionToggled: ($, { changeId }) => $.evolve({ expandedRevisionId: $.model.expandedRevisionId === changeId ? null : changeId }),
    RevisionJumped: ($, { changeId }) => $.evolve({ activeSubtab: 'history', expandedRevisionId: changeId }),
    WorkRevisionPressed: ($, { project, changeId, description }) =>
      $.emit(
        IslandEvents.RunCommand({
          command: 'page.thread.new',
          input: { project, draft: `Work on revision ${changeId}: ${description}` },
        }),
      ),
  },
  view: (h, model: ProjectsTabModelValue) => {
    const glyph = (mask: string) => h.span.attr('aria-hidden', 'true').class(mask)
    const projectFace = (name: string, image: string | null) =>
      h.span
        .class(projectStyles.monogram)
        .attr('aria-hidden', 'true')
        .children(image === null ? initialsOf(name) : h.img.attr('src', image).attr('alt', '').class(projectStyles.image))

    if (model.selectedProjectPath === null) {
      const header = h.header.class(zenStyles.tabHeader).children(
        h.h1.class(zenStyles.tabHeading).children('Projects'),
        h.button
          .attr('type', 'button')
          .attr('id', 'zen-projects-refresh')
          .attr('aria-label', 'Refresh projects')
          .class(zenStyles.iconButton)
          .on('click', () => ProjectsTabMessage.RefreshPressed())
          .children(glyph(iconMasks.refresh)),
      )

      const projectRows = model.projects.map(project => {
        const name = projectNameOf(project)
        const projectThreads = model.threads.filter(thread => (thread.project ?? '') === project.path)
        const countText = `${String(project.threads)} ${project.threads === 1 ? 'thread' : 'threads'}`
        const metaText = `${countText} · ${projectSummary(projectThreads)}`
        const timeText = project.lastUsedAt > 0 ? formatRelativeTime(project.lastUsedAt) : ''
        return h.button
          .key(project.path)
          .attr('type', 'button')
          .attr('data-zen-project-card', project.path)
          .class(zenStyles.row)
          .on('click', () => ProjectsTabMessage.ProjectOpened({ path: project.path }))
          .children(
            projectFace(name, project.image),
            h.span
              .class(zenStyles.rowBody)
              .children(
                h.span.class(zenStyles.rowTop).children(h.span.class(zenStyles.rowTitle).children(name)),
                h.span.class(zenStyles.rowMeta).children(metaText),
              ),
            h.span.class(zenStyles.rowTrail).children(timeText !== '' && h.span.class(zenStyles.rowTime).children(timeText)),
          )
      })

      const emptyOrLoading =
        model.loading && model.projects.length === 0
          ? h.p.class(zenStyles.loadingLine).children('Loading projects…')
          : model.projects.length === 0
            ? h.p.class(zenStyles.emptyNote).children('No projects yet.')
            : null

      const body = h.div
        .class(zenStyles.tabBody)
        .children(emptyOrLoading, projectRows.length > 0 && h.div.class(zenStyles.sectionList).children(...projectRows))

      return h.div.class(zenStyles.tabsScreen).children(header, body)
    }

    const selectedPath = model.selectedProjectPath
    const selectedProject = model.projects.find(project => project.path === selectedPath)
    const selectedName = selectedProject === undefined ? projectLabel(selectedPath) : projectNameOf(selectedProject)
    const selectedImage = selectedProject === undefined ? null : selectedProject.image
    const projectThreads = model.detailThreads.filter(thread => (thread.project ?? '') === selectedPath)
    const threadIds = new Set(projectThreads.map(thread => thread.id))

    const threadRow = (thread: ThreadItem): ProjectChild =>
      h.button
        .key(thread.id)
        .attr('type', 'button')
        .attr('data-zen-project-thread', thread.id)
        .class(zenStyles.row)
        .on('click', () => ProjectsTabMessage.ThreadPressed({ threadId: thread.id, title: thread.title, project: thread.project ?? '' }))
        .children(
          showsStateDot(thread) && h.span.attr('data-state', thread.state).class(zenStyles.stateDot).attr('aria-hidden', 'true'),
          h.span
            .class(zenStyles.rowBody)
            .children(
              h.span.class(zenStyles.rowTop).children(h.span.class(zenStyles.rowTitle).children(thread.title)),
              h.span.class(zenStyles.rowMeta).children(threadMeta(thread)),
            ),
          h.span
            .class(zenStyles.rowTrail)
            .children(
              h.span.class(zenStyles.rowTime).children(formatRelativeTime(thread.updatedAt)),
              thread.unread && h.span.class(zenStyles.unreadDot).attr('aria-hidden', 'true'),
            ),
        )

    const prRow = (pr: PrItem): ProjectChild =>
      h.div
        .key(pr.id)
        .class(projectStyles.revisionBlock)
        .children(
          h.button
            .attr('type', 'button')
            .attr('data-zen-project-pr', pr.id)
            .class(zenStyles.row)
            .on('click', () => ProjectsTabMessage.PrSelected({ id: pr.id }))
            .children(
              h.span
                .class(zenStyles.rowBody)
                .children(
                  h.span.class(zenStyles.rowTop).children(h.span.class(zenStyles.rowTitle).children(pr.title)),
                  h.span.class(zenStyles.rowMeta).children(prMeta(pr)),
                ),
              h.span
                .class(zenStyles.rowTrail)
                .children(
                  h.span.class(zenStyles.badge).attr('data-checks', pr.checks).children(checkLabels[pr.checks]),
                  pr.updatedAt !== null && h.span.class(zenStyles.rowTime).children(formatRelativeTime(pr.updatedAt)),
                ),
            ),
          pr.checks === 'failing' &&
            h.button
              .attr('type', 'button')
              .attr('data-zen-pr-fix', pr.id)
              .class(zenStyles.actionSecondary)
              .on('click', () =>
                ProjectsTabMessage.PrFixPressed({
                  repo: pr.repo,
                  number: pr.number,
                  title: pr.title,
                  project: selectedPath,
                  failingChecks: [...pr.failingChecks],
                }),
              )
              .children('Ask an agent to fix it'),
        )

    const reviewRow = (review: PendingReviewValue, threadTitle: string): ProjectChild =>
      h.button
        .key(`review-${review.id}`)
        .attr('type', 'button')
        .attr('data-zen-review-row', review.id)
        .class(zenStyles.row)
        .on('click', () => ProjectsTabMessage.ReviewOpened({ threadId: review.threadId, title: threadTitle, project: selectedPath }))
        .children(
          h.span.attr('data-state', 'waiting').class(zenStyles.stateDot).attr('aria-hidden', 'true'),
          h.span
            .class(zenStyles.rowBody)
            .children(
              h.span.class(zenStyles.rowTop).children(h.span.class(zenStyles.rowTitle).children(threadTitle)),
              h.span.class(zenStyles.rowMeta).children(`Review from ${review.agent} · ${String(review.files)} files · ${String(review.comments)} comments`),
            ),
          h.span.class(zenStyles.rowTrail).children(h.span.class(zenStyles.rowTime).children(formatRelativeTime(review.createdAt))),
        )

    const revisionTop = (revision: RevisionItem) =>
      h.span
        .class(zenStyles.rowBody)
        .children(
          h.span
            .class(zenStyles.rowTop)
            .children(
              h.span.class(zenStyles.rowTitle).children(revision.description === '' ? 'No description' : revision.description),
              ...revision.bookmarks.map(name => h.span.key(`${revision.changeId}-bm-${name}`).class(zenStyles.badge).children(name)),
            ),
          h.span.class(zenStyles.rowMeta).children(revisionMeta(revision)),
        )

    const section = (
      key: string,
      title: string,
      items: ReadonlyArray<ProjectChild>,
      jump?: { readonly label: string; readonly subtab: ProjectSubtabValue },
    ): ProjectChild =>
      h.section
        .key(key)
        .class(zenStyles.section)
        .children(
          h.div.class(zenStyles.sectionHeadRow).children(
            h.h2.class(zenStyles.sectionTitle).children(title),
            jump !== undefined &&
              h.button
                .attr('type', 'button')
                .attr('data-zen-project-jump', jump.subtab)
                .class(zenStyles.ghostControl)
                .on('click', () => ProjectsTabMessage.SubtabPicked({ subtab: jump.subtab }))
                .children(jump.label),
          ),
          h.div.class(zenStyles.sectionList).children(...items),
        )

    const overviewView = (): ReadonlyArray<ProjectChild> => {
      const waitingThreads = projectThreads.filter(thread => thread.state === 'waiting' || thread.waitingOn !== '')
      const pendingReviews = model.reviews.filter(review => review.threadId !== '' && threadIds.has(review.threadId))
      const workingThreads = projectThreads.filter(thread => thread.state === 'working')
      const matchingPrs = model.prs.filter(pr => prMatchesProject(pr, selectedPath, selectedName, threadIds))
      const openPrs = filterPrs(matchingPrs, 'open')
      const recentRevisions = model.revisions.slice(0, 3)
      const allEmpty =
        waitingThreads.length === 0 && pendingReviews.length === 0 && workingThreads.length === 0 && openPrs.length === 0 && recentRevisions.length === 0

      if (allEmpty) {
        return [
          h.section
            .key('project-empty')
            .class(zenStyles.empty)
            .children(
              h.h1.class(zenStyles.emptyTitle).children('Nothing waits for you'),
              h.p.class(zenStyles.emptyHint).children('Start a thread in this project to see its work here.'),
              h.button
                .attr('type', 'button')
                .attr('data-zen-project-empty-new', '')
                .class(zenStyles.actionPrimary)
                .on('click', () => ProjectsTabMessage.NewThreadPressed({ project: selectedPath }))
                .children(`New thread in ${selectedName}`),
            ),
        ]
      }

      const needsReviewRows: Array<ProjectChild> = [
        ...waitingThreads.map(threadRow),
        ...pendingReviews.map(review => {
          const thread = projectThreads.find(entry => entry.id === review.threadId)
          const title = thread?.title ?? `Review from ${review.agent}`
          return reviewRow(review, title)
        }),
      ]
      const recentRows = recentRevisions.map(revision =>
        h.button
          .key(revision.changeId)
          .attr('type', 'button')
          .attr('data-zen-recent-revision', revision.changeId)
          .class(zenStyles.row)
          .on('click', () => ProjectsTabMessage.RevisionJumped({ changeId: revision.changeId }))
          .children(revisionTop(revision)),
      )

      return [
        ...(needsReviewRows.length > 0 ? [section('needs-review', 'Needs review', needsReviewRows)] : []),
        ...(workingThreads.length > 0
          ? [section('working-now', 'Working now', workingThreads.map(threadRow), { label: 'All threads', subtab: 'threads' })]
          : []),
        ...(openPrs.length > 0
          ? [section('open-prs', 'Open pull requests', openPrs.map(prRow), { label: `${String(openPrs.length)} open`, subtab: 'prs' })]
          : []),
        ...(recentRows.length > 0 ? [section('recent-history', 'Recent history', recentRows, { label: 'All', subtab: 'history' })] : []),
      ]
    }

    const threadsView = (): ReadonlyArray<ProjectChild> => {
      if (projectThreads.length === 0) return [h.p.class(zenStyles.emptyNote).children('No threads in this project yet.')]
      const activeThreads = projectThreads.filter(thread => !thread.settled)
      const settledThreads = projectThreads.filter(thread => thread.settled)
      return [
        ...(activeThreads.length > 0 ? [section('project-active', 'Active', activeThreads.map(threadRow))] : []),
        ...(settledThreads.length > 0 ? [section('project-settled', 'Settled', settledThreads.map(threadRow))] : []),
      ]
    }

    const prsView = (): ReadonlyArray<ProjectChild> => {
      const matchingPrs = model.prs.filter(pr => prMatchesProject(pr, selectedPath, selectedName, threadIds))
      const selectedPr = model.selectedPrId === null ? undefined : matchingPrs.find(pr => pr.id === model.selectedPrId)
      if (selectedPr !== undefined) {
        return [
          h.div
            .key('pr-detail')
            .class(zenStyles.section)
            .children(
              h.button
                .attr('type', 'button')
                .attr('data-zen-project-pr-back', '')
                .class(zenStyles.ghostControl)
                .on('click', () => ProjectsTabMessage.PrSelected({ id: null }))
                .children(glyph(iconMasks.arrowLeft), 'Back to pull requests'),
              h.div.class(zenStyles.detailSection).children(
                h.h2.class(zenStyles.detailTitle).children(selectedPr.title),
                h.span.class(zenStyles.detailMeta).children(prMeta(selectedPr)),
                h.p.class(zenStyles.detailText).children(selectedPr.summary === '' ? 'No summary yet.' : selectedPr.summary),
                selectedPr.failingChecks.length > 0 &&
                  h.ul.class(zenStyles.checkList).children(
                    ...selectedPr.failingChecks.map((check, index) =>
                      h.li
                        .key(`${selectedPr.id}-fail-${String(index)}`)
                        .class(zenStyles.checkItem)
                        .children(check),
                    ),
                  ),
                h.div.class(zenStyles.approvalActions).children(
                  h.button
                    .attr('type', 'button')
                    .attr('data-zen-project-pr-open', selectedPr.id)
                    .class(zenStyles.actionPrimary)
                    .on('click', () =>
                      ProjectsTabMessage.PrPressed({
                        threadId: selectedPr.threadId,
                        repo: selectedPr.repo,
                        number: selectedPr.number,
                        title: selectedPr.title,
                        project: selectedPath,
                      }),
                    )
                    .children(selectedPr.threadId !== '' ? 'Open thread' : 'Work on PR'),
                  selectedPr.url !== null &&
                    selectedPr.url !== '' &&
                    h.a
                      .attr('href', selectedPr.url)
                      .attr('target', '_blank')
                      .attr('rel', 'noopener noreferrer')
                      .class(zenStyles.detailLink)
                      .children('Open on GitHub'),
                ),
              ),
            ),
        ]
      }
      if (matchingPrs.length === 0) return [h.p.class(zenStyles.emptyNote).children('No pull requests for this project.')]
      const openPrs = filterPrs(matchingPrs, 'open')
      const closedPrs = matchingPrs.filter(pr => !openPrs.includes(pr))
      return [
        ...(openPrs.length > 0 ? [section('project-prs-open', `Open (${String(openPrs.length)})`, openPrs.map(prRow))] : []),
        ...(closedPrs.length > 0 ? [section('project-prs-closed', 'Merged & closed', closedPrs.map(prRow))] : []),
      ]
    }

    const historyView = (): ReadonlyArray<ProjectChild> => {
      if (model.revisions.length === 0) return [h.p.class(zenStyles.emptyNote).children('No revisions found.')]
      return model.revisions.map(revision => {
        const expanded = model.expandedRevisionId === revision.changeId
        return h.div
          .key(revision.changeId)
          .class(projectStyles.revisionBlock)
          .children(
            h.button
              .attr('type', 'button')
              .attr('data-zen-revision', revision.changeId)
              .attr('aria-expanded', expanded ? 'true' : 'false')
              .class(zenStyles.row)
              .on('click', () => ProjectsTabMessage.RevisionToggled({ changeId: revision.changeId }))
              .children(revisionTop(revision), h.span.class(zenStyles.rowTrail).children(h.span.class(iconMasks.history).attr('aria-hidden', 'true'))),
            expanded &&
              h.div
                .attr('data-zen-revision-detail', revision.changeId)
                .class(zenStyles.detailSection)
                .children(
                  h.h2.class(zenStyles.detailLabel).children('Revision'),
                  h.p.class(zenStyles.detailText).children(revision.description === '' ? 'No description.' : revision.description),
                  h.div.class(zenStyles.approvalActions).children(
                    h.button
                      .attr('type', 'button')
                      .attr('data-zen-revision-preview', revision.changeId)
                      .class(zenStyles.actionPrimary)
                      .on('click', () =>
                        ProjectsTabMessage.WorkRevisionPressed({
                          project: selectedPath,
                          changeId: revision.changeId,
                          description: `Open a preview for revision ${revision.shortId}: ${revision.description}`,
                        }),
                      )
                      .children('Open in preview'),
                    h.button
                      .attr('type', 'button')
                      .attr('data-zen-revision-work', revision.changeId)
                      .class(zenStyles.actionSecondary)
                      .on('click', () =>
                        ProjectsTabMessage.WorkRevisionPressed({
                          project: selectedPath,
                          changeId: revision.changeId,
                          description: revision.description,
                        }),
                      )
                      .children('Work on revision'),
                  ),
                ),
          )
      })
    }

    let bodyChildren: ReadonlyArray<ProjectChild>
    if (model.detailLoading) bodyChildren = [h.p.class(zenStyles.loadingLine).children('Loading project…')]
    else if (model.activeSubtab === 'overview') bodyChildren = overviewView()
    else if (model.activeSubtab === 'threads') bodyChildren = threadsView()
    else if (model.activeSubtab === 'prs') bodyChildren = prsView()
    else bodyChildren = historyView()

    const header = h.header.class(zenStyles.detailHead).children(
      h.button
        .attr('type', 'button')
        .attr('id', 'zen-project-back-btn')
        .attr('aria-label', 'Back to projects')
        .class(zenStyles.iconButton)
        .on('click', () => ProjectsTabMessage.ProjectClosed())
        .children(glyph(iconMasks.arrowLeft)),
      h.button
        .attr('type', 'button')
        .attr('id', 'zen-project-image-btn')
        .attr('aria-label', 'Change project picture')
        .class(projectStyles.avatarButton)
        .on('click', () => (model.imageSheetOpen ? ProjectsTabMessage.ProjectImageClosed() : ProjectsTabMessage.ProjectImageOpened()))
        .children(projectFace(selectedName, selectedImage)),
      h.div
        .class(zenStyles.detailTitleWrap)
        .children(h.h1.class(zenStyles.detailTitle).children(selectedName), h.span.class(zenStyles.detailMeta).children(selectedPath)),
      h.button
        .attr('type', 'button')
        .attr('id', 'zen-project-new-btn')
        .attr('aria-label', `New thread in ${selectedName}`)
        .class(zenStyles.actionSecondary)
        .on('click', () => ProjectsTabMessage.NewThreadPressed({ project: selectedPath }))
        .children(glyph(iconMasks.plus), 'New'),
    )

    const controlStrip = h.div.class(zenStyles.controlStrip).children(
      h.div
        .class(zenStyles.segmented)
        .attr('role', 'group')
        .attr('aria-label', 'Project view')
        .children(
          ...projectSubtabs.map(entry =>
            h.button
              .key(entry.value)
              .attr('type', 'button')
              .attr('data-zen-project-subtab', entry.value)
              .attr('aria-pressed', model.activeSubtab === entry.value ? 'true' : 'false')
              .class(zenStyles.segment)
              .on('click', () => ProjectsTabMessage.SubtabPicked({ subtab: entry.value }))
              .children(entry.label),
          ),
        ),
    )

    const previewImage = model.imageDraft ?? selectedImage
    const imageSheet =
      model.imageSheetOpen &&
      h.section
        .attr('id', 'zen-project-image-sheet')
        .class(projectStyles.imageSheet)
        .children(
          h.h2.class(zenStyles.detailLabel).children('Project picture'),
          h.div
            .class(projectStyles.imagePreview)
            .children(
              previewImage === null
                ? h.span.children(initialsOf(selectedName))
                : h.img.attr('src', previewImage).attr('alt', '').class(projectStyles.imagePreviewPic),
            ),
          h.p.class(zenStyles.detailHint).children('Shown in Threads, History and Review.'),
          model.imageError !== '' && h.p.attr('role', 'alert').class(projectStyles.imageError).children(model.imageError),
          h.div.class(projectStyles.imageActions).children(
            h.label.class(zenStyles.actionSecondary).children(
              'Choose from photos',
              h.input
                .attr('id', 'zen-project-image-input')
                .attr('type', 'file')
                .attr('accept', projectImageAccept)
                .class(projectStyles.fileInput)
                .value('')
                .on('change', ({ files }) => {
                  const [file] = files
                  return file === undefined ? undefined : ProjectsTabMessage.ProjectImageFilePicked({ file })
                }),
            ),
            h.label.class(zenStyles.actionSecondary).children(
              'Take a photo',
              h.input
                .attr('id', 'zen-project-camera-input')
                .attr('type', 'file')
                .attr('accept', 'image/*')
                .attr('capture', 'environment')
                .class(projectStyles.fileInput)
                .value('')
                .on('change', ({ files }) => {
                  const [file] = files
                  return file === undefined ? undefined : ProjectsTabMessage.ProjectImageFilePicked({ file })
                }),
            ),
            h.button
              .attr('type', 'button')
              .attr('id', 'zen-project-image-clear')
              .class(zenStyles.actionSecondary)
              .on('click', () => ProjectsTabMessage.ProjectImageClearPressed())
              .children('Back to initials'),
            h.button
              .attr('type', 'button')
              .attr('id', 'zen-project-image-save')
              .class(zenStyles.actionPrimary)
              .disabled(model.imageDraft === null)
              .on('click', () => ProjectsTabMessage.ProjectImageSavePressed())
              .children('Use this picture'),
            h.button
              .attr('type', 'button')
              .attr('id', 'zen-project-image-close')
              .class(zenStyles.ghostControl)
              .on('click', () => ProjectsTabMessage.ProjectImageClosed())
              .children('Close'),
          ),
        )

    const body = h.div
      .class(zenStyles.tabBody)
      .attr('data-zen-project-view', model.activeSubtab)
      .children(...bodyChildren)

    return h.div.class(zenStyles.tabsScreen).children(header, controlStrip, imageSheet, body)
  },
})

const component = ProjectsTabNoDeps.pipe(
  Component.provide([LoadProjects.layer, LoadProjectDetail.layer, ReadProjectImage.layer, SaveProjectImage.layer], { local: true }),
)

export default { component, events: IslandEvents } satisfies IslandModule
