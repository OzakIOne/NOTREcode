import * as NodeSocketServer from '@effect/platform-node/NodeSocketServer'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { Socket } from 'effect/socket'
import { HostStartStep, hostStartStepWords } from '../src/contracts.ts'
import { CoordinatorMessageJson } from '../src/protocol.ts'
import { makeTestCoordinator } from '../src/testing.ts'
import { runWorker } from '../src/worker.ts'
import { live } from './cluster.ts'

/**
 * What the fleet itself holds when a person chooses a machine under "Runs on" (`fleet.hostConnect`): who a worker starts
 * NOTREcode for, the words of each step and the address a machine keeps. The whole click, with the pairing it ends in, is
 * in the pairing plugin's `fleet-machine-pairing.test.ts`.
 */

const desk = 'desk'

describe('choosing a machine of the fleet for a new thread', () => {
  // 20 s: a coordinator's socket and a worker, a real Node boot each.
  it.live(
    'a caller this machine has not joined starts nothing: the frame ends the join',
    () =>
      live(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const home = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-stranger-' })
          const server = yield* NodeSocketServer.makeWebSocket({ port: 0, host: '127.0.0.1', maxPayload: 1024 * 1024 })
          yield* Effect.forkScoped(
            server
              .run(socket =>
                Effect.scoped(
                  Effect.gen(function* () {
                    const writer = yield* socket.writer
                    yield* Effect.flatMap(Socket.readerString(socket), pull => pull)
                    yield* writer.write(
                      Schema.encodeSync(CoordinatorMessageJson)({
                        _tag: 'StartNotrecode',
                        requestId: 'stranger',
                        caller: { owner: true, kind: 'human', id: 'local' },
                        origin: 'http://127.0.0.1:1',
                        stopAt: null,
                      }),
                    )
                    yield* Effect.never
                  }),
                ),
              )
              .pipe(Effect.ignore),
          )
          const address = server.address
          const port = address._tag === 'InetAddressV4' || address._tag === 'InetAddressV6' ? address.port : 0
          const ended = yield* runWorker({
            url: `ws://127.0.0.1:${port}`,
            token: 'a-token-it-does-not-know',
            workerId: desk,
            homeDirectory: path.join(home, 'worker'),
            slots: 1,
            // Any program the worker would start leaves a line there.
            notrecode: { argv: ['/bin/sh', '-c', 'echo "$0 $*" >> "$HOME/calls"'], env: { HOME: home, NOTRECODE_HOME: home } },
          }).pipe(Effect.scoped, Effect.flip, Effect.timeout('5 seconds'))
          assert.include(ended.message, 'expected Welcome')
          assert.isFalse(yield* fs.exists(path.join(home, 'calls')), 'nothing ran on the machine')
        }),
      ),
    20_000,
  )

  // The words are the closed list of steps: a step with no words, or words for a step that does not exist, is a red.
  it('every step a click can be on has its words, in the present tense', () => {
    assert.deepStrictEqual(Object.keys(hostStartStepWords).toSorted(), [...HostStartStep.literals].toSorted())
    for (const words of Object.values(hostStartStepWords)) assert.match(words, /^[A-Z][^.!?]*…$/u, words)
  })

  it.live('the address a machine is paired at is the same after a restart', () =>
    live(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const notrecodePortsFile = path.join(yield* fs.makeTempDirectoryScoped(), 'notrecode-ports.json')
        const origin = Effect.scoped(
          Effect.flatMap(makeTestCoordinator({ leaseTtlMs: 10_000, heartbeatMs: 1_000, notrecodePortsFile }), coordinator => coordinator.notrecodeOrigin(desk)),
        )
        assert.strictEqual(yield* origin, yield* origin)
      }),
    ),
  )
})
