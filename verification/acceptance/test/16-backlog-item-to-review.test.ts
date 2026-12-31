import { assert, describe, it } from '@effect/vitest'
import { connect } from '@notrecode/sdk'
import { Effect, FileSystem, Path, Schema, Stream } from 'effect'
import { buildCli, installation, jjEnvironment, jjRepository, notreOk, platform, serve } from './support/installation.ts'

const token = 'backlog-to-review-token'

const Created = Schema.Struct({ id: Schema.String })
const decodeCreated = Schema.decodeUnknownEffect(Created)

/** A kernel generation, as the served connection carries it: `id` grows with every reload. */
const Generation = Schema.Struct({ id: Schema.Number })
const decodeGeneration = Schema.decodeUnknownEffect(Generation)

/** `backlog.watch`: one change per write, and the `Subscribed` line that makes a wait race-free. */
const Change = Schema.Union([
  Schema.Struct({ _tag: Schema.Literal('Subscribed') }),
  Schema.Struct({ _tag: Schema.Literal('Changed'), id: Schema.String, revision: Schema.Number, removed: Schema.Boolean }),
])
const decodeChange = Schema.decodeUnknownEffect(Change)

const Item = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  status: Schema.String,
  attention: Schema.String,
  links: Schema.Array(Schema.Struct({ type: Schema.String, target: Schema.String, relation: Schema.String })),
})
const Activity = Schema.Struct({
  actor: Schema.Struct({ id: Schema.String, kind: Schema.String }),
  kind: Schema.String,
  text: Schema.String,
})
const Detail = Schema.Struct({ item: Item, activity: Schema.Array(Activity) })
const decodeDetail = Schema.decodeUnknownEffect(Detail)

const Run = Schema.Struct({ runId: Schema.String, state: Schema.String })
const decodeRun = Schema.decodeUnknownEffect(Run)

const Review = Schema.Struct({
  id: Schema.String,
  runId: Schema.String,
  agent: Schema.String,
  mode: Schema.String,
  status: Schema.String,
  summary: Schema.String,
})
const decodeReview = Schema.decodeUnknownEffect(Review)
const decodeAccepted = Schema.decodeUnknownEffect(Schema.Struct({ outcomes: Schema.Tuple([Schema.Struct({ review: Review })]) }))

type Client = Awaited<ReturnType<typeof connect>>
type Async = () => Promise<IteratorResult<unknown, void>>

/** `backlog.get` for `id`: the item with its activity, which is where the attribution shows. */
const detailOf = (client: Client, id: string) =>
  Effect.flatMap(
    Effect.promise(() => client.call('backlog.get', { id })),
    answer => decodeDetail(answer),
  )

/**
 * Waits on one `backlog.watch` subscription (no polling) for the first state of `id` that `ready` accepts. The iterator is
 * passed in because every phase waits on the same subscription: closing it between phases would miss a change written
 * while the test was switching over.
 */
const waitFor = (iterate: Async, client: Client, id: string, ready: (detail: typeof Detail.Type) => boolean) =>
  Effect.gen(function* () {
    for (;;) {
      const step = yield* Effect.promise(iterate)
      if (step.done === true) return yield* Effect.die(new Error(`backlog.watch ended before b:${id} was ready`))
      const change = yield* decodeChange(step.value)
      if (change._tag !== 'Subscribed' && change.id !== id) continue
      const detail = yield* detailOf(client, id)
      if (ready(detail)) return detail
    }
  })

/**
 * Criterion 16: a backlog item runs to review on its own. One item, created by a person, starts its own attempt because a
 * trigger watches the creation; the attempt works in its own JJ workspace with the scripted agent, its run is held by the
 * review gate, and only a person's accept ends it — `done`, with the activity naming the agent that did the work and the
 * person who accepted it.
 */
describe('criterion 16: a backlog item runs to review on its own', () => {
  it.live(
    'create → a trigger starts the attempt in its own workspace → the review gate holds the run → a person accepts → the item is done, attributed',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const cli = yield* buildCli
        const scratch = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-acceptance-issue-' })
        const project = path.join(scratch, 'project')
        yield* jjRepository(project, { 'notes.txt': 'hello\n' })
        const where = yield* installation({ project })
        const script = path.join(where.root, 'turns.json')
        // The attempt changes a file and says so: a run that changed nothing opens no review. The gate, not the model, ends the item.
        yield* where.writeText(
          script,
          JSON.stringify([
            { toolCalls: [{ name: 'fs_read', params: { path: 'notes.txt' } }] },
            { toolCalls: [{ name: 'fs_edit', params: { path: 'notes.txt', edits: [{ old: 'hello', new: 'goodbye' }] } }] },
            { text: ['notes.txt says goodbye now.'] },
          ]),
        )
        const env = { ...jjEnvironment, NOTRECODE_SCRIPTED_MODEL: script, NOTRECODE_SECRET_ME: token }
        yield* where.writeConfig({
          // One human identity: the person who creates, decides and reads is the same one throughout. A trigger is created
          // over this connection, as the web UI and `notre triggers create --remote` do.
          server: { tokens: [{ token: 'secret:ME', participant: { id: 'me', kind: 'human' } }], expose: ['@default', 'triggers.create'] },
          plugins: {
            builtin: {
              // The board is off by default; a user turns it on, and item runs then end in a review gate (`reviewMode` human).
              backlog: { enabled: true },
              // `me` owns this installation, not a guest on it: a thread asks before anyone else's agent changes files, and
              // the attempt runs for `me` in a thread the trigger opened.
              members: { config: { owners: ['me'] } },
              // The supervisor re-reads triggers often enough that a trigger made now watches the very next item.
              triggers: { config: { reconcileIntervalMillis: 50 } },
            },
          },
        })

        // The cheapest provider on a fresh home: the scripted one the env var names. Setup writes no
        // `agent-loop.defaultModel` any more (5414f7b0f0: a new thread starts on the connected account's own model), so
        // the setting stays the models plugin's computed default and the turn below is what proves it answers.
        yield* notreOk(cli, where, ['setup', '--yes'], env)
        yield* notreOk(cli, where, ['config', 'set', 'approvals.mode', 'auto-edit'], env)

        // One process hosts the day: the trigger supervisor, the agent loop and the review gate all live in `notre serve`.
        const served = yield* serve(cli, where, env)
        const client = yield* Effect.promise(() => connect(served.wsUrl, { token }))
        yield* Effect.addFinalizer(() => Effect.promise(() => client.close()))
        const generations = client.effect.generations
        if (generations === undefined) return yield* Effect.die(new Error('the served connection carries no generations'))
        const nextGeneration = Stream.toAsyncIterable(generations)[Symbol.asyncIterator]()
        const watch = client.stream('backlog.watch', {})[Symbol.asyncIterator]()
        /** The served kernel reloads once a new trigger makes it observe an operation; its generation is the signal. */
        const reloaded = (after: number) =>
          Effect.gen(function* () {
            for (;;) {
              const step = yield* Effect.promise(() => nextGeneration.next())
              if (step.done === true) return yield* Effect.die(new Error('the generation stream ended'))
              const generation = yield* decodeGeneration(step.value)
              if (generation.id > after) return generation
            }
          }).pipe(Effect.timeout('30 seconds'))

        // 1. The trigger: any finished `backlog.create` starts the item it created. Nothing else names an item id, and the
        //    attempt is told which project to branch from, so it gets its own workspace instead of the caller's tree.
        const before = yield* decodeGeneration((yield* Effect.promise(() => nextGeneration.next())).value)
        const trigger = yield* decodeCreated(
          yield* Effect.promise(() =>
            client.call('triggers.create', {
              name: 'start every new item',
              source: { type: 'operation', config: { operation: 'backlog.create', outcome: 'succeeded' } },
              where: [{ path: 'data.output.id', exists: true }],
              action: { _tag: 'Invoke', operation: 'backlog.start', input: { id: '{{event.data.output.id}}', project, model: 'scripted/default' } },
              rateLimit: { max: 10, perSeconds: 3600 },
            }),
          ),
        )
        assert.isString(trigger.id)
        // The tap that observes `backlog.create` lives in the next generation: creating the item before it would miss it.
        yield* reloaded(before.id)

        // 2. A person creates the item on the served board; the trigger does the rest.
        const item = yield* decodeCreated(yield* Effect.promise(() => client.call('backlog.create', { title: 'Review notes.txt' })))
        const inReview = yield* waitFor(
          () => watch.next(),
          client,
          item.id,
          detail => detail.item.status === 'review',
        ).pipe(Effect.timeout('90 seconds'))
        assert.strictEqual(inReview.item.attention, 'review', 'the board asks a person for the decision')

        // The attempt: its own JJ workspace (never the project root), its thread, its run.
        const attempt = (type: string) => inReview.item.links.find(link => link.type === type && link.relation === 'attempt')?.target ?? ''
        const workspace = attempt('workspace')
        assert.notStrictEqual(workspace, '', 'the attempt records the workspace it works in')
        assert.notStrictEqual(workspace, project, 'the attempt does not work in the project root')
        assert.strictEqual(yield* fs.readFileString(path.join(workspace, 'notes.txt')), 'goodbye\n', 'the attempt changed its own checkout of the project')
        assert.strictEqual(yield* fs.readFileString(path.join(project, 'notes.txt')), 'hello\n', 'the project copy is untouched')
        const runId = attempt('run')
        assert.notStrictEqual(runId, '', 'the attempt records its run')

        // 3. The review gate holds the run, and the scripted agent's turn is what it is holding.
        const reviewId = attempt('review')
        assert.notStrictEqual(reviewId, '', 'the attempt ends in a review gate')
        const review = yield* decodeReview(yield* Effect.promise(() => client.call('reviews.get', { reviewId })))
        assert.strictEqual(review.runId, runId, 'the review holds this attempt, not another run')
        assert.strictEqual(review.agent, 'default', 'the review is of the agent that worked')
        assert.strictEqual(review.mode, 'human', 'an item run is gated for a person, not for the agent itself')
        assert.strictEqual(review.status, 'pending')
        assert.include(review.summary, 'says goodbye now', 'the scripted agent ran its turn in that workspace')
        const held = yield* decodeRun(yield* Effect.promise(() => client.call('runs.get', { runId })))
        assert.strictEqual(held.state, 'waiting', 'the run waits on the gate instead of completing')
        assert.notInclude(
          inReview.activity.map(entry => entry.text),
          `accepted ${reviewId}`,
          'nothing is decided before a person decides',
        )

        // 4. A person accepts it. Only then does the item end done — naming the agent that did the work and the person who
        //    accepted it.
        const {
          outcomes: [accepted],
        } = yield* decodeAccepted(yield* Effect.promise(() => client.call('reviews.accept', { reviewIds: [reviewId] })))
        assert.strictEqual(accepted.review.status, 'accepted')
        const done = yield* waitFor(
          () => watch.next(),
          client,
          item.id,
          detail => detail.item.status === 'done',
        ).pipe(Effect.timeout('90 seconds'))
        assert.strictEqual(done.item.attention, 'none')
        const lines = done.activity.map(entry => `${entry.actor.id} (${entry.actor.kind}): ${entry.kind} ${entry.text}`)
        assert.isTrue(
          done.activity.some(entry => entry.text === 'claimed by scripted/default to start work'),
          `an activity line names the agent that worked (${JSON.stringify(lines)})`,
        )
        assert.isTrue(
          done.activity.some(entry => entry.actor.id === 'me' && entry.actor.kind === 'human' && entry.text === `accepted ${reviewId}`),
          `an activity line names the person who accepted (${JSON.stringify(lines)})`,
        )
        assert.isTrue(
          done.activity.some(entry => entry.text.endsWith('→ done') && entry.text.includes('accepted by me')),
          `the move to done is attributed to that person (${JSON.stringify(lines)})`,
        )
        assert.includeMembers(
          done.activity.map(entry => entry.kind),
          ['created', 'claimed', 'linked', 'moved', 'review'],
        )
        const completed = yield* decodeRun(yield* Effect.promise(() => client.call('runs.get', { runId })))
        assert.strictEqual(completed.state, 'completed', 'the accept released the held run')
      }).pipe(Effect.scoped, Effect.provide(platform)),
    // `notre serve`, a trigger fire, a JJ workspace, one scripted turn with an edit and a review decision.
    120_000,
  )
})
