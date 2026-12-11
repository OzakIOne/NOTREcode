import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { makeKernelWithBus } from '@maocode/events-bus/testing'
import { CallerGrant, Kernel, type KernelShape, withInvocation } from '@maocode/kernel'
import { temporaryDatabaseFile } from '@maocode/kernel-test/database'
import { human } from '@maocode/kernel-test/invocation'
import { SqlitePlatform } from '@maocode/storage-sqlite'
import { threadsPlugin } from '@maocode/threads'
import { threadsCreate, threadsList } from '@maocode/threads/contracts'
import { threadsFacts } from '@maocode/threads/facts'
import { type Authenticated, layerStaticTokens, serve } from '@maocode/transport'
import { Effect, Exit, FileSystem, Layer, Schedule, Scope } from 'effect'
import { webAppPlugin, webServers } from '../src/index.ts'

/**
 * Fleet threads (plans/work/fleet-threads-web.md, slice 1): installation A pairs installation B, and A's thread list
 * shows B's threads beside its own, read over B's real WebSocket transport with the token A keeps for it.
 */
const token = 'paired-owner-token'
const alias = 'secret:SERVER_B'
const owner = human('owner')
const tokens = new Map<string, Authenticated>([[token, { participant: owner.participant, scope: {} }]])

const kernelOn = (plugins: Parameters<typeof makeKernelWithBus>[0], name: string) =>
  Effect.gen(function* () {
    const database = yield* Layer.build(SqlitePlatform.node({ filename: yield* temporaryDatabaseFile(`${name}.db`) }))
    return yield* makeKernelWithBus(plugins).pipe(Effect.provideContext(database))
  })

/** B's transport on a port, in a scope the test closes to take B offline. */
const serveB = (kernel: KernelShape, port: number) =>
  Effect.gen(function* () {
    const scope = yield* Scope.make()
    const running = yield* serve({ expose: [threadsList.id, threadsFacts.id], port }).pipe(
      Effect.provideService(Kernel, kernel),
      Effect.provide(layerStaticTokens(tokens)),
      Scope.provide(scope),
    )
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
        const b = yield* kernelOn([threadsPlugin], 'b')
        const bServer = yield* serveB(b, 0)
        const a = yield* kernelOn(
          [
            threadsPlugin,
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
