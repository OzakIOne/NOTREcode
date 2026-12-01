import * as NodeSocketServer from '@effect/platform-node/NodeSocketServer'
import { assert, describe, it } from '@effect/vitest'
import { Deferred, Effect, FileSystem, Option, Schema } from 'effect'
import { Socket } from 'effect/socket'
import { makeCoordinator } from '../src/coordinator.ts'
import { type CoordinatorMessage, CoordinatorMessageJson, type WorkerMessage, WorkerMessageJson } from '../src/protocol.ts'
import { runWorker } from '../src/worker.ts'
import { live } from './cluster.ts'

/**
 * What a worker declares about itself beyond its machine's size: the warm checkouts it already holds (`repositories`) and
 * the accelerator kinds its operator asserts (`accelerators`). Both are lower-case opaque keys an owner supplied — never a
 * path, a URL, a git remote or a credential, and never discovered by this side: the worker advertises what it was told,
 * deduplicated and sorted, so two machines declaring one set read alike on `fleet.workers`. Additive optional fields, so
 * an older Hello and an older coordinator both keep working without a wire version bump.
 */

/** The capabilities a current worker sends; the caller adds the versions. */
const legacyCapabilities: Extract<WorkerMessage, { _tag: 'Hello' }>['capabilities'] = {
  cpus: 1,
  slots: 1,
  tools: ['node'],
  platform: 'legacy',
}

/** A coordinator fixture: greets whatever enrolls with one hand-written `Welcome`, and hands back the `Hello` it got. */
const greetingCoordinator = (welcome: CoordinatorMessage) =>
  Effect.gen(function* () {
    const server = yield* NodeSocketServer.makeWebSocket({ port: 0, host: '127.0.0.1', maxPayload: 1024 * 1024 })
    const hello = yield* Deferred.make<WorkerMessage>()
    const encode = Schema.encodeSync(CoordinatorMessageJson)
    yield* Effect.forkScoped(
      server
        .run(socket =>
          Effect.scoped(
            Effect.gen(function* () {
              const writer = yield* socket.writer
              const pull = yield* Socket.readerString(socket)
              for (const text of yield* pull) {
                const frame = Schema.decodeUnknownOption(WorkerMessageJson)(text)
                if (Option.isNone(frame) || frame.value._tag !== 'Hello') continue
                yield* Deferred.succeed(hello, frame.value)
                yield* writer.write(encode(welcome))
              }
            }),
          ),
        )
        .pipe(Effect.ignore),
    )
    const address = server.address
    const port = address._tag === 'InetAddressV4' || address._tag === 'InetAddressV6' ? address.port : 0
    return { url: `ws://127.0.0.1:${port}`, hello }
  })

/** One hand-written enrollment: send this `Hello`, then keep the frame the coordinator answers with. */
const handshake = (input: { readonly url: string; readonly hello: WorkerMessage }) =>
  Effect.gen(function* () {
    const socket = yield* Socket.makeWebSocket(input.url)
    const writer = yield* socket.writer
    const pull = yield* Socket.readerString(socket)
    const greeting = yield* Deferred.make<CoordinatorMessage>()
    yield* Effect.forkScoped(
      pull.pipe(
        Effect.flatMap(texts =>
          Effect.sync(() => {
            for (const text of texts) {
              const frame = Schema.decodeUnknownOption(CoordinatorMessageJson)(text)
              if (Option.isNone(frame)) continue
              if (frame.value._tag === 'Welcome' || frame.value._tag === 'Denied') Deferred.doneUnsafe(greeting, Effect.succeed(frame.value))
            }
          }),
        ),
        Effect.forever,
        Effect.ignore,
      ),
    )
    yield* writer.write(Schema.encodeSync(WorkerMessageJson)(input.hello))
    const answered = yield* Deferred.await(greeting).pipe(Effect.timeoutOption('5 seconds'))
    if (Option.isNone(answered)) assert.fail('the enrollment was neither welcomed nor denied within 5 s')
    return Option.getOrThrow(answered)
  })

/** The `Hello` a real worker in `home` sends to `url`, or the line that says it never sent one. */
const helloOf = (input: {
  readonly home: string
  readonly workerId: string
  readonly repositories?: ReadonlyArray<string> | undefined
  readonly accelerators?: ReadonlyArray<string> | undefined
}) =>
  Effect.gen(function* () {
    const coordinator = yield* greetingCoordinator({ _tag: 'Welcome', heartbeatMs: 1_000 })
    yield* Effect.forkScoped(
      Effect.scoped(
        Effect.ignore(
          runWorker({
            url: coordinator.url,
            token: 'enrollment-token',
            workerId: input.workerId,
            homeDirectory: input.home,
            slots: 1,
            ...(input.repositories === undefined ? {} : { repositories: input.repositories }),
            ...(input.accelerators === undefined ? {} : { accelerators: input.accelerators }),
          }),
        ),
      ),
    )
    const hello = yield* Deferred.await(coordinator.hello).pipe(Effect.timeoutOption('5 seconds'))
    if (Option.isNone(hello)) return yield* Effect.die(`the worker ${input.workerId} never sent its Hello`)
    if (hello.value._tag !== 'Hello') return yield* Effect.die(`the worker sent a ${hello.value._tag} instead of a Hello`)
    return hello.value
  })

/** The worker's own failure when the join refuses a declaration, or a died test when it joined instead. */
const refusalOf = (input: {
  readonly home: string
  readonly workerId: string
  readonly repositories?: ReadonlyArray<string> | undefined
  readonly accelerators?: ReadonlyArray<string> | undefined
}) =>
  Effect.gen(function* () {
    const coordinator = yield* greetingCoordinator({ _tag: 'Welcome', heartbeatMs: 1_000 })
    const outcome = yield* Effect.scoped(
      Effect.result(
        runWorker({
          url: coordinator.url,
          token: 'enrollment-token',
          workerId: input.workerId,
          homeDirectory: input.home,
          slots: 1,
          ...(input.repositories === undefined ? {} : { repositories: input.repositories }),
          ...(input.accelerators === undefined ? {} : { accelerators: input.accelerators }),
        }),
      ),
    )
    if (outcome._tag !== 'Failure') return yield* Effect.die('the worker joined with a declaration it must refuse')
    if (outcome.failure._tag !== 'WorkerError') return yield* Effect.die(`the worker failed with ${outcome.failure._tag}, not a WorkerError`)
    return outcome.failure
  })

describe('what a worker declares about itself at join', () => {
  // 10 s: a real worker and a loopback coordinator fixture, as `wire-version.test.ts` does.
  it.live(
    'a worker advertises the repositories and accelerators it was told, distinct and sorted',
    () =>
      live(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const home = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-join-capabilities-' })
          const hello = yield* helloOf({
            home,
            workerId: 'declared-1',
            repositories: ['zeta', 'alpha', 'alpha'],
            accelerators: ['nvidia-h100', 'mps'],
          })
          assert.deepStrictEqual(
            hello.capabilities.repositories,
            ['alpha', 'zeta'],
            'the duplicates are dropped and the keys sorted, so two machines declaring one set read alike',
          )
          assert.deepStrictEqual(hello.capabilities.accelerators, ['mps', 'nvidia-h100'], 'a second array is normalized the same way')
        }),
      ),
    10_000,
  )

  // 10 s: a real worker and a loopback coordinator fixture.
  it.live(
    "a worker that was told nothing advertises neither field, and nothing it found on the machine",
    () =>
      live(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const home = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-join-capabilities-' })
          const hello = yield* helloOf({ home, workerId: 'declared-2' })
          assert.isFalse(
            'repositories' in hello.capabilities,
            'a declaration nobody made is absent, not an empty list, and never a scan of this machine',
          )
          assert.isFalse('accelerators' in hello.capabilities, 'no accelerator is asserted on the operator\u2019s behalf')
        }),
      ),
    10_000,
  )

  // 10 s: a real worker; the refusal happens before it dials, so the fixture never sees a Hello.
  it.live(
    'a repository key that is a path, a URL or a secret-shaped string is refused by name, not advertised',
    () =>
      live(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const home = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-join-capabilities-' })
          const refusal = yield* refusalOf({
            home,
            workerId: 'declared-3',
            repositories: ['warm-checkout', 'Alpha', '../etc/passwd', 'secret:CLI_TOKEN'],
          })
          assert.include(refusal.message, 'Alpha', 'the operator is told which keys the flag cannot declare')
          assert.include(refusal.message, '../etc/passwd')
          assert.include(refusal.message, 'secret:CLI_TOKEN')
          assert.notInclude(refusal.message, 'warm-checkout', 'a key that was fine is not blamed')
          assert.include(refusal.hint, '--repositories', 'the hint names the flag to fix, and what a key may be')
        }),
      ),
    10_000,
  )

  // 10 s: a real worker; the refusal happens before it dials.
  it.live(
    'an accelerator kind shaped like a raw secret is refused rather than sent',
    () =>
      live(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const home = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-join-capabilities-' })
          const refusal = yield* refusalOf({ home, workerId: 'declared-4', accelerators: ['ghp_A1b2C3d4E5f6G7h8I9j0'] })
          assert.include(refusal.message, 'ghp_A1b2C3d4E5f6G7h8I9j0', 'a credential-shaped key is named and never carried')
          assert.include(refusal.hint, '--accelerators')
        }),
      ),
    10_000,
  )

  // 10 s: a real worker; the refusal happens before it dials.
  it.live(
    'a declaration past the bound is refused instead of truncated',
    () =>
      live(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const home = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-join-capabilities-' })
          const refusal = yield* refusalOf({
            home,
            workerId: 'declared-5',
            repositories: Array.from({ length: 33 }, (_unused, index) => `repo-${index}`),
          })
          assert.include(refusal.message, '33')
          assert.include(refusal.message, 'at most 32', 'the bound is stated, so the operator knows what to cut')
        }),
      ),
    10_000,
  )

  // 10 s: a hand-written WebSocket client against a real coordinator.
  it.live(
    'a Hello from a worker built before these fields still enrolls',
    () =>
      live(
        Effect.gen(function* () {
          const coordinator = yield* makeCoordinator({ leaseTtlMs: 10_000, heartbeatMs: 1_000 })
          const token = yield* coordinator.issueEnrollmentToken(60_000, { workerId: 'legacy-1' })
          const greeted = yield* handshake({
            url: coordinator.url,
            hello: { _tag: 'Hello', token, workerId: 'legacy-1', capabilities: legacyCapabilities, cachedBlobs: [] },
          })
          if (greeted._tag !== 'Welcome') {
            assert.fail(`a Hello carrying neither declaration was answered with ${greeted._tag}`)
            return
          }
          const joined = yield* coordinator.liveWorkers
          assert.strictEqual(joined.length, 1, 'the worker joined')
          assert.isFalse('repositories' in joined[0]!.capabilities, 'a coordinator reads an older worker as declaring nothing')
        }),
      ),
    10_000,
  )

  // 10 s: a real worker and a real coordinator; additive fields need no wire version bump.
  it.live(
    'a real coordinator keeps the declarations of a worker that joined with them',
    () =>
      live(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const home = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-join-capabilities-' })
          const coordinator = yield* makeCoordinator({ leaseTtlMs: 10_000, heartbeatMs: 1_000 })
          const token = yield* coordinator.issueEnrollmentToken(60_000, { workerId: 'declared-6' })
          yield* Effect.forkScoped(
            Effect.scoped(
              Effect.ignore(
                runWorker({
                  url: coordinator.url,
                  token,
                  workerId: 'declared-6',
                  homeDirectory: home,
                  slots: 1,
                  repositories: ['maocode', 'warm-checkout'],
                  accelerators: ['nvidia-h100'],
                }),
              ),
            ),
          )
          yield* coordinator.awaitWorker('declared-6')
          const joined = yield* coordinator.liveWorkers
          const worker = joined.find(session => session.id === 'declared-6')
          if (worker === undefined) {
            assert.fail('the worker that was awaited is not among the live workers')
            return
          }
          assert.deepStrictEqual(worker.capabilities.repositories, ['maocode', 'warm-checkout'])
          assert.deepStrictEqual(worker.capabilities.accelerators, ['nvidia-h100'])
        }),
      ),
    10_000,
  )
})
