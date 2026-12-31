import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { threadsCreate, threadsList, threadsWatch } from '@notrecode/threads/contracts'
import { connect } from '@notrecode/transport/client'
import { Effect, Fiber, FileSystem, Option, Path, Schedule, Stream } from 'effect'
import * as Socket from 'effect/socket/Socket'
import { unstable_startWorker } from 'wrangler'
import { ensureWorker } from '../src/build-worker.ts'

/** The token `wrangler.jsonc` binds, the one a deployed Worker gets as its secret. */
const token = 'local-test-token'

/**
 * What a paired machine's link does with a deployed Worker (`plugins/paired-servers/src/server-links.ts`): it opens the
 * transport's WebSocket on the Worker's address with the token in its first frame, without an installation header, and
 * reads the thread list and its live changes over it.
 */
describe('Cloudflare profile: a paired link reads the live thread list over a WebSocket', () => {
  it.layer(NodeServices.layer, { excludeTestServices: true })(it => {
    it.effect(
      'the Worker takes the transport socket, answers threads.list and streams a new thread through threads.watch',
      () =>
        Effect.gen(function* () {
          yield* ensureWorker({ minify: true })
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const config = path.join(yield* path.fromFileUrl(new URL('..', import.meta.url)), 'wrangler.jsonc')
          const persist = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-workerd-link-' })
          const worker = yield* Effect.acquireRelease(
            Effect.promise(async () => {
              const started = await unstable_startWorker({
                config,
                dev: { server: { port: 0 }, inspector: false, persist, logLevel: 'warn', watch: false, enableContainers: false, generateTypes: false },
              })
              await started.ready
              return started
            }),
            started => Effect.promise(() => started.dispose()),
          )
          const address = (yield* Effect.promise(() => worker.url)).origin.replace(/^http/u, 'ws')

          const refused = yield* connect(address, { token: 'guess', reconnect: Schedule.recurs(0) }).pipe(Effect.flip)
          assert.strictEqual(refused._tag, 'Unauthenticated', 'a wrong token is refused on the socket too')

          const client = yield* connect(address, { token, reconnect: Schedule.recurs(0) })
          const before = yield* client.invoke(threadsList, { localOnly: true, limit: 50 })
          assert.deepStrictEqual(before.threads, [], 'a fresh installation holds no thread')

          const watched = yield* client.stream(threadsWatch, { localOnly: true }).pipe(
            Stream.filter(event => event._tag === 'Upserted'),
            Stream.take(1),
            Stream.runHead,
            Effect.forkScoped,
          )
          // The watch is open once its snapshot came: a write after that reaches it as a change.
          yield* client.stream(threadsWatch, { localOnly: true }).pipe(Stream.take(1), Stream.runDrain)
          const created = yield* client.invoke(threadsCreate, { title: 'Read from a paired machine' })
          const change = Option.getOrUndefined(yield* Fiber.join(watched))
          assert.strictEqual(change?._tag === 'Upserted' ? change.thread.id : undefined, created.id, 'the watch sent the new thread')

          const after = yield* client.invoke(threadsList, { localOnly: true, limit: 50 })
          assert.deepStrictEqual(
            after.threads.map(thread => thread.title),
            ['Read from a paired machine'],
          )
        }).pipe(Effect.scoped, Effect.provide(Socket.layerWebSocketConstructorGlobal)),
      { timeout: 120_000 },
    )
  })
})
