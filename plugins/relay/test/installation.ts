import { KeyIdentities } from '@notrecode/runtime-contracts/key-identity'
import { startInstallation, type InstallationOptions } from '@notrecode/federation/node'
import { Effect, FileSystem, Path } from 'effect'
import { relayCryptoLayer } from '../src/channel.ts'

/** A fresh publisher identity for signed catalog fixtures. */
export const testPublisher = Effect.gen(function* () {
  const keys = yield* KeyIdentities
  return yield* keys.generate
}).pipe(Effect.provide(relayCryptoLayer))

/** Each peer gets a separate database removed with the test scope. */
export const testInstallation = Effect.fn(function* (options: Pick<InstallationOptions, 'plugins'>) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  return yield* startInstallation({ ...options, databasePath: path.join(yield* fs.makeTempDirectoryScoped({ prefix: 'nkc-' }), 'installation.sqlite') })
})
