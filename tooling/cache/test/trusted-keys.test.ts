import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { Option } from 'effect'
import { readTrustedKeys, TrustedKeysInvalid, TrustedKeysMissing, trustedKeysJson, trustedKeysWriteTarget } from '../keys.ts'
import { readTrusted } from '../../gates/cache.ts'
import { type TrustedKeys } from '../store.ts'

/**
 * The trust list is local: the names and public keys a machine trusts live in `trusted-keys.json` outside the repository,
 * the checkout's `.notrecode/` first and the installation home (`$NOTRECODE_HOME`) second. Names here are invented.
 */

const alpha: TrustedKeys = { keys: [{ name: 'host-a', publicKey: 'AAAA' }] }
const beta: TrustedKeys = { keys: [{ name: 'host-b', publicKey: 'BBBB' }] }

/** A checkout and an installation home, both empty scratch directories. */
const scratch = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'trust-root-' })
  const home = yield* fs.makeTempDirectoryScoped({ prefix: 'trust-home-' })
  yield* fs.makeDirectory(path.join(root, '.notrecode'), { recursive: true })

  return { fs, path, root, home, env: { NOTRECODE_HOME: home } }
})

describe('the local trust list', () => {
  it.effect('names the setup step when no list exists, with both places it is read from', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { root, home, env, path } = yield* scratch
        const missing = yield* Effect.flip(readTrustedKeys({ root, env }))
        if (!(missing instanceof TrustedKeysMissing)) return assert.fail('no list must name the missing list')
        assert.deepStrictEqual(missing.files, [path.join(root, '.notrecode', 'trusted-keys.json'), path.join(home, 'trusted-keys.json')])
        assert.include(missing.hint, 'enroll --write', 'the hint is the command that makes this machine’s own line')
        assert.include(missing.hint, path.join(home, 'trusted-keys.json'), 'and the file it writes')
      }).pipe(Effect.provide(NodeServices.layer)),
    ),
  )

  it.effect('reads the installation list, and the checkout list wins when both exist', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { fs, root, home, env, path } = yield* scratch
        yield* fs.writeFileString(path.join(home, 'trusted-keys.json'), trustedKeysJson(alpha))
        assert.deepStrictEqual(yield* readTrustedKeys({ root, env }), alpha)

        yield* fs.writeFileString(path.join(root, '.notrecode', 'trusted-keys.json'), trustedKeysJson(beta))
        assert.deepStrictEqual(yield* readTrustedKeys({ root, env }), beta, 'a checkout that names its own list keeps it')
      }).pipe(Effect.provide(NodeServices.layer)),
    ),
  )

  it.effect('refuses a list that does not decode instead of trusting nobody', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { fs, root, home, env, path } = yield* scratch
        yield* fs.writeFileString(path.join(home, 'trusted-keys.json'), '{ "keys": "not a list" }')
        const invalid = yield* Effect.flip(readTrustedKeys({ root, env }))
        if (!(invalid instanceof TrustedKeysInvalid)) return assert.fail('an undecodable list must be refused')
        assert.include(invalid.hint, 'enroll --write', 'the hint names the command that writes a fresh list')
      }).pipe(Effect.provide(NodeServices.layer)),
    ),
  )

  it.effect('enrols into the file it reads, else into the installation home, and never the repository', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { fs, root, home, env, path } = yield* scratch
        const fresh = yield* trustedKeysWriteTarget({ root, env })
        assert.strictEqual(fresh, path.join(home, 'trusted-keys.json'), 'a new list is made in the installation home')

        yield* fs.writeFileString(path.join(root, '.notrecode', 'trusted-keys.json'), trustedKeysJson(beta))
        assert.strictEqual(yield* trustedKeysWriteTarget({ root, env }), path.join(root, '.notrecode', 'trusted-keys.json'))
      }).pipe(Effect.provide(NodeServices.layer)),
    ),
  )

  it.effect('without an installation home it reads and writes only the checkout', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { root, path } = yield* scratch
        const missing = yield* Effect.flip(readTrustedKeys({ root, env: {} }))
        if (!(missing instanceof TrustedKeysMissing)) return assert.fail('no list must name the missing list')
        assert.deepStrictEqual(missing.files, [path.join(root, '.notrecode', 'trusted-keys.json')])
        assert.strictEqual(yield* trustedKeysWriteTarget({ root, env: {} }), path.join(root, '.notrecode', 'trusted-keys.json'))
      }).pipe(Effect.provide(NodeServices.layer)),
    ),
  )

  it.effect('a machine with no list runs its gates cold: the cache is off, and that is not a failure', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { fs, root, home, env, path } = yield* scratch
        assert.isTrue(Option.isNone(yield* readTrusted({ root, env })), 'no list: nothing is trusted, so the cache is off')
        yield* fs.writeFileString(path.join(home, 'trusted-keys.json'), trustedKeysJson(alpha))
        assert.isTrue(Option.isSome(yield* readTrusted({ root, env })), 'with a list the cache is on')
      }).pipe(Effect.provide(NodeServices.layer)),
    ),
  )
})
