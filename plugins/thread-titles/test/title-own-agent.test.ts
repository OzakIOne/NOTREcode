import { assert, describe, it } from '@effect/vitest'
import { agentRun } from '@notrecode/agent-loop/contracts'
import { contribute, Verdict } from '@notrecode/kernel/contribution'
import { CurrentInvocation, type Invocation, withInvocation } from '@notrecode/kernel/invocation'
import { Kernel, type KernelShape } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { human } from '@notrecode/kernel-test/invocation'
import { messagesSend, threadsCreate, threadsCreateTemporary, threadsGet, threadsLink, ThreadTitles } from '@notrecode/threads/contracts'
import { Effect, Queue, type Scope } from 'effect'
import { threadsRetitle } from '../src/contracts.ts'
import { withTitleCli } from './title-cli-harness.ts'

const alice = human('alice', { correlationId: 'test' })
const claude: Invocation = {
  participant: { id: 'agent:claude-code', kind: 'agent', onBehalfOf: alice.participant },
  scope: {},
  correlationId: 'claude-answer',
}
const model = 'claude-code/claude-haiku-9-9'
const cliFixture = new URL('./fixtures/fake-title-cli.mjs', import.meta.url).pathname
const generated = 'Generated title by fake Claude Code'

type Settled =
  | { readonly thread: string; readonly renamed: boolean; readonly skipped: string | null; readonly title: string }
  | { readonly thread: string; readonly failed: true }

interface Queues {
  readonly settled: Queue.Queue<Settled>
  readonly temporary: Queue.Queue<string>
}

const probe = (options: Queues) =>
  definePlugin({
    id: 'title-own-agent-probe',
    version: '1.0.0',
    setup: Effect.succeed([
      contribute(threadsRetitle).observe({
        name: 'settled',
        tap: event =>
          event._tag === 'Succeeded'
            ? Queue.offer(options.settled, {
                thread: event.input.thread,
                renamed: event.output.renamed,
                skipped: event.output.skipped,
                title: event.output.title,
              })
            : event._tag === 'Failed'
              ? Queue.offer(options.settled, { thread: event.input.thread, failed: true })
              : Effect.void,
      }),
      contribute(threadsCreateTemporary).observe({
        name: 'temporary',
        tap: event => (event._tag === 'Succeeded' ? Queue.offer(options.temporary, event.output.id) : Effect.void),
      }),
    ]),
  })

const withProbe = <A, E>(use: (kernel: KernelShape, queues: Queues) => Effect.Effect<A, E, Kernel | Scope.Scope>) =>
  Effect.gen(function* () {
    const settled = yield* Queue.unbounded<Settled>()
    const temporary = yield* Queue.unbounded<string>()
    return yield* withTitleCli({ model, cli: { binary: process.execPath, args: [cliFixture] }, plugins: [probe({ settled, temporary })] }, kernel =>
      use(kernel, { settled, temporary }),
    )
  })

/** Refuses every turn Claude Code starts itself, as a spent budget of that agent does, and notes who asked. */
const noStartsBy = (agent: string, askedBy: Queue.Queue<string>) =>
  definePlugin({
    id: 'title-own-agent-guard',
    version: '1.0.0',
    setup: Effect.succeed([
      contribute(agentRun).admit({
        name: 'no-starts-by-agent',
        guard: () =>
          Effect.gen(function* () {
            const { participant } = yield* CurrentInvocation
            yield* Queue.offer(askedBy, participant.id)

            return participant.id === agent ? Verdict.deny('the budget of this agent is spent') : Verdict.allow
          }),
      }),
    ]),
  })

const inThread = (invocation: Invocation, thread: string): Invocation => ({ ...invocation, scope: { thread } })

const send = (kernel: KernelShape, thread: string, text: string, as: Invocation) =>
  kernel.invoke(messagesSend, { thread, parts: [{ _tag: 'Text', text }] }).pipe(withInvocation(as))

const titleOf = (kernel: KernelShape, thread: string) => Effect.map(kernel.invoke(threadsGet, { thread }), found => found.title)

const settledFor = (queue: Queue.Queue<Settled>, thread: string): Effect.Effect<Settled> =>
  Effect.flatMap(Queue.take(queue), event => (event.thread === thread ? Effect.succeed(event) : settledFor(queue, thread)))

const titledThread = (kernel: KernelShape, first: string) =>
  Effect.gen(function* () {
    const thread = yield* kernel.invoke(threadsCreate, { title: ThreadTitles.fromMessage(first) }).pipe(withInvocation(alice))
    yield* send(kernel, thread.id, first, alice)

    return thread
  })

describe('a title generated when the title model’s own agent answered', () => {
  it.live(
    'a thread a person created gets its generated title after Claude Code answers',
    () =>
      withProbe((kernel, queues) =>
        Effect.gen(function* () {
          const thread = yield* titledThread(kernel, 'TITLE_OK_MARKER fix the login redirect loop')
          yield* send(kernel, thread.id, 'The callback drops the session cookie; I fixed the SameSite flag.', inThread(claude, thread.id))
          const settled = yield* settledFor(queues.settled, thread.id)
          assert.deepStrictEqual(settled, { thread: thread.id, renamed: true, skipped: null, title: generated })
          assert.strictEqual(yield* titleOf(kernel, thread.id), generated)
        }),
      ),
    // reason: boots the real runtime and starts the fake title CLI as a real process: about 2 s alone, more on a loaded host.
    20_000,
  )

  it.live(
    'an agent’s subagent thread with a title nobody chose gets its generated title after Claude Code answers',
    () =>
      withProbe((kernel, queues) =>
        Effect.gen(function* () {
          const parent = yield* kernel.invoke(threadsCreate, { title: 'Parent thread' }).pipe(withInvocation(alice))
          const task = 'TITLE_OK_MARKER map the plugin loader and list what it contributes'
          const child = yield* kernel.invoke(threadsCreate, { title: ThreadTitles.fromMessage(task) }).pipe(withInvocation(claude))
          yield* kernel.invoke(threadsLink, { threadId: child.id, parentId: parent.id, kind: 'subagent' }).pipe(withInvocation(inThread(claude, parent.id)))
          const delegation: Invocation = {
            participant: { id: `delegation:${parent.id}`, kind: 'automation', onBehalfOf: claude.participant },
            scope: { thread: parent.id },
            correlationId: 'delegation',
          }
          yield* send(kernel, child.id, task, delegation)
          yield* send(kernel, child.id, 'The loader maps every contribution its plugin declares.', inThread(claude, child.id))
          const settled = yield* settledFor(queues.settled, child.id)
          assert.deepStrictEqual(settled, { thread: child.id, renamed: true, skipped: null, title: generated })
          assert.strictEqual(yield* titleOf(kernel, child.id), generated)
        }),
      ),
    // reason: boots the real runtime and starts the fake title CLI as a real process: about 2 s alone, more on a loaded host.
    20_000,
  )

  it.live(
    'a thread with a given title keeps it and starts no title CLI',
    () =>
      withProbe((kernel, queues) =>
        Effect.gen(function* () {
          const first = 'TITLE_OK_MARKER fix the login page'
          const thread = yield* kernel.invoke(threadsCreate, { title: 'Given title' }).pipe(withInvocation(alice))
          yield* send(kernel, thread.id, first, alice)
          yield* send(kernel, thread.id, 'Fixed the redirect.', inThread(claude, thread.id))
          const settled = yield* settledFor(queues.settled, thread.id)
          assert.deepStrictEqual(settled, { thread: thread.id, renamed: false, skipped: 'named', title: 'Given title' })
          assert.strictEqual(yield* titleOf(kernel, thread.id), 'Given title')
          assert.strictEqual(yield* Queue.size(queues.temporary), 0, 'no title turn ran, so no temporary title thread was made')
        }),
      ),
    // reason: boots the real runtime for one observer call and starts no CLI: about 1 s alone, more on a loaded host.
    20_000,
  )

  it.live(
    'the temporary title thread is removed after the title is generated',
    () =>
      withProbe((kernel, queues) =>
        Effect.gen(function* () {
          const thread = yield* titledThread(kernel, 'TITLE_OK_MARKER fix the login redirect loop')
          yield* send(kernel, thread.id, 'Fixed the SameSite cookie.', inThread(claude, thread.id))
          const settled = yield* settledFor(queues.settled, thread.id)
          assert.deepStrictEqual(settled, { thread: thread.id, renamed: true, skipped: null, title: generated })
          const temporary = yield* Queue.take(queues.temporary)
          const missing = yield* Effect.flip(kernel.invoke(threadsGet, { thread: temporary }))
          assert.strictEqual(missing._tag, 'ThreadNotFound')
        }),
      ),
    // reason: boots the real runtime and starts the fake title CLI as a real process: about 2 s alone, more on a loaded host.
    20_000,
  )

  it.live(
    'a guard that refuses the agent’s turns refuses its title turn too, and the title stays',
    () =>
      Effect.gen(function* () {
        const settled = yield* Queue.unbounded<Settled>()
        const temporary = yield* Queue.unbounded<string>()
        const askedBy = yield* Queue.unbounded<string>()
        const plugins = [probe({ settled, temporary }), noStartsBy(claude.participant.id, askedBy)]
        yield* withTitleCli({ model, cli: { binary: process.execPath, args: [cliFixture] }, plugins }, kernel =>
          Effect.gen(function* () {
            const thread = yield* titledThread(kernel, 'TITLE_OK_MARKER fix the login redirect loop')
            yield* send(kernel, thread.id, 'Fixed the SameSite cookie.', inThread(claude, thread.id))
            yield* settledFor(settled, thread.id)
            assert.strictEqual(yield* Queue.take(askedBy), claude.participant.id)
            assert.strictEqual(yield* titleOf(kernel, thread.id), thread.title)
          }),
        )
      }),
    // reason: boots the real runtime and may start the fake title CLI as a real process: about 2 s alone, more on a loaded host.
    20_000,
  )
})
