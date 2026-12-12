import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Kernel, withInvocation } from '@maocode/kernel'
import { builtinPlugins, local } from '@maocode/runtime'
import { messagesWatch, threadsCreate } from '@maocode/threads/contracts'
import { ConfigProvider, Context, Effect, Exit, FileSystem, Layer, Path } from 'effect'
import { membersAdd, membersList, membersRemove, orgsCreate } from '../src/contracts.ts'
import { alice, bob, open, root } from './harness.ts'

/** The built-ins membership needs; the rest would only slow two boots down. */
const builtins = builtinPlugins.filter(entry => ['threads', 'runs', 'members'].includes(entry.id))

/** A runtime on `home`, as `mao serve` and a CLI command each boot one: its own SQLite connection, kernel and bus subscriber. */
const runtimeOn = (home: string) =>
  Effect.gen(function* () {
    const environment = Layer.mergeAll(NodeServices.layer, ConfigProvider.layer(ConfigProvider.fromEnv({ env: { NOTRECODE_HOME: home } })))
    const context = yield* Layer.build(local({ project: null, pluginLoad: 'off', builtins }).pipe(Layer.provide(environment)))
    return Context.get(context, Kernel)
  })

/** One home with members on, `root` as the configured participant and the SQLite event bus, so changes cross runtimes. */
const twoRuntimes = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const home = path.join(yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-members-' }), 'home')
  yield* fs.makeDirectory(home, { recursive: true })
  yield* fs.writeFileString(
    path.join(home, 'config.json'),
    JSON.stringify({
      participant: { id: 'root', kind: 'human' },
      plugins: { builtin: { members: { enabled: true } } },
      events: { backend: 'sqlite', pollIntervalMs: 10 },
    }),
  )
  return [yield* runtimeOn(home), yield* runtimeOn(home)] as const
})

const orgs = ['o1', 'o2', 'o3', 'o4', 'o5', 'o6', 'o7', 'o8']

describe('members across runtimes on one home', () => {
  // Two runtimes boot on one home (migrations, every built-in): well above the 2 s default.
  it.live(
    'two runtimes removing the two last owners at once leave exactly one: the check is the write',
    () =>
      Effect.gen(function* () {
        const [a, b] = yield* twoRuntimes
        yield* Effect.forEach(orgs, org =>
          Effect.gen(function* () {
            yield* a.invoke(orgsCreate, { id: org }).pipe(withInvocation(root))
            yield* a.invoke(membersAdd, { org, participant: 'alice', role: 'owner' }).pipe(withInvocation(root))
            yield* a.invoke(membersAdd, { org, participant: 'bob', role: 'owner' }).pipe(withInvocation(root))
            yield* a.invoke(membersRemove, { org, participant: 'root', confirm: true }).pipe(withInvocation(root))
          }),
        )
        const outcomes = yield* Effect.forEach(
          orgs,
          org =>
            Effect.all(
              [
                Effect.exit(a.invoke(membersRemove, { org, participant: 'alice', confirm: true }).pipe(withInvocation(root))),
                Effect.exit(b.invoke(membersRemove, { org, participant: 'bob', confirm: true }).pipe(withInvocation(root))),
              ],
              { concurrency: 'unbounded' },
            ),
          { concurrency: 'unbounded' },
        )
        for (const [index, pair] of outcomes.entries()) {
          const org = orgs[index] ?? ''
          const owners = (yield* a.invoke(membersList, { org }).pipe(withInvocation(root))).filter(row => row.role === 'owner')
          assert.lengthOf(owners, 1, `${org} keeps exactly one owner`)
          assert.strictEqual(pair.filter(Exit.isSuccess).length, 1, `${org}: one removal wins`)
          const refused = pair.find(Exit.isFailure)
          assert.include(JSON.stringify(refused?.cause), 'last-owner', `${org}: the other is refused as the sole owner`)
        }
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  )

  it.live(
    'removing a member in one runtime ends their live subscription served by the other',
    () =>
      Effect.gen(function* () {
        const [a, b] = yield* twoRuntimes
        yield* a.invoke(orgsCreate, { id: 'acme' }).pipe(withInvocation(root))
        yield* a.invoke(membersAdd, { org: 'acme', participant: 'alice', role: 'member' }).pipe(withInvocation(root))
        yield* a.invoke(membersAdd, { org: 'acme', participant: 'bob', role: 'member' }).pipe(withInvocation(root))
        const thread = yield* a.invoke(threadsCreate, { title: 'Release' }).pipe(withInvocation(alice))
        const watch = yield* open(b.stream(messagesWatch, { thread: thread.id }), bob)
        assert.strictEqual((yield* watch.take)._tag, 'Snapshot')
        yield* a.invoke(membersRemove, { org: 'acme', participant: 'bob', confirm: true }).pipe(withInvocation(root))
        const ended = yield* Effect.exit(watch.take)
        assert.isTrue(Exit.isFailure(ended))
        assert.include(JSON.stringify(ended), 'bob is not a member of organization acme')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  )
})
