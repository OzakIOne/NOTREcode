import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { scratch } from '@notrecode/cli-testing/scratch'
import { contribute } from '@notrecode/kernel/contribution'
import { CallerOwner, type Participant, withInvocation } from '@notrecode/kernel/invocation'
import { makeKernel } from '@notrecode/kernel/kernel'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { SharedServerEnvironment, serverBind, serverDetach, serverSession } from '@notrecode/runtime-contracts/shared-server'
import { ShellJobs, toolsCorePlugin, Workspace } from '@notrecode/tools-core'
import { shellEnvironment } from '@notrecode/tools-core/contracts'
import { Deferred, Effect, Fiber, FileSystem, Layer, Option, Queue, Ref, Schema, type Scope, Stream } from 'effect'
import { makeLiveTerminals } from '../src/shared-server/live-terminals.ts'

const owner: Participant = { id: 'alice', kind: 'human' }
const guest: Participant = { id: 'bob', kind: 'human' }
const agentFor = (person: Participant): Participant => ({ id: 'claude', kind: 'agent', onBehalfOf: person })

const by =
  (participant: Participant, options: { readonly owner?: boolean; readonly thread?: string } = {}) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      withInvocation({ participant, scope: options.thread === undefined ? {} : { thread: options.thread }, correlationId: 'live-terminals' }),
      Effect.provideService(CallerOwner, options.owner === true),
    )

/** The one operation of the agent loop a closed terminal reaches: it reports which run was stopped. */
const interruptible = (stopped: Queue.Queue<string>) => {
  const agentInterrupt = defineOperation({
    id: 'agent.interrupt',
    kind: 'mutation',
    description: 'Stops a run.',
    input: Schema.Struct({ runId: Schema.String }),
    output: Schema.Struct({}),
  })
  return definePlugin({
    id: 'fixture-interrupt',
    version: '1.0.0',
    operations: [agentInterrupt],
    setup: Effect.succeed([contribute(agentInterrupt).impl({ name: 'fixture', run: ({ runId }) => Effect.as(Queue.offer(stopped, runId), {}) })]),
  })
}

/** A live server's kernel over a scratch home, with the tools plugin reading its sessions as in `notre serve`. */
const liveServer = Effect.gen(function* () {
  const dirs = yield* scratch
  const draining = yield* Ref.make(false)
  const stopped = yield* Queue.unbounded<string>()
  const shell = { HOME: dirs.root, PATH: '/usr/bin:/bin', NOTRECODE_HOME: dirs.home, NOTRECODE_API_KEY: 'k1' }
  const terminals = yield* makeLiveTerminals({
    home: dirs.home,
    project: dirs.project,
    env: { ...shell, NOTRECODE_SHARED_SERVER_GRACE_MS: '0', NOTRECODE_SERVE_UNIT: 'notrecode-serve.service', NOTRECODE_PROJECT: dirs.project },
    profile: undefined,
    draining,
    scope: yield* Effect.scope,
  })
  const kernel = yield* makeKernel([toolsCorePlugin(), terminals.plugin, interruptible(stopped)]).pipe(
    Effect.provide(Layer.mergeAll(Workspace.layer(dirs.project), ShellJobs.layer, Layer.succeed(SharedServerEnvironment, terminals.environment))),
  )
  const input = (env: Readonly<Record<string, string>> = {}, project = dirs.project) => ({
    cwd: project,
    project,
    env: { ...shell, ...env },
    client: { pid: 1, build: 'test' },
  })
  /** Opens a session and holds it; `close` drops its connection and waits for the teardown. */
  const open = (env: Readonly<Record<string, string>>) =>
    Effect.gen(function* () {
      const attached = yield* Deferred.make<string>()
      const held = yield* kernel.stream(serverSession, input(env)).pipe(
        Stream.runForEach(event => (event._tag === 'Attached' ? Deferred.succeed(attached, event.sessionId) : Effect.void)),
        by(owner, { owner: true }),
        Effect.forkScoped,
      )

      return { sessionId: yield* Deferred.await(attached), close: Fiber.interrupt(held) }
    })
  const refusal = (options: { readonly owner: boolean; readonly input: ReturnType<typeof input> }) =>
    kernel.stream(serverSession, options.input).pipe(Stream.runHead, by(owner, { owner: options.owner }), Effect.flip, Effect.map(String))
  const envOf = (participant: Participant, thread: string) =>
    kernel.invoke(shellEnvironment, {}).pipe(
      Effect.map(answer => answer.env),
      by(participant, { thread }),
    )

  return { kernel, terminals, draining, stopped, dirs, input, open, refusal, envOf }
})

const live = (name: string, test: Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>) =>
  it.live(name, () => test.pipe(Effect.scoped, Effect.provide(NodeServices.layer)))

describe('terminals on the live server', () => {
  live(
    'each thread runs with the variables of the terminal that bound it, and a thread no terminal bound with none of them',
    Effect.gen(function* () {
      const server = yield* liveServer
      const first = yield* server.open({ PROBE: 'one', FIRST_SECRET: 's1' })
      const second = yield* server.open({ PROBE: 'two' })
      yield* server.kernel.invoke(serverBind, { sessionId: first.sessionId, thread: 't1' }).pipe(by(owner, { owner: true }))
      yield* server.kernel.invoke(serverBind, { sessionId: second.sessionId, thread: 't2' }).pipe(by(owner, { owner: true }))
      assert.strictEqual((yield* server.envOf(agentFor(owner), 't1'))['PROBE'], 'one')
      const two = yield* server.envOf(agentFor(owner), 't2')
      assert.strictEqual(two['PROBE'], 'two')
      assert.notProperty(two, 'FIRST_SECRET')
      assert.notProperty(yield* server.envOf(agentFor(owner), 'unbound'), 'PROBE')
    }),
  )

  live(
    "a turn a guest or another installation started in a terminal's thread does not get the terminal's variables",
    Effect.gen(function* () {
      const server = yield* liveServer
      const terminal = yield* server.open({ PROBE: 'mine' })
      yield* server.kernel.invoke(serverBind, { sessionId: terminal.sessionId, thread: 't1' }).pipe(by(owner, { owner: true }))
      assert.strictEqual((yield* server.envOf({ id: 'helper', kind: 'agent', onBehalfOf: agentFor(owner) }, 't1'))['PROBE'], 'mine')
      assert.notProperty(yield* server.envOf(agentFor(guest), 't1'), 'PROBE')
      assert.notProperty(yield* server.envOf(agentFor({ ...owner, installation: 'elsewhere' }), 't1'), 'PROBE')
    }),
  )

  live(
    "only the owner's credential opens or uses a session, for this project and with the server's own NOTRECODE_* values",
    Effect.gen(function* () {
      const server = yield* liveServer
      assert.include(yield* server.refusal({ owner: false, input: server.input() }), "owner's own terminal")
      assert.include(yield* server.refusal({ owner: true, input: server.input({}, server.dirs.root) }), 'this server runs')
      assert.include(yield* server.refusal({ owner: true, input: server.input({ NOTRECODE_API_KEY: 'k2' }) }), 'NOTRECODE_* variables differ')
      const terminal = yield* server.open({})
      const bound = yield* server.kernel.invoke(serverBind, { sessionId: terminal.sessionId, thread: 't1' }).pipe(by(guest), Effect.flip)
      assert.include(String(bound), "owner's own terminal")
      const detached = yield* server.kernel.invoke(serverDetach, { sessionId: terminal.sessionId }).pipe(by(guest), Effect.flip)
      assert.include(String(detached), "owner's own terminal")
      yield* Ref.set(server.draining, true)
      assert.include(yield* server.refusal({ owner: true, input: server.input() }), 'handing over')
    }),
  )

  live(
    'closing a terminal stops the runs it started, and a server handing over keeps them',
    Effect.gen(function* () {
      const server = yield* liveServer
      const start = (runId: string) =>
        Effect.tap(server.open({}), terminal =>
          server.kernel.invoke(serverBind, { sessionId: terminal.sessionId, thread: runId, runId }).pipe(by(owner, { owner: true })),
        )
      const kept = yield* start('kept')
      const closed = yield* start('closed')
      yield* Ref.set(server.draining, true)
      yield* kept.close
      // The successor died and this server took its port back: the connection it dropped is still not a closed terminal.
      yield* Ref.set(server.draining, false)
      yield* closed.close
      assert.strictEqual(yield* Queue.take(server.stopped), 'closed')
      assert.isTrue(Option.isNone(yield* Queue.poll(server.stopped)))
    }),
  )

  live(
    'the record names the project, a key that holds no value, and the protocol range',
    Effect.gen(function* () {
      const server = yield* liveServer
      const { record } = server.terminals
      assert.strictEqual(record.project, yield* Effect.flatMap(FileSystem.FileSystem, fs => fs.realPath(server.dirs.project)))
      assert.match(record.envKey, /^[\da-f]{16}$/u)
      assert.isAtLeast(record.protocol.max, record.protocol.min)
    }),
  )
})
