import { assert, describe, it } from '@effect/vitest'
import { OperationDenied, type WireError } from '@notrecode/kernel/errors'
import { KernelClient } from '@notrecode/web-plugin/client'
import { pageSettings } from '@notrecode/web-plugin/page-settings'
import { Effect, Schema, Stream } from 'effect'
import { type Message, modelChangePartKind } from '../src/contracts.ts'
import { openThread, Recording, ThreadViewMessage, type ThreadViewModel, ThreadViewPart } from '../src/ui/thread-view-part.ts'

/**
 * Ask a41krges: the message box names the model a turn of this thread runs on. The server decides it (the thread's own
 * pick, else the model it last answered on, else "Use for new threads"), so the page asks that one answer, and asks again
 * when the thread records that it moved to another model.
 */

const answered = { model: 'claude-code/claude-opus-5-6', account: null, effort: 'high' as const }

const refused = new OperationDenied({ operationId: 'models.route.get', reason: 'not here', by: 'test' })

const client = (route: Effect.Effect<Schema.Json, WireError>, asked: Array<unknown>) =>
  KernelClient.of({
    participant: { id: 'sam', kind: 'human' },
    invoke: () => Effect.die('the route is read by operation id'),
    invokeById: (operation, input) => {
      if (operation !== 'models.route.get') return Effect.die(`${operation} is not asked for`)
      asked.push(input)
      return route
    },
    stream: () => Stream.die('no stream is read'),
    generations: Stream.empty,
    status: Stream.empty,
    nextAttempt: Stream.empty,
    retryNow: Effect.void,
    protocol: Effect.succeed(2),
    backlog: Effect.succeed({ streams: 0, queued: 0 }),
  })

const opened = () => openThread(ThreadViewPart.init().model, 't1', 'Started by an agent', undefined)

/** The first message the page's own route subscription yields. */
const firstRoute = (model: ThreadViewModel, connection: ReturnType<typeof client>) => {
  const subscription = ThreadViewPart.subscriptions(model, message => message).find(each => each.key.split(':')[0] === 'modelRoute')
  if (subscription === undefined) return Effect.die('the page reads no model route')
  return Stream.runHead(subscription.stream).pipe(
    Effect.provideService(KernelClient, connection),
    Effect.map(head => ({ key: subscription.key, head })),
  )
}

const row = (seq: number, parts: Message['parts']): Message => ({
  id: `m${seq}`,
  thread: 't1',
  seq,
  parts,
  author: { id: 'agent:claude-code', kind: 'agent', installation: null },
  onBehalfOf: null,
  correlationId: `c${seq}`,
  at: seq,
})

const received = (model: ThreadViewModel, message: Message) =>
  ThreadViewPart.update(
    model,
    Schema.decodeUnknownSync(ThreadViewMessage)({ _tag: 'ReceivedMessages', event: { _tag: 'Delta', thread: 't1', message, cursor: message.seq } }),
  ).model

const moved = {
  from: { model: 'claude-opus-5-6', provider: 'claude-code', effort: 'high' },
  to: { model: 'claude-haiku-5-5', provider: 'claude-code', effort: null },
  reason: 'selected',
  by: null,
  detail: null,
  runId: null,
}

describe('the model the message box names', () => {
  it.effect('is the server’s one answer for the thread', () =>
    Effect.gen(function* () {
      const asked: Array<unknown> = []
      const { head } = yield* firstRoute(opened(), client(Effect.succeed(answered), asked))
      assert(head._tag === 'Some' && head.value._tag === 'ReceivedModelRoute')
      assert.deepStrictEqual(head.value.route, answered)
      assert.strictEqual(head.value.why, 'opened')
      assert.deepStrictEqual(asked, [{ target: { _tag: 'Thread', thread: 't1' } }])
      assert.include(
        Recording.streams(opened()).map(stream => stream.operation),
        'models.route.get',
        'a recording names the same read',
      )
    }),
  )

  it.effect('is the saved setting when the server cannot answer', () =>
    Effect.gen(function* () {
      const before = pageSettings.of()
      yield* Effect.acquireRelease(
        Effect.sync(() => pageSettings.provide({ ...before, thread: () => Effect.succeed({ ...answered, effort: 'low' as const }) })),
        () => Effect.sync(() => pageSettings.provide(before)),
      )
      const { head } = yield* firstRoute(opened(), client(Effect.fail(refused), []))
      assert(head._tag === 'Some' && head.value._tag === 'ReceivedModelRoute')
      assert.deepStrictEqual(head.value.route, { ...answered, effort: 'low' as const })
    }).pipe(Effect.scoped),
  )

  it.effect('is read again when the thread records another model, and not for any other message', () =>
    Effect.gen(function* () {
      const connection = client(Effect.succeed(answered), [])
      const start = opened()
      const first = yield* firstRoute(start, connection)
      const talked = received(start, row(1, [{ _tag: 'Text', text: 'done' }]))
      assert.strictEqual((yield* firstRoute(talked, connection)).key, first.key, 'a message changes nothing')
      const after = yield* firstRoute(received(talked, row(2, [{ _tag: 'Extension', kind: modelChangePartKind, data: moved }])), connection)
      assert.notStrictEqual(after.key, first.key)
      assert(after.head._tag === 'Some' && after.head.value._tag === 'ReceivedModelRoute')
      assert.strictEqual(after.head.value.why, 'moved')
      assert.strictEqual(ThreadViewPart.update(talked, after.head.value).model.route?.model, answered.model, 'it replaces the model a box nobody touched names')
    }),
  )

  it.effect('stays a person’s unsent pick when the thread moves by itself, until a route is written on the thread', () =>
    Effect.gen(function* () {
      const pick = { agent: 'claude-code', model: 'claude-code/claude-haiku-5-5', account: '', accountName: '', effort: '' }
      const picked = ThreadViewPart.update(opened(), ThreadViewMessage.RoutePicked(pick)).model
      const running = received(picked, row(1, [{ _tag: 'Extension', kind: modelChangePartKind, data: moved }]))
      const { head } = yield* firstRoute(running, client(Effect.succeed(answered), []))
      assert(head._tag === 'Some' && head.value._tag === 'ReceivedModelRoute')
      const kept = ThreadViewPart.update(running, head.value).model
      assert.strictEqual(kept.route?.model, pick.model, 'the running turn’s model change leaves the pick')
      assert.strictEqual(kept.agent.model, pick.model)
      const written = ThreadViewPart.update(kept, { ...head.value, why: 'written' }).model
      assert.strictEqual(written.route?.model, answered.model, 'a route written on the thread wins')
      const later = { ...head.value, route: { ...answered, model: 'claude-code/claude-sonnet-5-6' } }
      assert.strictEqual(ThreadViewPart.update(written, later).model.route?.model, later.route.model, 'the box follows the thread again')
    }),
  )

  for (const { own, model } of [
    { own: false, model: 'claude-code/claude-haiku-5-5' },
    { own: true, model: answered.model },
  ])
    it.live(`${own ? 'gives way to' : 'keeps a pick over'} a route written ${own ? 'on this thread' : 'elsewhere'}`, () =>
      Effect.gen(function* () {
        const before = pageSettings.of()
        yield* Effect.acquireRelease(
          Effect.sync(() => pageSettings.provide({ ...before, threadSets: () => Effect.succeed(own) })),
          () => Effect.sync(() => pageSettings.provide(before)),
        )
        const connection = KernelClient.of({
          ...client(Effect.succeed(answered), []),
          stream: operation =>
            operation.id === 'config.changes'
              ? Stream.fromEffect(Schema.decodeUnknownEffect(operation.output)({ key: 'agent-loop.modelRoute' }).pipe(Effect.orDie))
              : Stream.die(`${operation.id} is not read`),
        })
        const pick = { agent: 'claude-code', model: 'claude-code/claude-haiku-5-5', account: '', accountName: '', effort: '' }
        const start = ThreadViewPart.update(opened(), ThreadViewMessage.RoutePicked(pick)).model
        const subscription = ThreadViewPart.subscriptions(start, message => message).find(each => each.key.split(':')[0] === 'modelRoute')
        assert(subscription !== undefined)
        const read = yield* subscription.stream.pipe(Stream.take(2), Stream.runCollect, Effect.provideService(KernelClient, connection))
        assert.strictEqual(read.length, 2, 'read at the opening and after the write')
        const end = read.reduce((view, message) => ThreadViewPart.update(view, message).model, start)
        assert.strictEqual(end.route?.model, model)
      }).pipe(Effect.scoped),
    )
})
