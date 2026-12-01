import * as NodeSocketServer from '@effect/platform-node/NodeSocketServer'
import { assert, describe, it } from '@effect/vitest'
import { Deferred, Effect, Fiber, FileSystem, Option, Ref, Schema } from 'effect'
import { Socket } from 'effect/socket'
import { makeCoordinator } from '../src/coordinator.ts'
import { type CoordinatorMessage, CoordinatorMessageJson, type WorkerMessage, WorkerMessageJson } from '../src/protocol.ts'
import { runWorker } from '../src/worker.ts'
import { live } from './cluster.ts'

/**
 * The fleet handshake a rolling upgrade depends on: a worker sends the wire versions it speaks in its `Hello`, the
 * coordinator answers with the highest one both sides speak in `Welcome`, and a pair with no overlap is refused before
 * anything else happens. A worker and a coordinator from before this handshake send no version and speak version 1, so
 * both directions of the deployed wire still meet.
 */

const wiredWorkerId = 'wire-1'

/** The capabilities a current worker sends; the caller adds the versions. */
const capabilities: Extract<WorkerMessage, { _tag: 'Hello' }>['capabilities'] = {
  cpus: 1,
  slots: 1,
  tools: ['node'],
  platform: 'test',
  streams: true,
}

/** One hand-written enrollment: send this `Hello`, then keep the frame the coordinator answers with. */
const handshake = (input: { readonly url: string; readonly hello: WorkerMessage }) =>
  Effect.gen(function* () {
    const socket = yield* Socket.makeWebSocket(input.url)
    const writer = yield* socket.writer
    const pull = yield* Socket.readerString(socket)
    const greeting = yield* Deferred.make<CoordinatorMessage>()
    // A WebSocket only flushes to a peer whose frames are read, so this reader stays forked for the test's whole scope.
    yield* Effect.forkScoped(
      pull.pipe(
        Effect.flatMap(texts =>
          Effect.sync(() => {
            for (const text of texts) {
              const frame = Schema.decodeUnknownOption(CoordinatorMessageJson)(text)
              if (Option.isNone(frame)) continue
              // Welcome and Denied are the two answers to a Hello: whichever arrives ends the handshake.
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
    if (Option.isNone(answered))
      assert.fail(`${input.hello._tag === 'Hello' ? input.hello.workerId : input.hello._tag} was neither welcomed nor denied within 5 s`)
    return Option.getOrThrow(answered)
  })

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

const noCommonVersion = 'No common fleet protocol version'

describe('the fleet wire version handshake', () => {
  // 10 s: a real coordinator and a hand-written WebSocket client, as `old-worker-stream.test.ts` does.
  it.live(
    'an incompatible worker never enrolls, and its scoped token still works once it asks for a supported version',
    () =>
      live(
        Effect.gen(function* () {
          const coordinator = yield* makeCoordinator({ leaseTtlMs: 10_000, heartbeatMs: 1_000 })
          // Bound to one worker id and spent by its first successful join: the same token has to work after a refusal,
          // so a refusal that consumed it would be visible here instead of on a real rollout.
          const token = yield* coordinator.issueEnrollmentToken(60_000, { workerId: wiredWorkerId })
          const hello = (wireVersions: ReadonlyArray<number> | undefined): WorkerMessage => {
            const enroll: Extract<WorkerMessage, { _tag: 'Hello' }> = { _tag: 'Hello', token, workerId: wiredWorkerId, capabilities, cachedBlobs: [] }
            return wireVersions === undefined ? enroll : { ...enroll, wireVersions: [...wireVersions] }
          }

          const refused = yield* handshake({ url: coordinator.url, hello: hello([99]) })
          if (refused._tag !== 'Denied') {
            assert.fail(`a worker speaking only [99] was answered with ${refused._tag}: it must be denied before any session exists`)
            return
          }
          assert.include(refused.reason, noCommonVersion)
          assert.include(refused.reason, 'mao worker join')
          assert.deepStrictEqual(yield* coordinator.liveWorkers, [], 'the refused worker never joined')
          assert.strictEqual(coordinator.outstanding(wiredWorkerId), 0, 'nothing was sent to a refused worker')

          // The same token, now asking for a version this coordinator speaks: the handshake settles on 1.
          const welcomed = yield* handshake({ url: coordinator.url, hello: hello([99, 1]) })
          if (welcomed._tag !== 'Welcome') {
            assert.fail(`the same enrollment was answered with ${welcomed._tag} instead of a Welcome`)
            return
          }
          assert.strictEqual(welcomed.wireVersion, 1, 'the coordinator names the version both sides speak')
          const joined = yield* coordinator.liveWorkers
          assert.deepStrictEqual(
            joined.map(worker => worker.id),
            [wiredWorkerId],
            'exactly one join, so the denied attempt left no session and the token still enrolled it',
          )
        }),
      ),
    10_000,
  )

  // 10 s: a hand-written WebSocket client; the coordinator is real, the worker is not.
  it.live(
    'a Hello carrying no versions joins as version 1, as the already shipped worker does',
    () =>
      live(
        Effect.gen(function* () {
          const coordinator = yield* makeCoordinator({ leaseTtlMs: 10_000, heartbeatMs: 1_000 })
          const token = yield* coordinator.issueEnrollmentToken(60_000, { workerId: 'old-1' })
          const greeted = yield* handshake({
            url: coordinator.url,
            hello: { _tag: 'Hello', token, workerId: 'old-1', capabilities: { ...capabilities, platform: 'legacy' }, cachedBlobs: [] },
          })
          if (greeted._tag !== 'Welcome') {
            assert.fail(`a worker built before the handshake was answered with ${greeted._tag}`)
            return
          }
          assert.strictEqual(greeted.wireVersion, 1, 'a new coordinator names the version an old worker speaks')
          yield* coordinator.awaitWorker('old-1')
        }),
      ),
    10_000,
  )

  // 10 s: a real worker (`runWorker`) against a loopback coordinator fixture, as below.
  it.live(
    'a real worker joins a coordinator built before the handshake, which names no version',
    () =>
      live(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const home = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-wire-version-worker-' })
          // The `Welcome` an already shipped coordinator sends: no `wireVersion`, so the session speaks version 1.
          const coordinator = yield* greetingCoordinator({ _tag: 'Welcome', heartbeatMs: 1_000 })
          const joined = yield* Deferred.make<void>()
          yield* Effect.forkScoped(
            Effect.scoped(
              runWorker({
                url: coordinator.url,
                token: 'enrollment-token',
                workerId: wiredWorkerId,
                homeDirectory: home,
                slots: 1,
                onJoined: Deferred.succeed(joined, undefined),
              }),
            ),
          )
          const hello = yield* Deferred.await(coordinator.hello).pipe(Effect.timeoutOption('5 seconds'))
          if (Option.isNone(hello)) {
            assert.fail('the worker never sent its Hello')
            return
          }
          const welcomed = yield* Deferred.await(joined).pipe(Effect.timeoutOption('5 seconds'))
          assert.isTrue(Option.isSome(welcomed), 'a Welcome with no version is version 1, so the worker reports its join')
        }),
      ),
    10_000,
  )

  // 10 s: a real worker (`runWorker`) against a loopback coordinator fixture, so a real Hello and a real Welcome cross a socket.
  it.live(
    'a real worker never reports a join when the coordinator picks a version it does not speak',
    () =>
      live(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const home = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-wire-version-worker-' })
          const coordinator = yield* greetingCoordinator({ _tag: 'Welcome', heartbeatMs: 1_000, wireVersion: 99 })
          const joined = yield* Ref.make(false)
          const exiting = yield* Effect.forkScoped(
            Effect.scoped(
              Effect.result(
                runWorker({
                  url: coordinator.url,
                  token: 'enrollment-token',
                  workerId: wiredWorkerId,
                  homeDirectory: home,
                  slots: 1,
                  onJoined: Ref.set(joined, true),
                }),
              ),
            ),
          )
          const hello = yield* Deferred.await(coordinator.hello).pipe(Effect.timeoutOption('5 seconds'))
          if (Option.isNone(hello)) {
            assert.fail('the worker never sent its Hello')
            return
          }
          if (hello.value._tag !== 'Hello') return
          assert.deepStrictEqual(hello.value.wireVersions, [1], 'a current worker names the versions it speaks')

          const awaited = yield* Fiber.await(exiting).pipe(Effect.timeoutOption('5 seconds'))
          if (Option.isNone(awaited)) {
            assert.fail('the worker kept running after a Welcome naming a version it does not speak')
            return
          }
          assert.isFalse(yield* Ref.get(joined), 'onJoined never runs for a version this worker does not speak')
          if (awaited.value._tag !== 'Success') {
            assert.fail('the worker defected instead of refusing the session')
            return
          }
          const outcome = awaited.value.value
          if (outcome._tag !== 'Failure') {
            assert.fail('a worker greeted with an unsupported version must fail, not serve frames it cannot read')
            return
          }
          assert.strictEqual(outcome.failure._tag, 'WorkerError')
          if (outcome.failure._tag !== 'WorkerError') return
          assert.include(outcome.failure.message, '99')
          assert.include(outcome.failure.hint, 'mao upgrade')
        }),
      ),
    10_000,
  )
  // 10 s: a real worker (`runWorker`) against a loopback coordinator fixture that answers the refusal a coordinator sends.
  it.live(
    'a refused enrollment for want of a common version sends the operator to the upgrade, not to a fresh token',
    () =>
      live(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const home = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-wire-version-worker-' })
          // The sentence `coordinator.ts` `noCommonWireVersion` sends today, verbatim: a version refusal never spends the
          // enrollment, so the same token works again once one side is upgraded.
          const coordinator = yield* greetingCoordinator({
            _tag: 'Denied',
            reason: `${noCommonVersion}; upgrade maocode on the worker or coordinator, then run mao worker join again.`,
          })
          const outcome = yield* Effect.scoped(
            Effect.result(runWorker({ url: coordinator.url, token: 'enrollment-token', workerId: wiredWorkerId, homeDirectory: home, slots: 1 })),
          )
          if (outcome._tag !== 'Failure') {
            assert.fail('a denied enrollment must fail, not serve frames')
            return
          }
          if (outcome.failure._tag !== 'EnrollmentDenied') {
            assert.fail(`a denied enrollment failed with ${outcome.failure._tag} instead of EnrollmentDenied`)
            return
          }
          assert.include(outcome.failure.reason, noCommonVersion, "the coordinator's own sentence reaches the operator")
          assert.include(outcome.failure.hint, 'mao upgrade', 'the next step is an upgrade on one side')
          assert.notInclude(outcome.failure.hint, 'fresh token', 'a version refusal never spends the enrollment, so no re-enrollment')
        }),
      ),
    10_000,
  )

  // 10 s: a real worker against a loopback fixture answering an ordinary refusal.
  it.live(
    'an ordinary refusal still asks for a fresh enrollment token',
    () =>
      live(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const home = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-wire-version-worker-' })
          const coordinator = yield* greetingCoordinator({ _tag: 'Denied', reason: 'enrollment token expired' })
          const outcome = yield* Effect.scoped(
            Effect.result(runWorker({ url: coordinator.url, token: 'enrollment-token', workerId: wiredWorkerId, homeDirectory: home, slots: 1 })),
          )
          if (outcome._tag !== 'Failure' || outcome.failure._tag !== 'EnrollmentDenied') {
            assert.fail('an expired token must be refused as EnrollmentDenied')
            return
          }
          assert.include(outcome.failure.hint, 'fresh token')
          assert.include(outcome.failure.hint, 'mao fleet enroll --worker-id')
          assert.notInclude(outcome.failure.hint, 'mao upgrade', 'a spent token is not an upgrade problem')
        }),
      ),
    10_000,
  )
})
