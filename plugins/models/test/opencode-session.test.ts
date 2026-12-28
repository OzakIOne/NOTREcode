import { assert, describe, it } from '@effect/vitest'
import * as NodeHttpServer from '@effect/platform-node/NodeHttpServer'
import { ConfigProvider, Effect, Layer, type Schema } from 'effect'
import { HttpServer, HttpServerRequest, HttpServerResponse } from 'effect/http'
import { notrecodeVersion } from '@notrecode/runtime-contracts/build-stamp'
import { opencodeGoProvider } from '../src/opencode-go.ts'
import { ask, collect, modelsKernel, textOf } from './harness.ts'

const chunk = (fields: Readonly<Record<string, Schema.Json>>) =>
  `data: ${JSON.stringify({ id: 'chatcmpl-1', object: 'chat.completion.chunk', created: 0, model: 'deepseek-v4.1-flash', ...fields })}`

const answer = [
  chunk({ choices: [{ index: 0, delta: { content: 'ok' }, finish_reason: null }] }),
  chunk({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }),
  chunk({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 1, total_tokens: 11 } }),
  'data: [DONE]',
  '',
  '',
].join('\n\n')

/**
 * A real HTTP server speaking the chat-completions stream on 127.0.0.1; it keeps the `x-opencode-session` and
 * `user-agent` headers of every request it received, as they arrived.
 */
const opencodeServer = Effect.gen(function* () {
  const sessions: Array<string | undefined> = []
  const userAgents: Array<string | undefined> = []
  const context = yield* Layer.build(NodeHttpServer.layerTest)
  const baseUrl = yield* Effect.gen(function* () {
    yield* HttpServer.serveEffect(
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest
        sessions.push(request.headers['x-opencode-session'])
        userAgents.push(request.headers['user-agent'])

        return HttpServerResponse.text(answer, { contentType: 'text/event-stream' })
      }),
    )
    return yield* HttpServer.addressFormattedWith(address => Effect.succeed(address))
  }).pipe(Effect.provideContext(context))

  return { baseUrl, sessions, userAgents }
})

describe('OpenCode Go conversation session header', () => {
  it.live('each thread sends its own stable x-opencode-session, not one id shared by every thread', () =>
    Effect.gen(function* () {
      const server = yield* opencodeServer
      const kernel = yield* modelsKernel([opencodeGoProvider()], {
        accounts: [{ id: 'go', provider: 'opencode-go', apiKey: 'secret:OPENCODE_GO_TEST_KEY', baseUrl: server.baseUrl }],
      })
      const call = (thread: string, text: string) => collect(kernel, { ...ask('opencode-go/deepseek-v4.1-flash', text), cache: { key: thread } })
      assert.strictEqual(textOf(yield* call('thread-a', 'first')), 'ok')
      assert.strictEqual(textOf(yield* call('thread-a', 'second step')), 'ok')
      assert.strictEqual(textOf(yield* call('thread-b', 'other thread')), 'ok')
      const [first, secondStep, otherThread] = server.sessions
      assert.strictEqual(first, 'thread-a')
      assert.strictEqual(secondStep, 'thread-a', 'the same thread keeps its session id across steps and turns')
      assert.strictEqual(otherThread, 'thread-b', 'another thread is another conversation')
    }).pipe(Effect.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({ OPENCODE_GO_TEST_KEY: 'sk-opencode-go-test' })))),
  )

  it.live('identifies the calling program as notrecode/<version> and nothing else', () =>
    Effect.gen(function* () {
      const server = yield* opencodeServer
      const kernel = yield* modelsKernel([opencodeGoProvider()], {
        accounts: [{ id: 'go', provider: 'opencode-go', apiKey: 'secret:OPENCODE_GO_TEST_KEY', baseUrl: server.baseUrl }],
      })
      assert.strictEqual(textOf(yield* collect(kernel, { ...ask('opencode-go/deepseek-v4.1-flash', 'hello'), cache: { key: 'thread-a' } })), 'ok')
      assert.deepStrictEqual(
        server.userAgents,
        [`notrecode/${notrecodeVersion}`],
        'the user agent names the program and its version, no person, path, project or machine',
      )
    }).pipe(Effect.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({ OPENCODE_GO_TEST_KEY: 'sk-opencode-go-test' })))),
  )
})
