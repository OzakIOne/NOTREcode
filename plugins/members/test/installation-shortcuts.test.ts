import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { withConfigBuiltin } from '@notrecode/config/builtin'
import { type Invocation, withInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { human } from '@notrecode/kernel-test/invocation'
import { pluginManagerBuiltin } from '@notrecode/plugin-manager/builtin'
import { membersAdd, orgsCreate } from '@notrecode/members/contracts'
import { local } from '@notrecode/runtime'
import { ConfigProvider, Effect, FileSystem, Layer, Path, Schema } from 'effect'

/**
 * Shortcuts of the installation are set by an owner or admin: the list holds for everyone who uses the installation, so a
 * member, a viewer and a guest are refused on every way in — `shortcuts.set`, `shortcuts.remove`, `config.set`,
 * `config.unset` and `plugins.configure` — and an admin and the owner pass, with the list never changed by a refusal.
 *
 * alice is a member of the organization, bob a viewer, dave an admin, the owner is root, and a guest was invited into
 * alice's thread.
 */
const root = human('local')
const alice = human('alice')
const bob = human('bob')
const dave = human('dave')
const guest = human('guest:inv_a:1')

const binding = (id: string, key: string): Schema.Json => ({
  id,
  keys: [key],
  steps: [{ _tag: 'Command', command: 'page.thread.new' }],
  scope: { _tag: 'Anywhere' },
})
const seeded = binding('seeded', 'Mod+J')
const added = binding('added', 'Mod+Shift+J')
const bindings = 'shortcuts.bindings'

/** One running kernel on a scratch home, with the shortcuts plugin on: it ships off, so a scratch home turns it on. */
const boot = <A, E>(use: Effect.Effect<A, E, Kernel>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const home = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-shortcuts-rights-' })
    const config: Schema.Json = {
      // Who may change a setting is asked here, not whether a person must confirm it.
      approvals: { mode: 'full-access' },
      // `plugins.configure` is the plugin manager's, so this installation loads it: it is where the list is a plugin's own
      // settings, and the one way in the refusal texts name.
      plugins: { builtin: { members: { enabled: true }, 'plugin-manager': { enabled: true }, shortcuts: { enabled: true } } },
    }
    yield* fs.writeFileString(path.join(home, 'config.json'), JSON.stringify(config))
    return yield* use.pipe(
      Effect.scoped,
      Effect.provide(
        local({
          project: null,
          pluginLoad: 'off',
          // `plugins.configure` is the plugin manager's, and a host appends that built-in.
          builtins: distribution => [...withConfigBuiltin(distribution), pluginManagerBuiltin],
        }).pipe(Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: { HOME: home, NOTRECODE_HOME: home } }))), Layer.provide(NodeServices.layer)),
      ),
    )
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))

const Said = Schema.Struct({ _tag: Schema.String, reason: Schema.optionalKey(Schema.String), message: Schema.optionalKey(Schema.String) })
const Wrapped = Schema.Struct({ _tag: Schema.String, error: Schema.Unknown })

/**
 * What a refusal says, as a person reads it: the reason (a guard's words) or the message (the operation's own), through
 * the wrapper a boundary puts around an operation's typed failure, and always the tag.
 */
const wordsOf = (error: unknown, depth = 0): string => {
  const wrapped = Schema.decodeUnknownOption(Wrapped)(error)
  if (wrapped._tag === 'Some' && depth < 4) return `${wordsOf(wrapped.value.error, depth + 1)} ${wrapped.value._tag}`
  const said = Schema.decodeUnknownOption(Said)(error)
  if (said._tag === 'Some') return `${said.value.reason ?? said.value.message ?? ''} ${said.value._tag}`
  return String(error)
}

/** `done`, or what the refusal said. */
const calls = Effect.gen(function* () {
  const kernel = yield* Kernel
  const read = (who: Invocation, operation: string, input: Schema.Json = {}) => kernel.invokeEncoded(operation, input).pipe(withInvocation(who))
  const answer = (who: Invocation, operation: string, input: Schema.Json = {}) =>
    read(who, operation, input).pipe(Effect.match({ onSuccess: () => 'done', onFailure: wordsOf }))

  return { kernel, read, answer }
})

/** Every way into the installation's list that this installation carries, with the value each one writes. */
const writes: ReadonlyArray<readonly [string, Schema.Json]> = [
  ['shortcuts.set', { binding: added }],
  ['shortcuts.remove', { id: 'seeded' }],
  ['config.set', { key: bindings, value: [added] }],
  ['config.unset', { key: bindings }],
  // The plugin's own settings, which carry the list: the same refusal as the config plugin's two writes.
  ['plugins.configure', { id: 'shortcuts', config: { bindings: [added] }, scope: 'installation' }],
]

const scene = Effect.gen(function* () {
  const { kernel, read, answer } = yield* calls
  yield* kernel.invoke(orgsCreate, { id: 'acme' }).pipe(withInvocation(root))
  for (const [participant, role] of [
    ['alice', 'member'],
    ['bob', 'viewer'],
    ['dave', 'admin'],
  ] as const)
    yield* kernel.invoke(membersAdd, { org: 'acme', participant, role }).pipe(withInvocation(root))
  // One shortcut already there, so a refusal must leave a list that is not empty untouched.
  assert.strictEqual(yield* answer(root, 'config.set', { key: bindings, value: [seeded] }), 'done')

  return { kernel, read, answer }
})

const stored = (read: (who: Invocation, operation: string, input?: Schema.Json) => Effect.Effect<Schema.Json, unknown>) =>
  read(root, 'config.get', { key: bindings })

describe('shortcuts of the installation are set by an owner or admin', () => {
  it.live(
    'a member and a guest are refused on every way in, and the stored list is the same afterwards',
    () =>
      boot(
        Effect.gen(function* () {
          const { read, answer } = yield* scene
          const before = yield* stored(read)
          assert.include(JSON.stringify(before), 'seeded', 'the scratch home starts with one shortcut')

          for (const who of [alice, guest, bob]) {
            for (const [operation, input] of writes) {
              const refused = yield* answer(who, operation, input)
              assert.notStrictEqual(refused, 'done', `${who.participant.id} ${operation}`)
              // The reason or the tag, never an unrelated failure: the guard names who may set it.
              assert.match(refused, /owner or admin/u, `${who.participant.id} ${operation}: ${refused}`)
            }
            assert.deepStrictEqual(yield* stored(read), before, `${who.participant.id} changed the stored list`)
          }
        }),
      ),
    60_000,
  )

  it.live(
    'an admin and the owner set it through every way in',
    () =>
      boot(
        Effect.gen(function* () {
          const { read, answer } = yield* scene
          for (const who of [dave, root]) {
            assert.strictEqual(yield* answer(who, 'shortcuts.set', { binding: added }), 'done', `${who.participant.id} shortcuts.set`)
            assert.include(JSON.stringify(yield* stored(read)), 'added')
            assert.strictEqual(yield* answer(who, 'shortcuts.remove', { id: 'added' }), 'done', `${who.participant.id} shortcuts.remove`)
            assert.notInclude(JSON.stringify(yield* stored(read)), 'added')
            assert.strictEqual(yield* answer(who, 'config.set', { key: bindings, value: [seeded, added] }), 'done', `${who.participant.id} config.set`)
            assert.strictEqual(yield* answer(who, 'config.unset', { key: bindings }), 'done', `${who.participant.id} config.unset`)
            assert.strictEqual(
              yield* answer(who, 'plugins.configure', { id: 'shortcuts', config: { bindings: [seeded, added] }, scope: 'installation' }),
              'done',
              `${who.participant.id} plugins.configure`,
            )
            assert.include(JSON.stringify(yield* stored(read)), 'added', `${who.participant.id} plugins.configure wrote the list`)
            assert.deepStrictEqual(yield* answer(who, 'config.set', { key: bindings, value: [seeded] }), 'done')
          }
        }),
      ),
    60_000,
  )

  it.live(
    'is the person’s own as before while there is no organization',
    () =>
      boot(
        Effect.gen(function* () {
          const { read, answer } = yield* calls
          assert.strictEqual(yield* answer(alice, 'config.set', { key: bindings, value: [seeded] }), 'done')
          assert.strictEqual(yield* answer(alice, 'shortcuts.set', { binding: added }), 'done')
          assert.include(JSON.stringify(yield* stored(read)), 'added')
        }),
      ),
    60_000,
  )
})
