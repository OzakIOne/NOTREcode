import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { makeKernelWithBus } from '@maocode/events-bus/testing'
import { agentRun, agentSteer } from '@maocode/agent-loop/contracts'
import { CallerGrant, contribute, CurrentInvocation, definePlugin, Kernel, type KernelShape, withInvocation } from '@maocode/kernel'
import { threadsAccess } from '@maocode/members/contracts'
import { runsGet, runsList } from '@maocode/runs/contracts'
import { temporaryDatabaseFile } from '@maocode/kernel-test/database'
import { human } from '@maocode/kernel-test/invocation'
import { SqlitePlatform } from '@maocode/storage-sqlite'
import { threadsPlugin } from '@maocode/threads'
import { type MessagesEvent, messagesList, messagesSend, messagesWatch, threadsCreate, threadsGet, threadsList } from '@maocode/threads/contracts'
import { threadsFacts } from '@maocode/threads/facts'
import { type Authenticated, layerStaticTokens, serve } from '@maocode/transport'
import { Effect, Exit, FileSystem, Layer, Queue, Schedule, Scope, Stream } from 'effect'
import { webAppPlugin, webServers } from '../src/index.ts'

/**
 * Fleet threads (plans/work/fleet-threads-web.md, slice 1): installation A pairs installation B, and A's thread list
 * shows B's threads beside its own, read over B's real WebSocket transport with the token A keeps for it.
 */
const token = 'paired-owner-token'
const alias = 'secret:SERVER_B'
const owner = human('owner')
const tokens = new Map<string, Authenticated>([[token, { participant: owner.participant, scope: {} }]])

/** What B's agent loop, runs and members answer, as their contracts say: the forwarding is what these tests prove. */
const asked: Array<readonly [string, unknown]> = []
const bWork = definePlugin({
  id: 'fixture-b-work',
  version: '1.0.0',
  operations: [agentRun, agentSteer, runsList, threadsAccess],
  setup: Effect.succeed([
    contribute(agentRun).impl({
      name: 'b',
      run: input => Effect.sync(() => (asked.push([agentRun.id, input]), { runId: 'run_1', started: true, state: 'running' as const })),
    }),
    contribute(agentSteer).impl({
      name: 'b',
      run: input => Effect.sync(() => (asked.push([agentSteer.id, input]), { runId: input.runId, messageSeq: 2, delivered: 'next-step' as const })),
    }),
    contribute(runsList).impl({ name: 'b', run: input => Effect.sync(() => (asked.push([runsList.id, input]), [])) }),
    contribute(threadsAccess).impl({
      name: 'b',
      run: input =>
        Effect.succeed({
          thread: input.thread,
          org: null,
          visibility: 'private' as const,
          approvals: 'everyone' as const,
          createdBy: null,
          grants: [],
          rights: ['read' as const],
          enforced: true,
        }),
    }),
  ]),
})

/** A's own agent loop, runs and members: a call that names B's thread must never reach them. */
const aWork = definePlugin({
  id: 'fixture-a-work',
  version: '1.0.0',
  operations: [agentRun, agentSteer, runsList, runsGet, threadsAccess],
  setup: Effect.succeed([
    contribute(runsGet).impl({ name: 'a', run: () => Effect.die('ran on A') }),
    contribute(agentRun).impl({ name: 'a', run: () => Effect.die('ran on A') }),
    contribute(agentSteer).impl({ name: 'a', run: () => Effect.die('ran on A') }),
    contribute(runsList).impl({ name: 'a', run: () => Effect.die('ran on A') }),
    contribute(threadsAccess).impl({ name: 'a', run: () => Effect.die('ran on A') }),
  ]),
})

const kernelOn = (plugins: Parameters<typeof makeKernelWithBus>[0], name: string) =>
  Effect.gen(function* () {
    const database = yield* Layer.build(SqlitePlatform.node({ filename: yield* temporaryDatabaseFile(`${name}.db`) }))
    return yield* makeKernelWithBus(plugins).pipe(Effect.provideContext(database))
  })

/** B's transport on a port, in a scope the test closes to take B offline. */
const serveB = (kernel: KernelShape, port: number) =>
  Effect.gen(function* () {
    const scope = yield* Scope.make()
    const running = yield* serve({
      expose: [
        threadsList.id,
        threadsFacts.id,
        threadsGet.id,
        messagesList.id,
        messagesWatch.id,
        messagesSend.id,
        agentRun.id,
        agentSteer.id,
        runsList.id,
        threadsAccess.id,
      ],
      port,
    }).pipe(Effect.provideService(Kernel, kernel), Effect.provide(layerStaticTokens(tokens)), Scope.provide(scope))
    return { url: running.url, port: Number(new URL(running.url).port), stop: Scope.close(scope, Exit.void) }
  })

const titles = (page: { readonly threads: ReadonlyArray<{ readonly title: string }> }) => page.threads.map(thread => thread.title)

const scenario = (
  title: string,
  body: (fleet: {
    readonly a: KernelShape
    readonly b: KernelShape
    readonly bServer: { readonly port: number; readonly stop: Effect.Effect<void> }
  }) => Effect.Effect<void, unknown, Scope.Scope | FileSystem.FileSystem>,
) =>
  it.live(
    title,
    () =>
      Effect.gen(function* () {
        asked.length = 0
        const b = yield* kernelOn([threadsPlugin, bWork], 'b')
        const bServer = yield* serveB(b, 0)
        const a = yield* kernelOn(
          [
            threadsPlugin,
            aWork,
            webAppPlugin({
              servers: [{ name: 'b', url: bServer.url, token: alias }],
              resolveSecret: ref => (ref === alias ? Effect.succeed(token) : Effect.fail({ message: `no secret ${ref}` })),
              links: { openTimeout: '1 second', retryAfter: '0 millis', listBudget: '500 millis' },
            }),
          ],
          'a',
        )
        yield* body({ a, b, bServer })
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    20_000,
  )

describe("fleet threads: a paired server's threads in this server's list", () => {
  scenario("lists B's threads beside A's own, as server:b/<id> with no project", ({ a, b }) =>
    Effect.gen(function* () {
      yield* a.invoke(threadsCreate, { title: 'Here on A' }).pipe(withInvocation(owner))
      const folder = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped()
      const onB = yield* b.invoke(threadsCreate, { title: 'There on B', project: folder }).pipe(withInvocation(owner))
      assert.strictEqual((yield* b.invoke(threadsList, {}).pipe(withInvocation(owner))).threads[0]?.project, folder)
      const page = yield* a.invoke(threadsList, {}).pipe(withInvocation(owner))
      assert.sameMembers(titles(page), ['Here on A', 'There on B'])
      const remote = page.threads.find(thread => thread.title === 'There on B')
      assert.strictEqual(remote?.id, `server:b/${onB.id}`)
      assert.isNull(remote?.project ?? null, "B's folder means nothing here")
    }),
  )

  scenario('a row from B reads its facts from B, with the host named', ({ a, b }) =>
    Effect.gen(function* () {
      const onB = yield* b.invoke(threadsCreate, { title: 'There on B' }).pipe(withInvocation(owner))
      const id = `server:b/${onB.id}`
      const answer = yield* a.invoke(threadsFacts, { threads: [id] }).pipe(withInvocation(owner))
      assert.deepStrictEqual(
        answer.facts.map(fact => [fact.thread, fact.host]),
        [[id, 'b']],
      )
    }),
  )

  scenario("a caller not rooted at the owner never borrows the owner's pairing", ({ a, b }) =>
    Effect.gen(function* () {
      yield* b.invoke(threadsCreate, { title: 'There on B' }).pipe(withInvocation(owner))
      const page = yield* a.invoke(threadsList, {}).pipe(withInvocation(owner), Effect.provideService(CallerGrant, new Set([threadsList.id])))
      assert.deepStrictEqual(titles(page), [])
      const local = yield* a.invoke(threadsList, { localOnly: true }).pipe(withInvocation(owner))
      assert.deepStrictEqual(titles(local), [], 'localOnly leaves the paired servers out')
    }),
  )

  scenario('B going offline keeps its last rows and says so; B back answers fresh rows', ({ a, b, bServer }) =>
    Effect.gen(function* () {
      yield* b.invoke(threadsCreate, { title: 'There on B' }).pipe(withInvocation(owner))
      assert.deepStrictEqual(titles(yield* a.invoke(threadsList, {}).pipe(withInvocation(owner))), ['There on B'])
      const before = yield* a.invoke(webServers, {})
      assert.strictEqual(before.servers[0]?.status, 'online')

      yield* bServer.stop
      const offline = yield* a.invoke(threadsList, {}).pipe(withInvocation(owner))
      assert.deepStrictEqual(titles(offline), ['There on B'], 'the last-known row stays')
      const during = yield* a.invoke(webServers, {})
      assert.notStrictEqual(during.servers[0]?.status, 'online')

      yield* serveB(b, bServer.port)
      yield* b.invoke(threadsCreate, { title: 'Later on B' }).pipe(withInvocation(owner))
      // The client redials on its own backoff: read until its answer carries the new row (bounded, no fixed sleep).
      const back = yield* a.invoke(threadsList, {}).pipe(
        withInvocation(owner),
        Effect.filterOrFail(page => titles(page).includes('Later on B')),
        Effect.retry({ schedule: Schedule.spaced('100 millis'), times: 80 }),
      )
      assert.sameMembers(titles(back), ['There on B', 'Later on B'])
      assert.strictEqual((yield* a.invoke(webServers, {})).servers[0]?.status, 'online')
    }),
  )
})

const say = (kernel: KernelShape, thread: string, text: string) =>
  kernel.invoke(messagesSend, { thread, parts: [{ _tag: 'Text', text }] }).pipe(withInvocation(owner))

const textsOf = (event: MessagesEvent) =>
  (event._tag === 'Snapshot' ? event.messages : [event.message]).flatMap(message => message.parts.flatMap(part => (part._tag === 'Text' ? [part.text] : [])))

describe("fleet threads: opening a paired server's thread here", () => {
  scenario('reads the thread and its messages from B, in ids this server routes', ({ a, b }) =>
    Effect.gen(function* () {
      const onB = yield* b.invoke(threadsCreate, { title: 'There on B' }).pipe(withInvocation(owner))
      yield* say(b, onB.id, 'hello from B')
      const id = `server:b/${onB.id}`
      const thread = yield* a.invoke(threadsGet, { thread: id }).pipe(withInvocation(owner))
      assert.deepStrictEqual([thread.id, thread.title, thread.project], [id, 'There on B', null])
      const page = yield* a.invoke(messagesList, { thread: id }).pipe(withInvocation(owner))
      assert.deepStrictEqual(
        page.messages.map(message => [message.thread, message.parts]),
        [[id, [{ _tag: 'Text', text: 'hello from B' }]]],
      )
    }),
  )

  scenario('follows B live and resumes after B drops, without a gap or a repeat', ({ a, b, bServer }) =>
    Effect.gen(function* () {
      const onB = yield* b.invoke(threadsCreate, { title: 'There on B' }).pipe(withInvocation(owner))
      yield* say(b, onB.id, 'one')
      const events = yield* Queue.unbounded<MessagesEvent>()
      yield* a.stream(messagesWatch, { thread: `server:b/${onB.id}` }).pipe(
        Stream.provideService(CurrentInvocation, owner),
        Stream.runForEach(event => Queue.offer(events, event)),
        Effect.forkScoped,
      )
      assert.deepStrictEqual(textsOf(yield* Queue.take(events)), ['one'])
      yield* say(b, onB.id, 'two')
      assert.deepStrictEqual(textsOf(yield* Queue.take(events)), ['two'])

      yield* bServer.stop
      yield* say(b, onB.id, 'three, while A could not hear')
      yield* serveB(b, bServer.port)
      yield* say(b, onB.id, 'four')
      const after = [...textsOf(yield* Queue.take(events))]
      while (!after.includes('four')) after.push(...textsOf(yield* Queue.take(events)))
      assert.deepStrictEqual(after, ['three, while A could not hear', 'four'])
    }),
  )

  scenario('refuses a caller that is not the owner before anything reaches B', ({ a, b }) =>
    Effect.gen(function* () {
      const onB = yield* b.invoke(threadsCreate, { title: 'There on B' }).pipe(withInvocation(owner))
      const refused = yield* Effect.flip(
        a.invoke(threadsGet, { thread: `server:b/${onB.id}` }).pipe(withInvocation(owner), Effect.provideService(CallerGrant, new Set([threadsGet.id]))),
      )
      assert.strictEqual(refused._tag, 'OperationDenied')
    }),
  )
})

describe("fleet threads: acting on a paired server's thread", () => {
  scenario('a message sent here lands in B and shows in the live view', ({ a, b }) =>
    Effect.gen(function* () {
      const onB = yield* b.invoke(threadsCreate, { title: 'There on B' }).pipe(withInvocation(owner))
      const id = `server:b/${onB.id}`
      const sent = yield* say(a, id, 'from A')
      assert.strictEqual(sent.thread, id)
      const there = yield* b.invoke(messagesList, { thread: onB.id }).pipe(withInvocation(owner))
      assert.deepStrictEqual(
        there.messages.map(message => message.parts),
        [[{ _tag: 'Text', text: 'from A' }]],
      )
    }),
  )

  scenario("runs and steers B's agent there, and reads back B's run in this server's ids", ({ a, b }) =>
    Effect.gen(function* () {
      const onB = yield* b.invoke(threadsCreate, { title: 'There on B' }).pipe(withInvocation(owner))
      const id = `server:b/${onB.id}`
      const run = yield* a.invoke(agentRun, { threadId: id }).pipe(withInvocation(owner))
      assert.strictEqual(run.runId, 'server:b/run_1')
      const steered = yield* a.invoke(agentSteer, { runId: run.runId, text: 'also this' }).pipe(withInvocation(owner))
      assert.strictEqual(steered.runId, 'server:b/run_1')
      yield* a.invoke(runsList, { threadId: id }).pipe(withInvocation(owner))
      assert.deepStrictEqual(asked, [
        [agentRun.id, { threadId: onB.id }],
        [agentSteer.id, { runId: 'run_1', text: 'also this' }],
        [runsList.id, { threadId: onB.id }],
      ])
    }),
  )

  scenario('an operation B does not serve is refused in words that name B, not this server', ({ a }) =>
    Effect.gen(function* () {
      const refused = yield* Effect.flip(a.invoke(runsGet, { runId: 'server:b/run_1' }).pipe(withInvocation(owner)))
      assert.strictEqual(refused._tag, 'OperationDenied')
      assert.deepStrictEqual(refused._tag === 'OperationDenied' ? [refused.by, refused.reason] : [], ['b', 'b does not serve runs.get'])
    }),
  )

  scenario("B's own rights decide what the page offers", ({ a, b }) =>
    Effect.gen(function* () {
      const onB = yield* b.invoke(threadsCreate, { title: 'There on B' }).pipe(withInvocation(owner))
      const access = yield* a.invoke(threadsAccess, { thread: `server:b/${onB.id}` }).pipe(withInvocation(owner))
      assert.deepStrictEqual([access.thread, access.rights], [`server:b/${onB.id}`, ['read']])
    }),
  )
})
