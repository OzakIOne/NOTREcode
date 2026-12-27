import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@notrecode/kernel/invocation'
import { threadsShare } from '@notrecode/members/contracts'
import { Deferred, Effect, Fiber, Ref, Schema, Stream } from 'effect'
import { agentOf, alice, bob, boot, type Calls, dave, everyone, job, root, sceneWith, type Threads } from './thread-scene.ts'

/** A list over many threads shows the rows of the threads its caller reads, and no number that counts the others. */
const prepare = ({ read }: Calls, threads: Threads) =>
  Effect.gen(function* () {
    for (const [title, { id }] of [
      ['Secret', threads.secret],
      ['Shared', threads.shared],
    ] as const) {
      yield* read(alice, 'goals.create', { threadId: id, objective: `${title} goal`, start: false })
      yield* read(alice, 'plans.start', {
        threadId: id,
        plan: { title: `${title} plan`, steps: [{ key: 'gate', condition: { _tag: 'Approval', reason: 'requested-by-user' } }] },
      })
      yield* read(alice, 'drafts.create', { thread: id, title: `${title} draft` })
      yield* read(alice, 'whiteboard.create', { thread: id, title: `${title} board` })
      yield* read(alice, 'artifacts.put', { thread: id, text: `${title} text`, name: `${title} file` })
      yield* read(agentOf(alice), 'agents.send', { to: `thread:${id}`, body: `${title} mail`, wake: false })
    }
  })
const lists = sceneWith(prepare)
const withLists = { also: ['goals', 'plans', 'drafts', 'whiteboard', 'artifacts', 'agent-mail', 'activity', 'backlog', 'delegation'], inProject: true }
const Files = Schema.Struct({
  artifacts: Schema.Array(Schema.Struct({ name: Schema.NullOr(Schema.String), size: Schema.Number })),
  next: Schema.NullOr(Schema.String),
  totalBytes: Schema.Number,
})
const decodeFiles = Schema.decodeUnknownEffect(Files)
const decodeMails = Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ id: Schema.String, body: Schema.String })))
const Timeline = Schema.Struct({
  entries: Schema.Array(Schema.Struct({ kind: Schema.String, thread: Schema.NullOr(Schema.String) })),
  kinds: Schema.Array(Schema.Struct({ kind: Schema.String, count: Schema.Number })),
})
const decodeTimeline = Schema.decodeUnknownEffect(Timeline)

// The first case pays the cold start of the runtime, which took over 10 s on a busy worker (2026-12-26).
describe('a list shows the rows of the threads its caller reads', { timeout: 30_000 }, () => {
  it.live('goals, plans, drafts, boards, files and mails', () =>
    boot(
      Effect.gen(function* () {
        const { said, secret, shared } = yield* lists
        for (const { name, reads, who } of everyone)
          for (const [title, { id }] of [
            ['Secret', secret],
            ['Shared', shared],
          ] as const) {
            const calls: ReadonlyArray<readonly [string, Schema.Json, string]> = [
              ['goals.list', {}, 'goal'],
              ['goals.list', { threadId: id }, 'goal'],
              ['plans.list', {}, 'plan'],
              ['plans.list', { threadId: id }, 'plan'],
              ['drafts.list', {}, 'draft'],
              ['drafts.list', { thread: id }, 'draft'],
              ['whiteboard.list', {}, 'board'],
              ['whiteboard.list', { thread: id }, 'board'],
              ['artifacts.list', {}, 'file'],
              ['artifacts.list', { thread: id }, 'file'],
              ['agents.read', { box: 'all', thread: id }, 'mail'],
            ]
            for (const [operation, input, words] of calls) {
              const answer = yield* said(who, operation, input)
              // An agent’s boxes hold its own mails alone, whatever its person reads.
              const own = operation === 'agents.read' && who.participant.kind === 'agent'
              if (!own)
                assert.strictEqual(answer.includes(`${title} ${words}`), reads.includes(title), `${name}: ${operation} ${JSON.stringify(input)} of ${title}`)
              if (!reads.includes(title)) assert.notInclude(answer, id, `${name}: ${operation} names ${title}`)
            }
          }
      }),
      withLists,
    ),
  )

  it.live('a limit counts the rows shown, and the sizes are those of the files shown', () =>
    boot(
      Effect.gen(function* () {
        const { read, shared } = yield* lists
        // Newer rows of the thread nobody else reads come first in every list.
        const all = yield* read(root, 'artifacts.list', {}).pipe(Effect.flatMap(decodeFiles))
        const shown = yield* read(bob, 'artifacts.list', { limit: 1 }).pipe(Effect.flatMap(decodeFiles))
        assert.deepStrictEqual(
          shown.artifacts.map(({ name }) => name),
          ['Shared file'],
        )
        assert.strictEqual(shown.next, null)
        assert.strictEqual(shown.totalBytes, shown.artifacts[0]?.size)
        assert.isBelow(shown.totalBytes, all.totalBytes)
        const named = yield* read(bob, 'artifacts.list', { thread: shared.id }).pipe(Effect.flatMap(decodeFiles))
        assert.strictEqual(named.totalBytes, shown.totalBytes)
        for (const operation of ['goals.list', 'plans.list', 'drafts.list'])
          assert.include(JSON.stringify(yield* read(bob, operation, { limit: 1 })), 'Shared', operation)
      }),
      withLists,
    ),
  )

  it.live('files are paged over the ones shown', () =>
    boot(
      Effect.gen(function* () {
        const { read, shared } = yield* lists
        for (const name of ['second', 'third']) yield* read(alice, 'artifacts.put', { thread: shared.id, text: name, name })
        const page = (cursor: string | null) =>
          read(bob, 'artifacts.list', { limit: 2, ...(cursor === null ? {} : { cursor }) }).pipe(Effect.flatMap(decodeFiles))
        const first = yield* page(null)
        const second = yield* page(first.next)
        assert.lengthOf(first.artifacts, 2)
        assert.isNotNull(first.next)
        assert.sameMembers(
          [...first.artifacts, ...second.artifacts].map(({ name }) => name),
          ['Shared file', 'second', 'third'],
        )
        assert.isNull(second.next)
      }),
      withLists,
    ),
  )

  it.live('one mail, and the timeline with its numbers', () =>
    boot(
      Effect.gen(function* () {
        const { read, said, secret, shared } = yield* lists
        const mails = yield* read(root, 'agents.read', { box: 'all' }).pipe(Effect.flatMap(decodeMails))
        for (const { name, reads, who } of everyone) {
          if (who.participant.kind === 'human')
            for (const { id, body } of mails) {
              const may = reads.some(title => body.startsWith(title))
              assert.strictEqual((yield* said(who, 'agents.mail', { id })).includes(body), may, `${name}: ${body}`)
            }
          const answer = yield* said(who, 'activity.list', { limit: 500 })
          if (answer === 'OperationDenied') continue
          const { entries, kinds } = yield* read(who, 'activity.list', { limit: 500 }).pipe(Effect.flatMap(decodeTimeline))
          for (const [title, { id }] of [
            ['Secret', secret],
            ['Shared', shared],
          ] as const)
            if (!reads.includes(title)) assert.notInclude(answer, id, `${name}: activity.list names ${title}`)
          if (who !== root)
            for (const { kind, count } of kinds) assert.strictEqual(count, entries.filter(entry => entry.kind === kind).length, `${name}: ${kind}`)
        }
      }),
      withLists,
    ),
  )

  it.live('the board of the installation is read by its members, and by nobody through a thread they do not read', () =>
    boot(
      Effect.gen(function* () {
        const { read, said, secret } = yield* lists
        yield* read(alice, 'backlog.create', { title: 'Sweep the hall' })
        for (const { name, who } of everyone)
          assert.strictEqual((yield* said(who, 'backlog.list')).includes('Sweep the hall'), !['no organization', 'guest'].includes(name), name)
        assert.include(yield* said(bob, 'backlog.list', { thread: secret.id }), '"items":[]')
      }),
      withLists,
    ),
  )

  it.live('a server job that acts for nobody sees every row, and one that acts for a person sees the person’s', () =>
    boot(
      Effect.gen(function* () {
        const { said } = yield* lists
        const forDave = { ...job, participant: { ...job.participant, onBehalfOf: dave.participant } }
        // A plan's row is made from its run, which such a job is refused, so it lists none.
        for (const operation of ['goals.list', 'drafts.list', 'whiteboard.list', 'artifacts.list']) {
          assert.include(yield* said(job, operation), 'Secret', operation)
          const narrowed = yield* said(forDave, operation)
          assert.notInclude(narrowed, 'Secret', operation)
          assert.include(narrowed, 'Shared', operation)
        }
      }),
      withLists,
    ),
  )

  it.live('mails and subagents that are followed come and go with the right to read their thread', () =>
    boot(
      Effect.gen(function* () {
        const { kernel, read, secret, shared } = yield* lists
        const heard = yield* Ref.make<ReadonlyArray<string>>([])
        const follow = (operation: string, input: Schema.Json, until: string) =>
          Effect.gen(function* () {
            const started = yield* Deferred.make<void>()
            const done = yield* kernel.streamEncoded(operation, input).pipe(
              Stream.map(element => JSON.stringify(element)),
              Stream.tap(element =>
                Effect.andThen(
                  Ref.update(heard, all => [...all, element]),
                  Deferred.succeed(started, undefined),
                ),
              ),
              Stream.takeUntil(element => element.includes(until)),
              Stream.runCollect,
              withInvocation(bob),
              Effect.forkScoped,
            )

            return { started, done }
          })
        const subagents = yield* follow('delegation.subagentsWatch', { threads: [secret.id, shared.id] }, secret.id)
        // The first state holds the thread bob reads; the other one follows once it is shared.
        yield* Deferred.await(subagents.started)
        assert.isTrue((yield* Ref.get(heard)).every(element => element.includes(shared.id) && !element.includes(secret.id)))
        yield* kernel.invoke(threadsShare, { thread: secret.id, with: 'bob', rights: ['read'] }).pipe(withInvocation(alice))
        yield* Fiber.join(subagents.done)

        const [first] = yield* read(root, 'agents.read', { box: 'all', thread: shared.id }).pipe(Effect.flatMap(decodeMails))
        assert.isDefined(first)
        const mail = yield* follow('agents.mail.watch', { id: first?.id ?? '' }, 'Shared mail')
        yield* Fiber.join(mail.done)
      }),
      withLists,
    ),
  )
})
