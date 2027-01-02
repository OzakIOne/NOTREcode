import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { CurrentInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { human } from '@notrecode/kernel-test/invocation'
import { local } from '@notrecode/runtime'
import { agentRedactionPlugin } from '@notrecode/threads'
import { messagesList, messagesSend, threadsCreate } from '@notrecode/threads/contracts'
import { ConfigProvider, Deferred, Effect, FileSystem, Layer, Option, Ref, Schema, Stream, Tracer } from 'effect'
import { CliSubagentCheck } from '../src/cli-subagent-check.ts'
import { delegationPageTurnChildren, delegationSubagentsWatch, delegationThreadBackgroundJobs, delegationThreadSubagents } from '../src/contracts.ts'
import { delegationPlugin } from '../src/plugin.ts'

/** Counts the messages every `messages.list` hands out. */
const counting = (read: Ref.Ref<number>) =>
  definePlugin({
    id: 'fixture-message-count',
    version: '1.0.0',
    setup: Effect.succeed([
      contribute(messagesList).around({
        name: 'count-messages',
        wrap: next => input => Effect.tap(next(input), page => Ref.update(read, count => count + page.messages.length)),
      }),
    ]),
  })

/** A span attribute as the check and its ledger write them: a name, a count, a yes or a no. */
type Attribute = string | number | boolean | null

/** What a span of the check holds, parsed rather than assumed. */
const Attributes = Schema.Record(Schema.String, Schema.NullOr(Schema.Union([Schema.String, Schema.Number, Schema.Boolean])))
const decodeAttributes = Schema.decodeUnknownOption(Attributes)

/** One span a call left: its name, its parent's name, and the attributes it ended with. */
interface Recorded {
  readonly name: string
  readonly parent: string | null
  readonly attributes: Readonly<Record<string, Attribute>>
}

/** The name of the span a child sits under, `null` at the root and for one another process made. */
const parentName = (parent: Option.Option<Tracer.AnySpan>): string | null =>
  Option.getOrNull(Option.map(parent, span => (span._tag === 'Span' ? span.name : null)))

/** Keeps every span made under it, and what a test asked to read of them. */
const recording = () => {
  const made: Array<Tracer.NativeSpan> = []
  const tracer = Tracer.make({
    span: options => {
      const span = new Tracer.NativeSpan(options)
      made.push(span)

      return span
    },
  })

  return {
    tracer,
    /** What the check left, each statement `effect/sql` names `sqlite` beside it. */
    spans: (): ReadonlyArray<Recorded> =>
      made
        .filter(span => span.name !== 'sqlite')
        .map(span => ({
          name: span.name,
          parent: parentName(span.parent),
          attributes: Option.getOrElse(decodeAttributes(Object.fromEntries(span.attributes)), () => ({})),
        })),
  }
}

/** The attributes a test asked for alone: the ledger puts its own timings beside them, and those change every run. */
const picked = (spans: ReadonlyArray<Recorded>, keys: ReadonlyArray<string>) =>
  spans.map(span => ({
    name: span.name,
    parent: span.parent,
    attributes: Object.fromEntries(keys.filter(key => key in span.attributes).map(key => [key, span.attributes[key]] as const)),
  }))

/** An address this installation hides from agents alone: no secret by its shape, so a person reads it. */
const address = 'db-7.example'

/** The delegation plugin on a scratch home, with the messages its reads were handed. */
const withDelegation = <A, E>(use: (read: Ref.Ref<number>) => Effect.Effect<A, E, Kernel>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const home = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-subagent-reads-' })
    const read = yield* Ref.make(0)
    const runtime = local({
      project: null,
      pluginLoad: 'off',
      builtins: distribution => distribution.filter(entry => ['threads', 'runs', 'usage', 'catch-up', 'triggers'].includes(entry.id)),
      plugins: [delegationPlugin(), agentRedactionPlugin({ patterns: [/\bdb-\d+\.example\b/g] }), counting(read)],
    })
    const environment = Layer.mergeAll(NodeServices.layer, ConfigProvider.layer(ConfigProvider.fromEnv({ env: { NOTRECODE_HOME: home } })))

    return yield* use(read).pipe(
      Effect.provideService(CurrentInvocation, human('alice', { correlationId: 'test' })),
      Effect.provide(runtime.pipe(Layer.provide(environment))),
    )
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))

/** A thread holding this many plain messages. */
const plainThread = (length: number) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const thread = yield* kernel.invoke(threadsCreate, { title: 'plain' })
    yield* Effect.forEach(
      Array.from({ length }, (_, index) => `message ${index}`),
      value => kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: value }] }),
      { discard: true },
    )

    return thread.id
  })

describe("a thread's subagent list", () => {
  // 2026-12-24: every change of a thread read its newest 1,000 messages again to learn it had started no CLI subagent.
  it.live(
    'reads no more than the newest message of a thread that started no CLI subagent',
    () =>
      withDelegation(read =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const threadId = yield* plainThread(20)
          yield* Ref.set(read, 0)
          const listed = yield* kernel.invoke(delegationThreadSubagents, { threadId })
          assert.strictEqual(listed.count, 0)
          assert.isAtMost(yield* Ref.get(read), 1)
        }),
      ),
    // Boots the local runtime.
    15_000,
  )
})

describe('the subagents of the threads several pages show', () => {
  // 2026-12-25: every open page read the same threads for itself, 472 thread state reads in 45 minutes.
  it.live(
    'a second page on a thread gets its answer without a read of its own',
    () =>
      withDelegation(read =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const threadId = yield* plainThread(5)
          const page = Effect.gen(function* () {
            const first = yield* Deferred.make<number>()
            yield* kernel.stream(delegationSubagentsWatch, { threads: [threadId] }).pipe(
              Stream.runForEach(event => Deferred.succeed(first, event.answer.count)),
              Effect.forkScoped,
            )

            return yield* Deferred.await(first)
          })
          yield* Ref.set(read, 0)
          assert.strictEqual(yield* page, 0)
          const alone = yield* Ref.get(read)
          assert.isAbove(alone, 0, 'the first page reads the thread')
          assert.strictEqual(yield* page, 0)
          assert.strictEqual(yield* Ref.get(read), alone, 'the second page, open beside it, reads nothing')
        }).pipe(Effect.scoped),
      ),
    // Boots the local runtime.
    15_000,
  )
})

describe("a page of turns' subagents", () => {
  // 2026-12-24: every facts poll read a thread back to the oldest turn drawn, though it had started no CLI subagent.
  it.live(
    'reads only the newest message while the thread started no CLI subagent, and lists one that starts later',
    () =>
      withDelegation(read =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const threadId = yield* plainThread(60)
          const page = Effect.gen(function* () {
            yield* Ref.set(read, 0)
            const rows = yield* kernel.invoke(delegationPageTurnChildren, { threadId, runIds: ['r-1'] })

            return { names: rows.map(row => row.name), read: yield* Ref.get(read) }
          })
          assert.deepStrictEqual(yield* page, { names: [], read: 1 })
          assert.deepStrictEqual(yield* page, { names: [], read: 1 }, 'the second read looks at nothing it looked at before')

          yield* kernel.invokeEncoded(messagesSend.id, {
            thread: threadId,
            parts: [
              { _tag: 'Extension', kind: 'agent.step', data: { runId: 'r-1', step: 0 } },
              { _tag: 'ToolCall', callId: 'call-1', tool: 'Agent', input: { description: 'Count the apples' } },
              {
                _tag: 'Extension',
                kind: 'agent.subagent',
                data: { parent: 'call-1', activity: { _tag: 'Started', background: false, name: 'Count the apples', task: null, model: null } },
              },
            ],
          })
          // The marker sits behind the newest message by the time the page asks again.
          yield* kernel.invoke(messagesSend, { thread: threadId, parts: [{ _tag: 'Text', text: 'after' }] })
          assert.deepStrictEqual((yield* page).names, ['Count the apples'])
          assert.deepStrictEqual(yield* page, { names: ['Count the apples'], read: 2 })
          yield* kernel.invoke(messagesSend, { thread: threadId, parts: [{ _tag: 'Text', text: 'later' }] })
          assert.deepStrictEqual(yield* page, { names: ['Count the apples'], read: 3 })
        }),
      ),
    // Boots the local runtime.
    15_000,
  )
})

describe("a thread's background jobs", () => {
  // 2026-12-23: an open page asks after every tool call, and each time the newest 300 messages were read whole.
  it.live(
    'reads what came since the last look, and still sees a job start and end',
    () =>
      withDelegation(read =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const threadId = yield* plainThread(40)
          const jobs = Effect.gen(function* () {
            yield* Ref.set(read, 0)
            const { rows } = yield* kernel.invoke(delegationThreadBackgroundJobs, { threadId })

            return { marks: rows.map(row => `${row.name} ${row.mark}`), read: yield* Ref.get(read) }
          })
          const send = (...parts: ReadonlyArray<Schema.Json>) => kernel.invokeEncoded(messagesSend.id, { thread: threadId, parts })
          assert.deepStrictEqual(yield* jobs, { marks: [], read: 40 })
          assert.deepStrictEqual(yield* jobs, { marks: [], read: 1 }, 'nothing new: only the last message known')

          yield* send({ _tag: 'ToolCall', callId: 'c1', tool: 'Bash', input: { command: 'build', run_in_background: true } })
          // No run is active here, so nobody can report its end.
          assert.deepStrictEqual(yield* jobs, { marks: ['build unknown'], read: 2 })

          yield* send({ _tag: 'ToolResult', callId: 'c1', output: { status: 'completed', summary: 'done' }, isError: false })
          assert.deepStrictEqual(yield* jobs, { marks: ['build passed'], read: 2 })
        }),
      ),
    // Boots the local runtime.
    15_000,
  )

  // 2026-12-25: what a look remembers is kept per caller, because an agent is not shown every text a person reads.
  it.live(
    'never shows an agent a text only a person may read, nor a person the hidden text, whoever asks first, and a key to neither',
    () =>
      withDelegation(() =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const key = `sk-${'x'.repeat(20)}`
          const forPerson = `deploy --token [REDACTED] --to ${address}`
          const forAgent = 'deploy --token [REDACTED] --to [redacted]'
          const commandFor = (threadId: string) => Effect.map(kernel.invoke(delegationThreadBackgroundJobs, { threadId }), ({ rows }) => rows[0]?.name)
          const asAgent = Effect.provideService(CurrentInvocation, {
            participant: { id: 'agent:reader', kind: 'agent', onBehalfOf: human('alice').participant },
            scope: {},
            correlationId: 'test',
          })
          const started = Effect.gen(function* () {
            const threadId = yield* plainThread(1)
            const input = { command: `deploy --token ${key} --to ${address}`, run_in_background: true }
            yield* kernel.invoke(messagesSend, { thread: threadId, parts: [{ _tag: 'ToolCall', callId: 'deploy', tool: 'Bash', input }] })

            return threadId
          })

          const personFirst = yield* started
          assert.strictEqual(yield* commandFor(personFirst), forPerson)
          assert.strictEqual(yield* commandFor(personFirst).pipe(asAgent), forAgent)

          const agentFirst = yield* started
          assert.strictEqual(yield* commandFor(agentFirst).pipe(asAgent), forAgent)
          assert.strictEqual(yield* commandFor(agentFirst), forPerson)
        }),
      ),
    // Boots the local runtime.
    15_000,
  )
})

describe('the span a CLI subagent check leaves', () => {
  // 2027-01-02: a server stop named the check in this file and could not tell its read from a busy machine.
  it.live(
    'names the check and each read under it, with the thread and what it read',
    () =>
      withDelegation(() =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const thread = yield* kernel.invoke(threadsCreate, { title: 'started one' })
          yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: 'before' }] })
          // The marker a CLI subagent leaves in its parent's transcript, as the runtime posts it.
          yield* kernel.invokeEncoded(messagesSend.id, {
            thread: thread.id,
            parts: [
              { _tag: 'Extension', kind: 'agent.step', data: { runId: 'run-1', step: 0 } },
              { _tag: 'ToolCall', callId: 'call-1', tool: 'Agent', input: { description: 'Count the apples' } },
              {
                _tag: 'Extension',
                kind: 'agent.subagent',
                data: { parent: 'call-1', activity: { _tag: 'Started', background: false, name: 'Count the apples', task: null, model: null } },
              },
            ],
          })
          yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: 'after' }] })
          const { tracer, spans } = recording()
          const startedAt = yield* CliSubagentCheck.make().last(thread.id).pipe(Effect.provideService(Tracer.Tracer, tracer))
          assert.isAbove(startedAt, 0, 'the check found the start of a CLI subagent')

          assert.deepStrictEqual(picked(spans(), ['thread', 'rows', 'found', 'read']), [
            { name: 'cli subagents check', parent: null, attributes: { thread: thread.id, rows: 2, found: true } },
            { name: 'cli subagents read', parent: 'cli subagents check', attributes: { thread: thread.id, read: 'newest' } },
            { name: 'cli subagents read', parent: 'cli subagents check', attributes: { thread: thread.id, read: 'since' } },
          ])
        }),
      ),
    // Boots the local runtime.
    15_000,
  )

  it.live(
    'answers none for a thread that started none, one span per check, and reads its newest message alone once known',
    () =>
      withDelegation(() =>
        Effect.gen(function* () {
          const threadId = yield* plainThread(2)
          const { tracer, spans } = recording()
          const check = CliSubagentCheck.make()
          const none = check.none(threadId).pipe(Effect.provideService(Tracer.Tracer, tracer))
          const keys = ['thread', 'rows', 'found', 'read']
          assert.isTrue(yield* none, 'a thread that started none answers true')
          assert.deepStrictEqual(picked(spans(), keys), [
            { name: 'cli subagents check', parent: null, attributes: { thread: threadId, rows: 1, found: false } },
            { name: 'cli subagents read', parent: 'cli subagents check', attributes: { thread: threadId, read: 'newest' } },
            { name: 'cli subagents read', parent: 'cli subagents check', attributes: { thread: threadId, read: 'since' } },
          ])
          assert.isTrue(yield* none, 'and the second look answers the same')
          assert.deepStrictEqual(picked(spans(), keys).slice(3), [
            { name: 'cli subagents check', parent: null, attributes: { thread: threadId, rows: 1, found: false } },
            { name: 'cli subagents read', parent: 'cli subagents check', attributes: { thread: threadId, read: 'newest' } },
          ])
        }),
      ),
    // Boots the local runtime.
    15_000,
  )
})
