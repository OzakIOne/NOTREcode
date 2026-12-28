import { Verdict } from '@notrecode/kernel/contribution'
import { Effect, Option, Result, Schema } from 'effect'
import type { Right } from './contracts.ts'
import { beyondThread, makeThreadGuards, namesNone, type Needs, type ThreadGuardsOptions, unread, type Who } from './thread-guards.ts'

const Threaded = Schema.Struct({
  thread: Schema.optionalKey(Schema.String),
  threadId: Schema.optionalKey(Schema.String),
  project: Schema.optionalKey(Schema.String),
  repository: Schema.optionalKey(Schema.String),
})
const Owned = Schema.Struct({ id: Schema.optionalKey(Schema.String), threadId: Schema.optionalKey(Schema.String) })
const Repository = Schema.Struct({ root: Schema.optionalKey(Schema.String), thread: Schema.optionalKey(Schema.String) })

const OfThread = Schema.Struct({ threadId: Schema.NullOr(Schema.String) })
const GoalRow = Schema.Struct({ goal: Schema.NullOr(OfThread) })
const PlanRow = Schema.Struct({ plan: Schema.NullOr(Schema.Struct({ plan: OfThread })) })
export const Folders = Schema.Array(Schema.Struct({ thread: Schema.String, path: Schema.String }))
const Projects = Schema.Struct({ projects: Schema.Array(Schema.Struct({ path: Schema.String })) })

const beyondRead = Verdict.deny('this lies outside the threads and projects you read, so only an owner or admin of the organization sees it')

/** A folder as its segments, or none when it is not written out from the root: such a one could stand for any other. */
const segmentsOf = (folder: string) => {
  const segments = folder.split('/').filter(segment => segment !== '')
  return folder.startsWith('/') && !segments.some(segment => segment === '.' || segment === '..') ? segments : undefined
}
/** Two spellings of one folder are one on a disk that ignores case, so a workspace is recognised in either. */
const holds = (outer: string, inner: ReadonlyArray<string>) => {
  const segments = segmentsOf(outer)
  return segments !== undefined && segments.length > 0 && segments.every((segment, at) => segment.toLowerCase() === inner[at]?.toLowerCase())
}

/** Of these folders, the innermost that holds it. */
const nearest = <Row extends { readonly path: string }>(rows: ReadonlyArray<Row>, folder: ReadonlyArray<string>) =>
  rows.filter(({ path }) => holds(path, folder)).toSorted((one, other) => other.path.length - one.path.length)[0]

/** The thread whose workspace holds a folder, by the innermost one. */
export const threadOfFolder = (workspaces: typeof Folders.Type, folder: string) => {
  const segments = segmentsOf(folder)
  return segments === undefined ? undefined : nearest(workspaces, segments)?.thread
}

/** How a call that names a goal, a plan or a folder, or leaves out its own thread, comes to the thread it is decided on. */
export const makeThreadFinders = (options: ThreadGuardsOptions) => {
  const { administers, factsOf } = options
  const guards = makeThreadGuards(options)
  const { judge, worst, guarded, asked, lookedUp, known, asReader, byRole } = guards
  /** A read is decided as reading the thread is, whatever the operation; a change under its own name. */
  const needsOf = (operation: string, right: Right): Needs => (right === 'read' ? asReader : { operation, right })
  const only = (who: Who, otherwise: Verdict) => (administers(who) ? Verdict.allow : otherwise)

  /** The thread the call names, else the calling one, as the operation itself takes it; without either, the project's role. */
  const own = (operation: string, right: Right) =>
    guarded(operation, Threaded, ({ thread, threadId, project, repository }, who) => {
      const named = thread ?? threadId ?? who.invocation.scope.thread
      return named === undefined ? Effect.succeed(byRole(who, needsOf(operation, right), project ?? repository)) : judge(who, named, needsOf(operation, right))
    })

  /** What an id stands for belongs to a thread; an id nobody knows is the operation's to answer. */
  const found = <A>(
    operation: string,
    right: Right,
    {
      row,
      answer,
      threadOf,
      noun,
      list,
      decides = false,
    }: {
      readonly row: string
      readonly answer: Schema.Codec<A, unknown>
      readonly threadOf: (answer: A) => string | null | undefined
      readonly noun: string
      readonly list: string
      /** The read refuses whoever may not read the thread, a lookup of the guard's own too: it is asked as the caller. */
      readonly decides?: boolean
    },
  ) =>
    guarded(operation, Owned, ({ id, threadId }, who) => {
      const needs = needsOf(operation, right)
      const named = threadId ?? (id === undefined ? who.invocation.scope.thread : undefined)
      const inThread = named === undefined ? (id === undefined ? Effect.succeed(only(who, namesNone)) : undefined) : judge(who, named, needs)
      if (id === undefined) return inThread ?? Effect.succeed(Verdict.allow)

      const byId = Effect.gen(function* () {
        const hidden = Verdict.deny(`there is no ${noun} ${id} you may ${right === 'read' ? 'read' : 'change'}; \`${list}\` shows the ones you read`)
        const looked = yield* Effect.result(known((decides ? asked : lookedUp)(row, { id }, answer)))
        if (Result.isFailure(looked)) return decides ? hidden : unread
        const thread = Option.isSome(looked.success) ? threadOf(looked.success.value) : undefined
        if (thread === undefined) return Verdict.allow

        return thread === null ? only(who, hidden) : yield* judge(who, thread, needs, hidden)
      })
      return worst(inThread === undefined ? [byId] : [inThread, byId])
    })
  const goals = { row: 'goals.get', answer: GoalRow, threadOf: ({ goal }: typeof GoalRow.Type) => goal?.threadId, noun: 'goal', list: 'notre goals list' }
  const plans = { row: 'plans.get', answer: PlanRow, threadOf: ({ plan }: typeof PlanRow.Type) => plan?.plan.threadId, noun: 'plan', list: 'notre plans list' }
  /**
   * The folder wins over the thread, as in the operation: it is the workspace's thread, or the named thread's own
   * project. A read also follows the role in a project the folder lies in, and the thread it names besides.
   */
  const onRepository = (who: Who, { root, thread }: typeof Repository.Type, needs: Needs) =>
    Effect.gen(function* () {
      const reads = needs.right === 'read'
      const outside = reads ? beyondRead : beyondThread
      const named = thread ?? who.invocation.scope.thread
      if (root === undefined) {
        if (named !== undefined) return yield* judge(who, named, needs)
        return reads ? byRole(who, needs, undefined) : only(who, namesNone)
      }
      const folder = segmentsOf(root.trim())
      if (folder === undefined) return only(who, outside)
      const besides = reads && thread !== undefined ? [judge(who, thread, needs)] : []
      const workspaces = yield* lookedUp('workspaces.list', {}, Folders)
      const inside = nearest(workspaces, folder)
      if (inside !== undefined) return yield* worst([judge(who, inside.thread, needs, outside), ...besides])
      const project = named === undefined ? undefined : (yield* factsOf(named))?.project
      if (named !== undefined && typeof project === 'string' && holds(project, folder)) return yield* judge(who, named, needs)
      if (!reads) return only(who, outside)
      const { projects } = yield* lookedUp('projects.list', { images: false }, Projects)
      const inProject = nearest(projects, folder)

      return yield* worst([Effect.succeed(inProject === undefined ? only(who, outside) : byRole(who, needs, inProject.path)), ...besides])
    })
  const inRepository = (operation: string, right: Right) => guarded(operation, Repository, (at, who) => onRepository(who, at, needsOf(operation, right)))

  return { ...guards, needsOf, only, byRole, own, found, goals, plans, onRepository, inRepository }
}
