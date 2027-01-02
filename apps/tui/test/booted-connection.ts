import * as NodeServices from '@effect/platform-node/NodeServices'
import { localConnection } from '@notrecode/sdk'
import type { Connection } from '@notrecode/sdk/client'
import { Effect } from 'effect'
import { scratchHome } from './harness.ts'

/**
 * `localConnection` with its runtime already started. The connection starts on its first call, and loading the built-ins
 * takes seconds the first time in a process. A TUI opened on a connection that has not started spends that time inside
 * its first ten-second frame wait, so a loaded host fails the test before the screen it is about was drawn.
 */
export const bootedConnection = (options: Parameters<typeof localConnection>[0]): Effect.Effect<Connection> => {
  const connection = localConnection(options)
  return connection.participant.pipe(
    Effect.as(connection),
    Effect.onError(() => connection.close),
  )
}

/**
 * Starts and closes one throwaway runtime that names no plugin, so a boot loads what the test file's row in
 * `test/boot.gen.json` records and not a list somebody wrote by hand.
 *
 * Await it once at the top of a test file: the first start in a process imports the distribution's entry modules and the
 * plugins' own code, seconds on a loaded host, and a file's imports are outside its tests' time limits where a start
 * inside one would spend that time in a frame wait. Every later start in that process is a fraction of a second.
 */
export const loadedBoot = async (options?: { readonly config?: boolean }): Promise<void> => {
  await Effect.runPromise(
    Effect.gen(function* () {
      // The SDK adds the settings plugin only where `config` asks for it.
      const connection = yield* bootedConnection({ home: yield* scratchHome({}), project: null, config: options?.config === true })
      yield* connection.close
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
}
