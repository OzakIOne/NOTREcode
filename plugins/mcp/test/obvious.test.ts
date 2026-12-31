import { assert, describe, it } from '@effect/vitest'
import { Effect, Option, Path, Queue, Schema, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { services } from './harness.ts'

/**
 * What an agent reads when an MCP tool fails (finding 8): every error result carries the cause and a `next: <hint>` line,
 * and an unknown `tools.call` id gets the closest exposed ids. Driven over a real stdio handshake against a real kernel
 * (`fixtures/obvious-server.ts`), the same `layerStdio` path `notre mcp serve` runs.
 */

/** This plugin's own folder: the server under test and what it loads live in it. */
const plugin = Effect.map(Path.Path, path => path.resolve(import.meta.dirname, '..'))

const CallResult = Schema.Struct({
  content: Schema.Array(Schema.Struct({ type: Schema.String, text: Schema.optionalKey(Schema.String) })),
  isError: Schema.optionalKey(Schema.Boolean),
})
const ListedTool = Schema.Struct({ name: Schema.String })
const ToolsList = Schema.Struct({ tools: Schema.Array(ListedTool) })
const Response = Schema.fromJsonString(
  Schema.Struct({ id: Schema.optionalKey(Schema.Number), result: Schema.optionalKey(Schema.Json), error: Schema.optionalKey(Schema.Json) }),
)
const decodeResponse = Schema.decodeUnknownOption(Response)

/** `obvious-server.ts` over stdio as an MCP client: newline-delimited JSON-RPC, one request at a time. */
const session = Effect.gen(function* () {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const root = yield* plugin
  const requests = yield* Queue.unbounded<string>()
  const child = yield* spawner.spawn(
    ChildProcess.make('node', ['test/fixtures/obvious-server.ts'], {
      cwd: root,
      extendEnv: true,
      killSignal: 'SIGKILL',
      stdin: {
        stream: Stream.fromQueue(requests).pipe(
          Stream.map(line => `${line}\n`),
          Stream.encodeText,
        ),
        endOnDone: false,
      },
    }),
  )
  const responses = yield* Queue.unbounded<typeof Response.Type>()
  yield* child.stdout.pipe(
    Stream.decodeText(),
    Stream.splitLines,
    Stream.runForEach(line => Option.match(decodeResponse(line), { onNone: () => Effect.void, onSome: response => Queue.offer(responses, response) })),
    Effect.forkScoped,
  )
  let next = 0
  const request = (method: string, params: typeof Schema.Json.Type) =>
    Effect.gen(function* () {
      const id = ++next
      yield* Queue.offer(requests, JSON.stringify({ jsonrpc: '2.0', id, method, params }))
      const response = yield* Queue.take(responses).pipe(
        Effect.repeat({ until: candidate => candidate.id === id }),
        Effect.timeout('60 seconds'),
        Effect.catchTag('TimeoutError', () => Effect.die(new Error(`the MCP server did not answer ${method} in 60 s`))),
      )
      if (response.error !== undefined) return yield* Effect.die(new Error(`${method}: ${JSON.stringify(response.error)}`))

      return response.result ?? null
    })
  yield* request('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'obvious', version: '1.0.0' } })
  yield* Queue.offer(requests, JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }))

  return {
    tools: Effect.flatMap(request('tools/list', {}), payload => Schema.decodeUnknownEffect(ToolsList)(payload).pipe(Effect.orDie)).pipe(
      Effect.map(listed => listed.tools.map(tool => tool.name)),
    ),
    call: (name: string, args: typeof Schema.Json.Type) =>
      Effect.gen(function* () {
        const result = yield* Effect.flatMap(request('tools/call', { name, arguments: args }), payload =>
          Schema.decodeUnknownEffect(CallResult)(payload).pipe(Effect.orDie),
        )

        return { isError: result.isError === true, text: result.content.map(block => block.text ?? '').join('') }
      }),
  }
})

// Side by side: each case waits on a server of its own.
describe.concurrent('MCP errors guide the agent', () => {
  it.live(
    'a failing tool names the cause and its next step, never a raw JSON dump',
    () =>
      Effect.gen(function* () {
        const client = yield* session
        const names = yield* client.tools
        assert.include(names, 'obvious.fail')
        assert.include(names, 'tools.call')
        const failed = yield* client.call('obvious.fail', { note: 'nope' })
        assert.isTrue(failed.isError)
        assert.include(failed.text, 'obvious.fail failed: NoteMissing (note nope)')
        assert.include(failed.text, 'Add the note first: `notre tool obvious.add note=<text>`.')
        assert.match(failed.text, /\nnext: Add the note first/u)
        assert.notInclude(failed.text, '"_tag"')
        const invalid = yield* client.call('obvious.fail', {})
        assert.isTrue(invalid.isError)
        assert.include(invalid.text, 'invalid input for obvious.fail: ')
        assert.match(invalid.text, /\nnext: Check tools\/list for the inputSchema of obvious\.fail/u)
        const denied = yield* client.call('obvious.deny', {})
        assert.isTrue(denied.isError)
        assert.match(denied.text, /\nnext: obvious\/mcp-denied refused this call/u)
      }).pipe(Effect.provide(services()), Effect.orDie),
    // The child boots a real kernel and the MCP stdio server (2–5 s idle, more while the suite runs).
    60_000,
  )

  it.live(
    'tools.call with an unknown id suggests the closest exposed ids',
    () =>
      Effect.gen(function* () {
        const client = yield* session
        const result = yield* client.call('tools.call', { operation: 'obvious.fai', input: {} })
        assert.isTrue(result.isError)
        assert.include(result.text, 'obvious.fai is not an exposed tool here')
        assert.include(result.text, 'Did you mean obvious.fail?')
        assert.match(result.text, /\nnext: /u)
      }).pipe(Effect.provide(services()), Effect.orDie),
    // The child boots a real kernel and the MCP stdio server (2–5 s idle, more while the suite runs).
    60_000,
  )
})
