import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, beforeAll, describe, it } from '@effect/vitest'
import { threadsGet, ThreadNotFound } from '@notrecode/threads/contracts'
import { Effect } from 'effect'
import { type ChatEvent, connectLocal, errorHint, type NotrecodeClient, OperationFailed, ResolutionError } from '../src/index.ts'
import { attempt, greeting, scoped, scratch } from './harness.ts'

/** The first runtime a worker boots loads every built-in, seconds on a loaded host; it is paid here, not by the first case. */
const firstBoot = Effect.gen(function* () {
  const dirs = yield* scratch
  const client = yield* scoped(() => connectLocal({ home: dirs.home, project: null, capabilities: ['models', 'agent-loop'], scripted: [] }))
  yield* attempt(() => client.participant())
}).pipe(Effect.scoped, Effect.provide(NodeServices.layer))

describe('connectLocal', () => {
  beforeAll(() => Effect.runPromise(firstBoot), 60_000)

  it('types calls by contract, by namespace and by registered id', () => {
    // Never runs: the assertions are the compiler's (pnpm run typecheck).
    const typed = (client: NotrecodeClient) => [
      // @ts-expect-error title is required by threads.create's generated input type
      client.call('threads.create', {}),
      // @ts-expect-error a title is a string
      client.threads.create({ title: 1 }),
      // @ts-expect-error messages.watch streams: it is not a Promise
      client.messages.watch({ thread: 't' }).then,
      client.tools.list(),
      client.call('some.plugin.op', { any: 'json' }),
    ]
    assert.isFunction(typed)
  })

  it.layer(NodeServices.layer)(it => {
    it.effect(
      'boots on the first call, creates a thread and runs a scripted chat with live events',
      () =>
        Effect.gen(function* () {
          const dirs = yield* scratch
          const client = yield* scoped(() =>
            connectLocal({ home: dirs.home, project: null, capabilities: ['models', 'agent-loop'], scripted: [...greeting, { text: ['Second.'] }] }),
          )
          assert.strictEqual(client.channel, 'local')
          assert.deepStrictEqual(yield* attempt(() => client.participant()), { id: 'local', kind: 'human' })

          const thread = yield* attempt(() => client.threads.create({ title: 'From a script' }))
          assert.deepInclude(thread.createdBy, { id: 'local', kind: 'human' }, 'local calls run as the configured participant')

          const events: Array<ChatEvent> = []
          const result = yield* attempt(() => client.chat(thread.id, 'Say hello', { onEvent: event => events.push(event) }))
          assert.deepInclude(result, { threadId: thread.id, state: 'completed', text: 'Hello from the agent.' })
          assert.deepStrictEqual(
            events.flatMap(event => (event._tag === 'TextDelta' ? [event.delta] : [])),
            ['Hello ', 'from the agent.'],
            'text deltas stream to onEvent',
          )
          assert.isTrue(events.some(event => event._tag === 'TurnFinished'))
          assert.deepStrictEqual(
            events.flatMap(event => (event._tag === 'Message' ? [event.message.seq] : [])),
            result.messages.map(message => message.seq),
            'every stored reply is also emitted, in order',
          )

          const fresh = yield* attempt(() => client.chat('new', 'Again'))
          assert.notStrictEqual(fresh.threadId, thread.id)
          assert.strictEqual(fresh.text, 'Second.')
          assert.strictEqual((yield* attempt(() => client.threads.get({ thread: fresh.threadId }))).title, 'Again')

          const listed = yield* attempt(() => client.call('threads.list', {}))
          assert.sameMembers(
            listed.threads.map(entry => entry.id),
            [thread.id, fresh.threadId],
            'a call by id returns the encoded output, typed from the generated registry',
          )
          const tools = yield* attempt(() => client.tools.list())
          assert.include(
            tools.tools.map(tool => tool.operation),
            'threads.create',
          )
        }).pipe(Effect.scoped),
      // Boots a runtime with SQLite and the agent loop and runs two scripted turns: about 1 s on a loaded machine.
      10_000,
    )

    it.effect('rejects with the typed error and a recovery hint', () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* dirs.writeInstallation({ plugins: { builtin: { 'agent-loop': { enabled: false } } } })
        const client = yield* scoped(() => connectLocal({ home: dirs.home, project: null, capabilities: [], onlyBuiltins: ['threads', 'agent-loop'] }))

        const missing = yield* Effect.flip(attempt(() => client.call(threadsGet, { thread: 'nope' })))
        assert.instanceOf(missing, ThreadNotFound, 'a contract call fails with the operation’s own class')
        assert.strictEqual(errorHint({ error: missing, channel: 'sdk' }), missing.hint)

        const encoded = yield* Effect.flip(attempt(() => client.call('threads.get', { thread: 'nope' })))
        assert.instanceOf(encoded, OperationFailed, 'a call by id wraps the encoded error like the kernel boundary')
        assert.deepInclude(encoded.error, { _tag: 'ThreadNotFound', thread: 'nope' })
        assert.include(errorHint({ error: encoded, channel: 'sdk' }), 'thread')

        const unknown = yield* Effect.flip(attempt(() => client.call('agent.run', { threadId: 'x' })))
        assert.instanceOf(unknown, ResolutionError, 'the agent loop is off')
        assert.include(errorHint({ error: unknown, channel: 'sdk' }), 'Enable the plugin')
      }).pipe(Effect.scoped),
    )

    it.effect('onlyBuiltins boots the named built-ins and what they require, and the configuration still turns one off', () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* dirs.writeInstallation({ plugins: { builtin: { inbox: { enabled: false } } } })
        const open = (onlyBuiltins: ReadonlyArray<string>) =>
          scoped(() => connectLocal({ home: dirs.home, project: null, capabilities: ['models', 'agent-loop'], onlyBuiltins }))

        const client = yield* open(['agent-loop', 'inbox'])
        const info = yield* attempt(() => client.call('runtime.info', {}))
        assert.includeMembers([...info.plugins.builtin], ['agent-loop', 'threads', 'runs', 'models'], 'the named one, and what its manifest requires')
        assert.notInclude(info.plugins.builtin, 'goals', 'an enabled built-in nobody named')
        assert.notInclude(info.plugins.builtin, 'inbox', 'a named built-in the configuration turns off')

        const misspelt = yield* Effect.flip(
          attempt(() => Promise.resolve(connectLocal({ home: dirs.home, project: null, onlyBuiltins: ['thraeds'] })).then(it => it.call('runtime.info', {}))),
        )
        assert.include(String(misspelt), 'no built-in is called "thraeds"')
      }).pipe(Effect.scoped),
    )

    it.effect('onlyBuiltins names the settings plugin where `config` adds it', () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const client = yield* scoped(() => connectLocal({ home: dirs.home, project: null, config: true, onlyBuiltins: ['config'] }))
        const info = yield* attempt(() => client.call('runtime.info', {}))
        assert.include(info.plugins.builtin, 'config')
        assert.notInclude(info.plugins.builtin, 'goals', 'and nothing else that is on by default')
      }).pipe(Effect.scoped),
    )

    it.effect('a broken installation config rejects the first call with its hint', () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* dirs.writeInstallation({ plugins: { builtin: { goals: { config: { defaultMaxRounds: 'many' } } } } })
        const client = yield* scoped(() => connectLocal({ home: dirs.home, project: null, capabilities: [] }))
        const failure = yield* Effect.flip(attempt(() => client.threads.list({})))
        assert.include(errorHint({ error: failure, channel: 'sdk' }), 'notre plugins configure goals')
      }).pipe(Effect.scoped),
    )
  })
})
