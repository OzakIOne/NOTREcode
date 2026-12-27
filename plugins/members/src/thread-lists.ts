import { contributeEach, type EachContribution } from '@notrecode/kernel/contribution'
import { OperationDenied } from '@notrecode/kernel/errors'
import { CurrentInvocation, type Invocation, withInvocation } from '@notrecode/kernel/invocation'
import type { Kernel } from '@notrecode/kernel/kernel-service'
import { redactedArguments, redactedResult } from '@notrecode/threads/contracts'
import { Effect, Option, Schema, Stream } from 'effect'
import { answering, narrowed, rest, type ThreadReadsOptions } from './thread-rows.ts'

const OfThread = Schema.NullOr(Schema.String)
const Limited = Schema.StructWithRest(Schema.Struct({ limit: Schema.optionalKey(Schema.Number) }), rest)
const Entry = Schema.StructWithRest(Schema.Struct({ kind: Schema.String, thread: OfThread, project: OfThread }), rest)
const Timeline = Schema.StructWithRest(
  Schema.Struct({
    entries: Schema.Array(Entry),
    kinds: Schema.Array(Schema.StructWithRest(Schema.Struct({ kind: Schema.String, count: Schema.Number }), rest)),
  }),
  rest,
)
const Mail = Schema.StructWithRest(
  Schema.Struct({ from: Schema.Struct({ id: Schema.String, kind: Schema.String }), fromThread: OfThread, to: Schema.String, thread: OfThread }),
  rest,
)
type Mail = typeof Mail.Type
const MailsInput = Schema.StructWithRest(
  Schema.Struct({ limit: Schema.optionalKey(Schema.Number), ids: Schema.optionalKey(Schema.Array(Schema.String)) }),
  rest,
)
const MailInput = Schema.StructWithRest(Schema.Struct({ id: Schema.String }), rest)
const FilesInput = Schema.StructWithRest(
  Schema.Struct({ thread: Schema.optionalKey(Schema.String), limit: Schema.optionalKey(Schema.Number), cursor: Schema.optionalKey(Schema.String) }),
  rest,
)
const File = Schema.StructWithRest(
  Schema.Struct({
    id: Schema.String,
    size: Schema.Number,
    createdAt: Schema.Number,
    createdBy: Schema.Struct({ id: Schema.String, kind: Schema.String }),
    thread: OfThread,
  }),
  rest,
)
type File = typeof File.Type
const Files = Schema.Struct({ artifacts: Schema.Array(File), next: OfThread, totalBytes: Schema.Number })
const BacklogInput = Schema.StructWithRest(Schema.Struct({ thread: Schema.optionalKey(Schema.String) }), rest)
const Backlog = Schema.StructWithRest(Schema.Struct({ items: Schema.Array(Schema.Unknown) }), rest)
const Placed = Schema.StructWithRest(Schema.Struct({ thread: OfThread, project: OfThread }), rest)
const Drafts = Schema.Struct({ drafts: Schema.Array(Placed) })
const Boards = Schema.Struct({ boards: Schema.Array(Placed) })
const Work = Schema.Array(Schema.StructWithRest(Schema.Struct({ threadId: OfThread }), rest))
const Watched = Schema.Struct({ threads: Schema.Array(Schema.String) })
const Jobs = Schema.StructWithRest(
  Schema.Struct({
    rows: Schema.Array(
      Schema.StructWithRest(Schema.Struct({ name: Schema.String, command: Schema.String, result: Schema.String, outcome: Schema.String }), rest),
    ),
  }),
  rest,
)

/** The most rows an operation gives in one answer, and how many when nothing asks for more: a limit counts the rows shown. */
const limits = {
  activity: 500,
  mails: { most: 500, usual: 50 },
  files: { most: 200, usual: 50 },
  drafts: { most: 200, usual: 50 },
  goals: { most: 200, usual: 50 },
  plans: { most: 100, usual: 20 },
}
const cursorOf = ({ createdAt, id }: File) => `${createdAt}:${id}`

/**
 * A list over many threads shows the rows of the threads its caller reads, and says no number that counts the others. A
 * row of no thread follows the role in its project. A list never refuses a thread it is asked for: it has no rows there.
 * Selected by id: members depends on none of these plugins.
 */
export const makeThreadLists = (options: ThreadReadsOptions): ReadonlyArray<EachContribution> => {
  /** The rows the caller reads, each by its thread, or by its project when it has none. */
  const readable = <Row>(rows: ReadonlyArray<Row>, of: (row: Row) => { readonly thread: string | null; readonly project?: string | null }) =>
    Effect.gen(function* () {
      const places = rows.map(row => ({ row, ...of(row) }))
      const known = yield* options.readableIds([...new Set(places.flatMap(({ thread }) => thread ?? []))])
      const projects = new Set(places.flatMap(({ thread, project = null }) => (thread === null ? [project] : [])))
      const read = new Map(yield* Effect.forEach(projects, project => Effect.map(options.readsProject(project), reads => [project, reads] as const)))

      return places.flatMap(({ row, thread, project = null }) => ((thread === null ? read.get(project) === true : known.has(thread)) ? [row] : []))
    })
  const reads = (thread: string) => Effect.map(options.readableIds([thread]), known => known.has(thread))

  /** A mail is read in the thread it went to, else the one it came from; and by the person who wrote it or got it. */
  const readableMails = <Row extends Mail>(mails: ReadonlyArray<Row>) =>
    Effect.gen(function* () {
      const invocation = yield* CurrentInvocation
      const person = options.subjectOf(invocation)
      const known = yield* options.readableIds([...new Set(mails.flatMap(({ thread, fromThread }) => [thread ?? [], fromThread ?? []].flat()))])
      const isKnown = (thread: string | null) => thread !== null && known.has(thread)

      return mails.filter(
        ({ from, fromThread, to, thread }) =>
          isKnown(thread ?? fromThread) ||
          (from.kind === 'human' && from.id === person) ||
          to === `human:${person}` ||
          (invocation.scope.thread !== undefined && invocation.scope.thread === fromThread && isKnown(fromThread)),
      )
    })
  const work = (operation: string, { most, usual }: { readonly most: number; readonly usual: number }) =>
    narrowed(
      options,
      operation,
      Limited,
      Work,
      (rows, { limit = usual }) =>
        Effect.map(
          readable(rows, ({ threadId }) => ({ thread: threadId })),
          shown => shown.slice(0, limit),
        ),
      asked => ({ ...asked, limit: most }),
    )

  /** A stream whose elements are told apart by who may read them, by the rights of the moment. */
  const watching = (
    operation: string,
    wrap: <E, R>(
      open: (input: Schema.Json) => Stream.Stream<unknown, E, R>,
      input: Schema.Json,
      invocation: Invocation,
    ) => Stream.Stream<unknown, E, R | Kernel>,
  ): EachContribution =>
    contributeEach({
      select: ({ id }) => id === operation,
      build: () => ({
        phase: 'around',
        name: `filter-${operation}`,
        band: 'policy',
        wrap: next => input =>
          Stream.unwrap(
            Effect.gen(function* () {
              const invocation = yield* CurrentInvocation
              const asked = yield* Schema.decodeUnknownEffect(Schema.Json)(input).pipe(Effect.orDie)
              const open = (value: Schema.Json) => {
                const opened = next(value)
                return Stream.isStream(opened) ? opened : Stream.fromEffect(opened)
              }

              return wrap(open, asked, invocation)
            }),
          ),
      }),
    })

  return [
    narrowed(
      options,
      'activity.list',
      Limited,
      Timeline,
      (answer, { limit }) =>
        Effect.map(
          readable(answer.entries, ({ thread, project }) => ({ thread, project })),
          shown => ({
            ...answer,
            entries: shown.slice(0, limit),
            kinds: answer.kinds.map(kind => ({ ...kind, count: shown.filter(entry => entry.kind === kind.kind).length })),
          }),
        ),
      asked => (asked.limit === undefined ? asked : { ...asked, limit: limits.activity }),
    ),

    narrowed(
      options,
      'agents.read',
      MailsInput,
      Schema.Array(Mail),
      (mails, { ids, limit = limits.mails.usual }) => Effect.map(readableMails(mails), shown => (ids === undefined ? shown.slice(0, limit) : shown)),
      asked => (asked.ids === undefined ? { ...asked, limit: limits.mails.most } : asked),
    ),
    // Which mail a short id names depends on who asks, so the answer itself is judged.
    answering(options, 'agents.mail', MailInput, Mail, (run, asked) =>
      Effect.gen(function* () {
        const mail = yield* run(asked)
        if ((yield* readableMails([mail])).length > 0) return mail

        return yield* new OperationDenied({
          operationId: 'agents.mail',
          reason: `there is no message ${asked.id} you may read`,
          by: 'members/access',
          hint: '`notre agents read` shows the ones you do.',
        })
      }),
    ),
    watching('agents.mail.watch', (open, input, invocation) =>
      open(input).pipe(
        Stream.filterEffect(element =>
          Effect.gen(function* () {
            if (yield* options.readsAll(invocation)) return true
            const mail = Schema.decodeUnknownOption(Mail)(element)

            return Option.isSome(mail) && (yield* readableMails([mail.value])).length > 0
          }).pipe(withInvocation(invocation)),
        ),
      ),
    ),

    // A file of no thread is its maker's. The sizes are added up over the files shown.
    answering(options, 'artifacts.list', FilesInput, Files, (run, asked) =>
      Effect.gen(function* () {
        const person = options.subjectOf(yield* CurrentInvocation)
        const limit = asked.limit ?? limits.files.usual
        const answer = (files: ReadonlyArray<File>, next: string | null) => ({
          artifacts: files,
          next,
          totalBytes: files.reduce((total, { size }) => total + size, 0),
        })
        if (asked.thread !== undefined) {
          if (!(yield* reads(asked.thread))) return answer([], null)
          const { artifacts, next } = yield* run(asked)

          return answer(artifacts, next)
        }
        const shownIn = (files: ReadonlyArray<File>) =>
          Effect.map(options.readableIds([...new Set(files.flatMap(({ thread }) => thread ?? []))]), known =>
            files.filter(({ thread, createdBy }) => (thread === null ? createdBy.id === person : known.has(thread))),
          )
        /** One more than asked for, so that there is a next page only when somebody can read something on it. */
        const collect = (cursor: string | undefined, before: ReadonlyArray<File>): Effect.Effect<ReadonlyArray<File>, unknown, Kernel> =>
          Effect.gen(function* () {
            const page = yield* run({ ...asked, limit: limits.files.most, ...(cursor === undefined ? {} : { cursor }) })
            const files = [...before, ...(yield* shownIn(page.artifacts))]

            return page.next === null || files.length > limit ? files : yield* collect(page.next, files)
          })
        const files = yield* collect(asked.cursor, [])
        const shown = files.slice(0, limit)
        const last = shown.at(-1)

        return answer(shown, files.length > limit && last !== undefined ? cursorOf(last) : null)
      }),
    ),

    // The board is the installation's, not a thread's.
    narrowed(options, 'backlog.list', BacklogInput, Backlog, (answer, { thread }) =>
      Effect.gen(function* () {
        const shows = (yield* options.readsProject(null)) && (thread === undefined || (yield* reads(thread)))

        return shows ? answer : { ...answer, items: [] }
      }),
    ),
    narrowed(
      options,
      'drafts.list',
      Limited,
      Drafts,
      ({ drafts }, { limit = limits.drafts.usual }) =>
        Effect.map(
          readable(drafts, ({ thread, project }) => ({ thread, project })),
          shown => ({ drafts: shown.slice(0, limit) }),
        ),
      asked => ({ ...asked, limit: limits.drafts.most }),
    ),
    narrowed(options, 'whiteboard.list', Limited, Boards, ({ boards }) =>
      Effect.map(
        readable(boards, ({ thread, project }) => ({ thread, project })),
        shown => ({ boards: shown }),
      ),
    ),
    work('goals.list', limits.goals),
    work('plans.list', limits.plans),

    // Followed again over the threads still read each time a right is given or taken.
    watching('delegation.subagentsWatch', (open, input, invocation) =>
      Stream.merge(Stream.make(undefined), options.rightsChanged).pipe(
        Stream.mapEffect(() =>
          Effect.gen(function* () {
            const { threads } = yield* Schema.decodeUnknownEffect(Watched)(input).pipe(Effect.orDie)
            if (yield* options.readsAll(invocation)) return threads
            const known = yield* options.readableIds(threads)

            return threads.filter(thread => known.has(thread))
          }).pipe(withInvocation(invocation)),
        ),
        Stream.changesWith((one, other) => one.length === other.length && one.every((thread, at) => thread === other[at])),
        Stream.switchMap(threads => (threads.length === 0 ? Stream.never : open({ threads }))),
      ),
    ),
    // What a command was and said is a tool's input and answer, shown to whoever may approve it. The operation keeps what
    // each caller read, so it is hidden here again for one whose right was taken since.
    narrowed(options, 'delegation.threadBackgroundJobs', Schema.Struct({ threadId: Schema.String }), Jobs, (answer, { threadId }) =>
      Effect.map(options.approvesIn(threadId), whole =>
        whole
          ? answer
          : {
              ...answer,
              rows: answer.rows.map(row => ({ ...row, name: redactedArguments, command: redactedArguments, result: redactedResult, outcome: redactedResult })),
            },
      ),
    ),
  ]
}
