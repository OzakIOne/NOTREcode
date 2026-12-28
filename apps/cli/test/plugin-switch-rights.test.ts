import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { withConfigBuiltin } from '@notrecode/config/builtin'
import { type Invocation, type Participant, withInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { pluginManagerBuiltin } from '@notrecode/plugin-manager/builtin'
import { distributionBuiltins, local } from '@notrecode/runtime'
import { ConfigProvider, Effect, FileSystem, Layer, Path, Schema } from 'effect'

/**
 * On the built-ins of an installation: the plugins that decide who may do what and how everyone's turns run are
 * switched and configured by an admin, and so are the saved agents and sharing itself.
 */
const as = (participant: Participant): Invocation => ({ participant, scope: {}, correlationId: participant.id })
const person = (id: string): Participant => ({ id, kind: 'human' })
const agentOf = (owner: Participant): Participant => ({ id: 'agent:worker', kind: 'agent', onBehalfOf: owner })
const root = person('local')
const admin = person('dave')
const others = [person('alice'), person('bob'), person('erin'), person('guest:inv:1'), agentOf(person('alice'))]

const guarded = ['members', 'threads', 'agent-loop', 'agent-presets', 'budgets']
const admins = 'only an owner or admin'
const persons = 'Only a person changes'
const decodeTag = Schema.decodeUnknownEffect(Schema.Struct({ _tag: Schema.String, reason: Schema.optional(Schema.String) }))

const session = <A, E, R>(use: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const home = yield* fs.makeTempDirectoryScoped({ prefix: 'plugin-switch-rights-' })
    const file = path.join(home, 'config.json')
    // Nothing asks first here, so what refuses the change is the right alone.
    yield* fs.writeFileString(
      file,
      JSON.stringify({ approvals: { mode: 'full-access' }, plugins: { builtin: { members: { enabled: true }, budgets: { enabled: true } } } }),
    )
    const builtins = [...withConfigBuiltin([...(yield* distributionBuiltins())]), pluginManagerBuiltin]

    return yield* use.pipe(
      Effect.provide(
        local({ project: null, builtins: () => builtins, pluginLoad: 'off', eventsBackend: 'in-process' }).pipe(
          Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: { HOME: home, NOTRECODE_HOME: home } }))),
        ),
      ),
    )
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))

const calls = Effect.gen(function* () {
  const kernel = yield* Kernel
  const read = (who: Participant, operation: string, input: Schema.Json = {}) => kernel.invokeEncoded(operation, input).pipe(withInvocation(as(who)))
  /** `done`, or why not. */
  const answer = (who: Participant, operation: string, input: Schema.Json = {}) =>
    read(who, operation, input).pipe(
      Effect.as('done'),
      Effect.catch(error => Effect.map(Effect.orDie(decodeTag(error)), ({ _tag, reason }) => `${_tag}: ${reason ?? ''}`)),
    )

  return { read, answer }
})

const agent = { handle: 'worker', description: 'Paints the hall', instructions: 'Paint.' }
const changes: ReadonlyArray<readonly [string, Schema.Json]> = [
  ...guarded.flatMap((id): ReadonlyArray<readonly [string, Schema.Json]> => [
    ['plugins.disable', { id }],
    ['plugins.enable', { id }],
    ['plugins.configure', { id, config: {} }],
    ['plugins.update', { id }],
    ['plugins.remove', { id, confirm: true }],
  ]),
  ['plugins.update', {}],
  ['sharing.start', {}],
  ['sharing.stop', {}],
  ['agents.save', { agent, create: true }],
  ['agents.enable', { handle: 'worker', enabled: false }],
  ['agents.remove', { handle: 'worker', confirm: true }],
]

describe('the plugins that hold everyone’s rights and turns', () => {
  it.live(
    'are switched, configured, updated and removed by an admin, as saved agents and sharing are',
    () =>
      session(
        Effect.gen(function* () {
          const { read, answer } = yield* calls
          yield* read(root, 'orgs.create', { id: 'acme' })
          for (const [participant, role] of [
            ['alice', 'member'],
            ['bob', 'viewer'],
            ['dave', 'admin'],
          ] as const)
            yield* read(root, 'members.add', { org: 'acme', participant, role })
          const before = [yield* read(root, 'config.location'), yield* read(root, 'plugins.list')]
          for (const who of others)
            for (const [operation, input] of changes) {
              const refused = yield* answer(who, operation, input)
              // Some switches are a person's alone, which an agent may be told instead: guards have no order between them.
              if (who.kind === 'agent' && refused.includes(persons)) assert.match(refused, /^OperationDenied: /u)
              else assert.include(refused, admins, `${who.id} ${operation} ${JSON.stringify(input)}`)
            }
          assert.deepStrictEqual([yield* read(root, 'config.location'), yield* read(root, 'plugins.list')], before)

          // Another plugin is not this rule's business.
          assert.notInclude(yield* answer(person('alice'), 'plugins.disable', { id: 'inbox' }), admins)
          for (const who of [admin, root])
            for (const [operation, input] of [
              ['plugins.configure', { id: 'budgets', config: {} }],
              ['plugins.disable', { id: 'budgets' }],
              ['plugins.enable', { id: 'budgets' }],
            ] as const)
              assert.strictEqual(yield* answer(who, operation, input), 'done', `${who.id} ${operation}`)
          for (const [operation, input] of changes.slice(-5)) assert.notInclude(yield* answer(admin, operation, input), admins, operation)
        }),
      ),
    // Boots the whole plugin set once.
    60_000,
  )
})
