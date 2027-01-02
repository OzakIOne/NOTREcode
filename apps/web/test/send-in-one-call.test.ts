// @vitest-environment happy-dom
import { assert, beforeEach, describe, it } from '@effect/vitest'
import { TurnNotStarted } from '@notrecode/agent-loop/prompt'
import type { Message as ThreadMessage } from '@notrecode/threads/contracts'
import { openThread, ThreadViewMessage, type ThreadViewModel, ThreadViewPart } from '@notrecode/threads/web/thread-view-part'
import { Disconnected } from '@notrecode/transport/client'
import { KernelClient } from '@notrecode/web-plugin/client'
import { Effect, Layer, Schema, Stream } from 'effect'
import { providePageViews } from './fixtures/page-views.ts'

/**
 * A sent message and the start of its turn leave the page in one call. As two, the second waited for the first one's
 * answer: 6.7 s to the reply on a server that answers 3 s late (2026-12-25).
 */

providePageViews()

interface Call {
  readonly operation: string
  readonly key: string
}

/** What a call of the page carries, as far as these cases look: the key of the press. */
const Keyed = Schema.Struct({ idempotencyKey: Schema.String })

const run = { runId: 'run-1', started: true, state: 'running' }

/** A server that answers the calls named here and writes down every one it gets. */
const server = (answers: Readonly<Record<string, Effect.Effect<unknown, unknown>>>) => {
  const calls: Array<Call> = []
  const client = {
    participant: { id: 'local', kind: 'human' },
    invoke: (operation: { readonly id: string }, input: typeof Keyed.Type) =>
      Effect.suspend(() => {
        calls.push({ operation: operation.id, key: input.idempotencyKey })
        return answers[operation.id] ?? Effect.die(`no ${operation.id} in this test`)
      }),
    invokeById: (operation: string) => Effect.die(`no ${operation} in this test`),
    stream: (operation: { readonly id: string }) => Stream.die(`no ${operation.id} in this test`),
    generations: Stream.empty,
    status: Stream.empty,
    nextAttempt: Stream.empty,
    retryNow: Effect.void,
    protocol: Effect.succeed(2),
    backlog: Effect.succeed({ streams: 0, queued: 0 }),
  }
  // SAFETY: the answers are written per operation id, which the client's generic signature cannot say.
  return { calls, layer: ThreadViewPart.layer.pipe(Layer.provideMerge(Layer.succeed(KernelClient, client as unknown as KernelClient['Service']))) }
}

type Step = ReturnType<typeof ThreadViewPart.update>
type Server = ReturnType<typeof server>

/** Runs the step's send against `to`, and gives what it said with the page it left behind. */
const sent = (step: Step, to: Server) =>
  Effect.gen(function* () {
    const command = step.commands.find(each => each._tag === 'Stream' && each.name === 'SendMessage')
    if (command?._tag !== 'Stream') return assert.fail('the step sends no message')
    const said = yield* Stream.runCollect(command.stream).pipe(Effect.provide(to.layer))

    return { said, model: said.reduce((model, message) => ThreadViewPart.update(model, message).model, step.model) }
  })

// The page read the thread's last run on open: it presses into a thread it knows the turn of.
const inThread = (id = 't1') => ({ ...openThread(ThreadViewPart.init().model, id, 'Login', undefined), turnKnown: true })
const pressed = (model: ThreadViewModel) => ThreadViewPart.update({ ...model, draft: 'fix the login' }, ThreadViewMessage.Submitted({}))
const tags = (said: ReadonlyArray<ThreadViewMessage>) => said.map(message => message._tag)
const operations = (to: Server) => to.calls.map(call => call.operation)

/** The server's copy of the message, as the thread's own feed brings it. */
const copy = (key: string): ThreadMessage => ({
  id: 'm1',
  thread: 't1',
  seq: 1,
  parts: [{ _tag: 'Text', text: 'fix the login' }],
  author: { id: 'alice', kind: 'human', installation: null },
  onBehalfOf: null,
  correlationId: key,
  at: 1,
})

beforeEach(() => globalThis.localStorage.clear())

describe('sending a message', () => {
  it.effect('makes one call, which says that the message is there and that its turn runs', () =>
    Effect.gen(function* () {
      const to = server({ 'agent.prompt': Effect.succeed({ messageId: 'm1', seq: 3, ...run, eventsFrom: 7 }) })
      const step = pressed(inThread())
      const { said, model } = yield* sent(step, to)
      assert.deepStrictEqual(to.calls, [{ operation: 'agent.prompt', key: step.model.ownSend?.key ?? '' }])
      assert.deepStrictEqual(tags(said), ['PostedMessage', 'StartedRun'])
      assert.deepStrictEqual([model.runId, model.busy, model.draft, model.error], ['run-1', true, '', ''])
      assert.strictEqual(model.ownSend?.seq, 3, 'its place is known before its copy is read, so it is never drawn last under later answers')
    }),
  )

  it.effect('keeps the message and says why when its turn cannot start', () =>
    Effect.gen(function* () {
      const to = server({
        'agent.prompt': Effect.fail(
          new TurnNotStarted({
            thread: 't1',
            messageId: 'm1',
            cause: { _tag: 'AgentLoopFailure', message: 'The provider refused the request.', hint: 'Check the provider account, then retry the turn.' },
            hint: 'The message is in the thread.',
          }),
        ),
      })
      const { said, model } = yield* sent(pressed(inThread()), to)
      assert.deepStrictEqual(tags(said), ['PostedMessage', 'SendFailed'])
      assert.strictEqual(model.error, 'The provider refused the request. — Check the provider account, then retry the turn.')
      assert.deepStrictEqual([model.draft, model.busy, model.queuing], ['', false, []], 'its words are in the thread, not back in the box')
      assert.lengthOf(to.calls, 1)
    }),
  )

  it.effect('says what refused the start on the agent’s own installation, not that something went wrong', () =>
    Effect.gen(function* () {
      const cause = { _tag: 'OperationFailed', error: { _tag: 'AgentLoopFailure', message: 'The provider refused the request.' } }
      const to = server({ 'agent.prompt': Effect.fail(new TurnNotStarted({ thread: 't1', messageId: 'm1', cause, hint: 'The message is in the thread.' })) })
      const { model } = yield* sent(pressed(inThread()), to)
      assert.include(model.error, 'The provider refused the request.')
    }),
  )

  it.effect('whose answer was lost only has its turn started once the message shows up, under the same key', () =>
    Effect.gen(function* () {
      const lost = server({ 'agent.prompt': Effect.fail(new Disconnected({ message: 'offline' })) })
      const step = pressed(inThread())
      const key = step.model.ownSend?.key ?? ''
      const { said, model } = yield* sent(step, lost)
      assert.deepStrictEqual(tags(said), ['SendUnanswered'])
      assert.deepStrictEqual(
        model.queuing.map(entry => entry.state),
        ['unconfirmed'],
      )

      const back = server({ 'agent.run': Effect.succeed(run) })
      const arrived = ThreadViewPart.update(model, ThreadViewMessage.ReceivedMessages({ event: { _tag: 'Delta', message: copy(key), cursor: 1 } }))
      yield* sent(arrived, back)
      assert.deepStrictEqual(back.calls, [{ operation: 'agent.run', key }])
    }),
  )

  it.effect('whose answer is only late keeps its call when the message shows up, and has its turn started if that call is then lost', () =>
    Effect.gen(function* () {
      const step = pressed(inThread())
      const key = step.model.ownSend?.key ?? ''
      const late = ThreadViewPart.update(step.model, ThreadViewMessage.SendLate({ key })).model
      assert.deepStrictEqual(
        late.queuing.map(entry => entry.state),
        ['unconfirmed'],
      )
      const arrived = ThreadViewPart.update(late, ThreadViewMessage.ReceivedMessages({ event: { _tag: 'Delta', message: copy(key), cursor: 1 } }))
      assert.deepStrictEqual(arrived.model.queuing, [])
      assert.isFalse(
        arrived.commands.some(command => command._tag === 'Stream' && command.name === 'SendMessage'),
        'a second ask would cancel the open one',
      )

      const back = server({ 'agent.run': Effect.succeed(run) })
      yield* sent(ThreadViewPart.update(arrived.model, ThreadViewMessage.SendUnanswered({ key })), back)
      assert.deepStrictEqual(back.calls, [{ operation: 'agent.run', key }])
    }),
  )

  it.effect('goes in two calls to a thread another installation hosts, whose clock is not this server’s', () =>
    Effect.gen(function* () {
      const to = server({ 'messages.send': Effect.succeed(copy('')), 'agent.run': Effect.succeed(run) })
      const { said } = yield* sent(pressed(inThread('notre://did:key:z6Mk/thread/t1')), to)
      assert.deepStrictEqual(operations(to), ['messages.send', 'agent.run'])
      assert.deepStrictEqual(tags(said), ['PostedMessage', 'StartedRun'])
    }),
  )
})
