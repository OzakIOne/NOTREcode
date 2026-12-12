import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Kernel, withInvocation } from '@maocode/kernel'
import { builtinPlugins, Runtime, server } from '@maocode/runtime'
import { threadsCreate } from '@maocode/threads/contracts'
import { ConfigProvider, Effect, FileSystem, Layer, Option, Path } from 'effect'
import { FetchHttpClient, HttpClient, HttpClientRequest } from 'effect/http'
import { membersAdd, orgsCreate } from '../src/contracts.ts'
import { alice, root } from './harness.ts'

const tokens = { ALICE: 'alice-token-4f2a', BOB: 'bob-token-9d0c', CAROL: 'carol-token-17be' }

/** One unary call over `POST /invoke/<operation>`, as any remote client makes it. */
const post = (options: { readonly url: string; readonly operation: string; readonly token: string; readonly body: unknown }) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient
    const response = yield* client.execute(
      HttpClientRequest.post(`${options.url}/invoke/${options.operation}`).pipe(
        HttpClientRequest.bodyText(JSON.stringify(options.body), 'application/json'),
        HttpClientRequest.setHeader('authorization', `Bearer ${options.token}`),
      ),
    )
    return { status: response.status, text: yield* response.text }
  }).pipe(Effect.orDie)

describe('members over mao serve', () => {
  // A server runtime boots (SQLite, built-ins, a loopback port) and three HTTP calls go through it: above the 2 s default.
  it.live(
    'a viewer token reads over HTTP but its messages.send is refused; a non-member token reads nothing',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const home = path.join(yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-members-serve-' }), 'home')
        yield* fs.makeDirectory(home, { recursive: true })
        yield* fs.writeFileString(
          path.join(home, 'config.json'),
          JSON.stringify({
            participant: { id: 'root', kind: 'human' },
            plugins: { builtin: { members: { enabled: true } } },
            server: {
              host: '127.0.0.1',
              port: 0,
              tokens: ['ALICE', 'BOB', 'CAROL'].map(name => ({ token: `secret:${name}`, participant: { id: name.toLowerCase(), kind: 'human' } })),
            },
          }),
        )
        const builtins = builtinPlugins.filter(entry => ['threads', 'runs', 'members'].includes(entry.id))
        const environment = Layer.mergeAll(
          NodeServices.layer,
          ConfigProvider.layer(
            ConfigProvider.fromEnv({
              env: { NOTRECODE_HOME: home, NOTRECODE_SECRET_ALICE: tokens.ALICE, NOTRECODE_SECRET_BOB: tokens.BOB, NOTRECODE_SECRET_CAROL: tokens.CAROL },
            }),
          ),
        )
        yield* Effect.gen(function* () {
          const kernel = yield* Kernel
          const url = Option.getOrThrow((yield* Runtime).server).url
          yield* kernel.invoke(orgsCreate, { id: 'acme' }).pipe(withInvocation(root))
          yield* kernel.invoke(membersAdd, { org: 'acme', participant: 'alice', role: 'member' }).pipe(withInvocation(root))
          yield* kernel.invoke(membersAdd, { org: 'acme', participant: 'bob', role: 'viewer' }).pipe(withInvocation(root))
          const thread = yield* kernel.invoke(threadsCreate, { title: 'Release' }).pipe(withInvocation(alice))

          const sent = yield* post({
            url,
            operation: 'messages.send',
            token: tokens.ALICE,
            body: { thread: thread.id, parts: [{ _tag: 'Text', text: 'plan' }] },
          })
          assert.strictEqual(sent.status, 200, sent.text)
          const read = yield* post({ url, operation: 'messages.list', token: tokens.BOB, body: { thread: thread.id } })
          assert.strictEqual(read.status, 200, read.text)
          assert.include(read.text, 'plan')
          const queued = yield* post({
            url,
            operation: 'messages.send',
            token: tokens.BOB,
            body: { thread: thread.id, parts: [{ _tag: 'Text', text: 'mine' }] },
          })
          assert.strictEqual(queued.status, 403, queued.text)
          assert.include(queued.text, 'OperationDenied')
          assert.include(queued.text, 'role viewer in acme does not allow messages.send')
          const stranger = yield* post({ url, operation: 'threads.list', token: tokens.CAROL, body: {} })
          assert.strictEqual(stranger.status, 200, stranger.text)
          assert.notInclude(stranger.text, thread.id, 'a non-member token lists no thread of the organization')
        }).pipe(Effect.provide(server({ project: null, pluginLoad: 'off', builtins }).pipe(Layer.provide(environment))))
      }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, FetchHttpClient.layer))),
    60_000,
  )
})
