import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Option, Redacted, Ref, type Scope } from 'effect'
import { keychainBackend } from '../src/keychain.ts'

/**
 * The macOS keychain, live: the SEC1 / V359 row of the verification ledger, which no CI runner covers because the macOS
 * runners are GitHub's and none of them unlocks a login keychain. Opt-in (`NOTRECODE_VERIFY_KEYCHAIN=1`), because this
 * writes real items to this person's keychain: two uniquely named, disposable ones under a `maocode-verify-<hex>`
 * service, which the finalizer deletes whatever happened. The fixture test (`keychain.test.ts`) runs the same store
 * under `NOTRECODE_TEST_KEYCHAIN=1`; this one proves the store's promise that an item is read, and removed, alone.
 */
const optedIn = globalThis.process.env['NOTRECODE_VERIFY_KEYCHAIN'] === '1'
const absent =
  globalThis.process.platform === 'darwin'
    ? optedIn
      ? false
      : 'this test writes real keychain items: set NOTRECODE_VERIFY_KEYCHAIN=1 on an unlocked Mac to run it'
    : 'the macOS keychain exists only on darwin'

/** The values the round trip stores: no output, error or argv of this run may contain either. */
const value = 'sk-keychain-live-never-printed'
const siblingValue = 'sk-keychain-live-sibling-never-printed'

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>) =>
  // 20 s: four `security` spawns, each bounded at ten seconds by the store itself.
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), 20_000)

describe.skipIf(absent)('the macOS keychain, live', () => {
  live('writes two disposable items, resolves each one alone, removes them and reads no other item', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      // A scratch home for the names index only: the items themselves live in the login keychain.
      const home = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-keychain-live-' })
      // `verify`, not `test`: this run proves the store. The hex suffix is this run's, so neither the service nor an
      // alias can match an item an earlier run left behind, nor one this person ever stored.
      const unique = globalThis.crypto.randomUUID().replaceAll('-', '').slice(0, 12)
      const namespace = `maocode-verify-${unique}`
      const alias = `L17_${unique}`
      const sibling = `L17_${unique}_sibling`
      const backend = yield* keychainBackend({ home, namespace })
      const set = backend.set
      const remove = backend.remove
      if (set === undefined || remove === undefined) return yield* Effect.die('the keychain backend is writable')
      // Every alias this run introduced, so a failure halfway still deletes what it wrote. Not a scope finalizer:
      // deleting spawns `security`, and a scope that is closing refuses new child processes.
      const written = yield* Ref.make<ReadonlyArray<string>>([])
      const store = (name: string, secret: string) =>
        Effect.gen(function* () {
          yield* Ref.update(written, names => [...names, name])
          return yield* set({ alias: name, value: Redacted.make(secret) })
        })
      const cleanup = Ref.get(written).pipe(Effect.flatMap(names => Effect.forEach(names, name => Effect.ignore(remove(name)), { concurrency: 1 })))

      yield* Effect.gen(function* () {
        const probe = yield* backend.probe
        assert.strictEqual(probe.state, 'ready', `the login keychain is unlocked on this machine: ${String(probe.next)}`)
        assert.include(probe.location, namespace)

        // Nothing is under this service yet: the run starts from, and returns to, no item at all.
        assert.deepEqual(yield* backend.names, [], 'a fresh service holds no item before this run writes one')

        const first = yield* store(alias, value)
        const second = yield* store(sibling, siblingValue)
        assert.notInclude(first.location, value, 'the value never reaches the location this store reports')
        assert.notInclude(second.location, siblingValue, 'the value never reaches the location this store reports')
        assert.deepEqual([...(yield* backend.names)].toSorted(), [alias, sibling].toSorted())

        // Resolving one alias answers that item's own value, never a sibling's: one item is read, not the service.
        const read = yield* backend.get(alias)
        assert.isTrue(Option.isSome(read), `${alias} is in the keychain after the write`)
        assert.strictEqual(Option.isSome(read) ? Redacted.value(read.value) : '', value)
        const readSibling = yield* backend.get(sibling)
        assert.strictEqual(Option.isSome(readSibling) ? Redacted.value(readSibling.value) : '', siblingValue)

        // Removing one item leaves the other alone, readable and still listed.
        assert.isTrue(yield* remove(alias))
        assert.isTrue(Option.isNone(yield* backend.get(alias)))
        assert.deepEqual(yield* backend.names, [sibling])
        const afterRemoval = yield* backend.get(sibling)
        assert.strictEqual(Option.isSome(afterRemoval) ? Redacted.value(afterRemoval.value) : '', siblingValue)

        assert.isTrue(yield* remove(sibling))
        assert.isTrue(Option.isNone(yield* backend.get(sibling)))
        // Deleting again is not an error: the item is already gone.
        assert.isFalse(yield* remove(sibling))
        assert.deepEqual(yield* backend.names, [], 'this run leaves no item and no alias behind')
      }).pipe(Effect.ensuring(cleanup))
    }),
  )
})
