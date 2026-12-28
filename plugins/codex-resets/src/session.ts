import { Effect, Option, Queue, Schema, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import type { ResetSession } from './saved.ts'

const decode = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Struct({ id: Schema.Int, result: Schema.Json })))
export const openSession = Effect.fn('codex-resets connect')(function* (profile: string, binary: string) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const child = yield* spawner.spawn(
    ChildProcess.make(binary, ['app-server'], { env: { CODEX_HOME: profile }, extendEnv: true, stdin: 'pipe', stdout: 'pipe', stderr: 'ignore' }),
  )
  const writes = yield* Queue.unbounded<string>()
  const replies = yield* Queue.unbounded<{ id: number; result: unknown }>()
  yield* Effect.forkScoped(Stream.run(Stream.fromQueue(writes).pipe(Stream.encodeText), child.stdin).pipe(Effect.ignore))
  yield* Effect.forkScoped(
    child.stdout.pipe(
      Stream.decodeText(),
      Stream.splitLines,
      Stream.runForEach(line => {
        const reply = decode(line)
        return Option.isSome(reply) ? Queue.offer(replies, reply.value) : Effect.void
      }),
      Effect.ignore,
    ),
  )
  const send = (message: { method: string; id?: number; params?: Schema.Json | undefined }) => Queue.offer(writes, JSON.stringify(message) + '\n')
  const call = Effect.fn(function* (id: number, method: string, params?: Schema.Json) {
    yield* send({ id, method, params })
    const reply = yield* Queue.take(replies)
    if (reply.id !== id) return yield* Effect.fail('Unexpected Codex reply')

    return reply.result
  })
  yield* call(1, 'initialize', { clientInfo: { name: 'notrecode', title: 'NOTREcode', version: '0.1.0' } })
  yield* send({ method: 'initialized' })

  return { read: call(2, 'account/rateLimits/read'), consume: params => call(3, 'account/rateLimitResetCredit/consume', params) } satisfies ResetSession
})
