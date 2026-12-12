import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Option, Redacted, Ref, type Scope } from 'effect'
import { addArguments, keychainBackend } from '../src/keychain.ts'

/**
 * The macOS keychain, against the real `/usr/bin/security`: opt-in (`NOTRECODE_TEST_KEYCHAIN=1`) so a normal run never
 * writes to this person's keychain, and always under a `maocode-test-<hex>` service, deleted when the test ends.
 */
const optedIn = globalThis.process.env['NOTRECODE_TEST_KEYCHAIN'] === '1'
const absent =
  globalThis.process.platform === 'darwin'
    ? optedIn
      ? false
      : 'the macOS keychain test writes real items: set NOTRECODE_TEST_KEYCHAIN=1 to run it'
    : 'the macOS keychain exists only on darwin'

/** The value the round trip stores: no output, error or argv of this store may contain it. */
const value = 'sk-keychain-test-never-printed'

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), 20_000)

/**
 * A scratch home (for the names index) and a `maocode-test-<hex>` service. `cleanup` deletes every alias the test wrote;
 * it runs from `Effect.ensuring` rather than a scope finalizer, because deleting spawns `security` and a scope that is
 * closing refuses new child processes.
 */
const session = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const home = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-keychain-' })
  const namespace = `maocode-test-${globalThis.crypto.randomUUID().replaceAll('-', '').slice(0, 12)}`
  const backend = yield* keychainBackend({ home, namespace })
  const written = yield* Ref.make<ReadonlyArray<string>>([])
  const remove = backend.remove
  const store = (alias: string, secret: string) =>
    Effect.gen(function* () {
      const set = backend.set
      if (set === undefined) return yield* Effect.die('the keychain backend is writable')
      yield* Ref.update(written, aliases => [...aliases, alias])
      return yield* set({ alias, value: Redacted.make(secret) })
    })
  const cleanup =
    remove === undefined
      ? Effect.void
      : Ref.get(written).pipe(Effect.flatMap(aliases => Effect.forEach(aliases, alias => Effect.ignore(remove(alias)), { concurrency: 1 })))
  return { namespace, backend, store, cleanup }
})

describe.skipIf(absent)('the macOS keychain backend', () => {
  live('stores, reads, lists and deletes a value under a test-only service, and says where', () =>
    Effect.gen(function* () {
      const { namespace, backend, store, cleanup } = yield* session
      yield* Effect.gen(function* () {
        const probe = yield* backend.probe
        assert.strictEqual(probe.state, 'ready', `the login keychain is unlocked on this machine: ${String(probe.next)}`)
        assert.include(probe.location, namespace)

        const stored = yield* store('NOTRECODE_TEST_ALIAS', value)
        assert.include(stored.location, namespace)

        const read = yield* backend.get('NOTRECODE_TEST_ALIAS')
        assert.isTrue(Option.isSome(read))
        assert.strictEqual(Option.isSome(read) ? Redacted.value(read.value) : '', value)
        assert.include(yield* backend.names, 'NOTRECODE_TEST_ALIAS')

        const remove = backend.remove
        if (remove === undefined) return yield* Effect.die('the keychain backend is writable')
        assert.isTrue(yield* remove('NOTRECODE_TEST_ALIAS'))
        assert.isTrue(Option.isNone(yield* backend.get('NOTRECODE_TEST_ALIAS')))
        assert.notInclude(yield* backend.names, 'NOTRECODE_TEST_ALIAS')
        // Deleting again is not an error: the item is already gone.
        assert.isFalse(yield* remove('NOTRECODE_TEST_ALIAS'))
      }).pipe(Effect.ensuring(cleanup))
    }),
  )

  live('never puts the value in the child process argv', () =>
    Effect.gen(function* () {
      const { namespace, store, cleanup } = yield* session
      yield* Effect.gen(function* () {
        yield* store('NOTRECODE_TEST_ARGV', value)
        const argv = addArguments(namespace, 'NOTRECODE_TEST_ARGV')
        // `-w` last means `security` reads the value from stdin twice; `-w VALUE` would have put it in `ps`.
        assert.strictEqual(argv.at(-1), '-w')
        assert.notInclude(JSON.stringify(argv), value)
        // The service is namespaced, so a normal `maocode` item is never touched by this test.
        assert.include(argv, namespace)
        // The label names the alias only.
        assert.include(argv, 'NOTRECODE_TEST_ARGV')
      }).pipe(Effect.ensuring(cleanup))
    }),
  )
})
