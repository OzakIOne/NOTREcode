import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { CurrentInvocation, withInvocation } from '@notrecode/kernel/invocation'
import { makeKernel } from '@notrecode/kernel/kernel'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { agent, human } from '@notrecode/kernel-test/invocation'
import { type NotificationEvent, notifyPublish } from '@notrecode/runtime-contracts/notifications'
import { personGateFullAccess } from '@notrecode/runtime-contracts/person-only'
import type { ConfigStoreFailure, ConfigStoreShape, ConfigTarget, JsonObject } from '@notrecode/runtime-contracts/services'
import { Effect, Ref } from 'effect'
import { ConfigStores } from '../src/config-store.ts'
import { PersonSettings } from '../src/person-settings.ts'

/**
 * Settings that stay a person's also in full access, reached through a profile instead of one by one: `members`
 * (the built-in `team` profile turns it on) lets other people in, a budget spends money; `plain` touches neither.
 */
const catalog = [
  { id: 'members', personSettings: ['enabled'], personStays: { enabled: 'another-person' as const } },
  { id: 'budgets', personSettings: ['limits'], personStays: { limits: 'money' as const } },
]
const installation: ConfigTarget = { scope: 'installation' }
const profileAt = (name: string): ConfigTarget => ({ scope: 'profile', name, project: null })
const profile = (name: string, rest: JsonObject = {}): JsonObject => ({ format: 'notrecode.profile', version: 1, name, ...rest })
const budget: JsonObject = { plugins: { builtin: { budgets: { config: { limits: { daily: 50 } } } } } }
const harmless: JsonObject = { plugins: { builtin: { tracing: { enabled: true } } } }

/** A budget in `tight`, a plugin nobody marked in `plain`, and `mine`, which builds on nothing yet. */
const seeded: ReadonlyArray<readonly [ConfigTarget, JsonObject]> = [
  [profileAt('tight'), profile('tight', { config: budget })],
  [profileAt('plain'), profile('plain', { config: harmless })],
  [profileAt('mine'), profile('mine', { use: [] })],
]

/**
 * Projects a person trusted: this process runs in `/work/here`; `/work/other` keeps profiles when a test puts some
 * there, `/work/gone` has no folder.
 */
const trusted = ['/work/here', '/work/other', '/work/gone']
const keptIn = (name: string, rest: JsonObject): readonly [ConfigTarget, JsonObject] => [
  { scope: 'profile', name, project: '/work/other' },
  profile(name, rest),
]

const ownersAgent = agent('agent:default', { onBehalfOf: human('local').participant, scope: { thread: 'T1' }, correlationId: 'set' })
const owner = human('local')

const gate = (notices: Ref.Ref<ReadonlyArray<NotificationEvent>>) =>
  definePlugin({
    id: 'stand-in',
    version: '1.0.0',
    operations: [personGateFullAccess, notifyPublish],
    setup: Effect.succeed([
      contribute(personGateFullAccess).impl({ name: 'fixed', run: () => Effect.map(CurrentInvocation, ({ participant }) => participant.kind === 'agent') }),
      contribute(notifyPublish).impl({
        name: 'keep',
        run: event =>
          Effect.as(
            Ref.update(notices, kept => [...kept, event]),
            { _tag: 'Accepted' as const },
          ),
      }),
    ]),
  })

/** The owner's agent in full access, or the owner, writing through the guarded store over `initial`. */
const world = Effect.fn('profiles world')(function* (
  initial: ReadonlyArray<readonly [ConfigTarget, JsonObject]>,
  projects: Effect.Effect<ReadonlyArray<string> | undefined> = Effect.succeed(trusted),
) {
  const notices = yield* Ref.make<ReadonlyArray<NotificationEvent>>([])
  const kernel = yield* makeKernel([gate(notices)])
  const plain = yield* ConfigStores.memory([...seeded, ...initial])
  const store = PersonSettings.guarded({
    store: plain,
    catalog,
    running: Effect.succeed({ plugins: { builtin: {} } }),
    project: '/work/here',
    requested: undefined,
    projects,
  })
  const as =
    (who: Parameters<typeof withInvocation>[0]) =>
    <A, E>(effect: Effect.Effect<A, E>) =>
      effect.pipe(withInvocation(who), Effect.provideService(Kernel, kernel))

  return { notices, plain, store, asAgent: as(ownersAgent), asOwner: as(owner) }
})

const refusedNaming = Effect.fn('refused naming')(function* (
  attempt: (store: ConfigStoreShape) => Effect.Effect<void, ConfigStoreFailure>,
  initial: ReadonlyArray<readonly [ConfigTarget, JsonObject]>,
  key: string,
  projects?: Effect.Effect<ReadonlyArray<string> | undefined>,
) {
  const { notices, store, asAgent, asOwner } = yield* world(initial, projects)
  const refused = yield* asAgent(Effect.flip(attempt(store)))

  assert.include(refused.message, `cannot change ${key}`)
  assert.lengthOf(yield* Ref.get(notices), 0, 'nothing is told')
  yield* asOwner(attempt(store))
})

const passesTellingOnce = Effect.fn('passes telling once')(function* (
  attempt: (store: ConfigStoreShape) => Effect.Effect<void, ConfigStoreFailure>,
  initial: ReadonlyArray<readonly [ConfigTarget, JsonObject]>,
) {
  const { notices, store, asAgent } = yield* world(initial)
  yield* asAgent(attempt(store))

  assert.lengthOf(yield* Ref.get(notices), 1)
})

const chosen = (name: string): ReadonlyArray<readonly [ConfigTarget, JsonObject]> => [[installation, { profile: { default: name } }]]

describe('the owner’s agent in full access and the settings a profile brings', () => {
  it.effect('choosing the team profile is refused, naming the members setting; choosing a harmless one passes and tells once', () =>
    Effect.gen(function* () {
      yield* refusedNaming(store => store.write(installation, { profile: { default: 'team' } }), [], 'members.enabled')
      yield* passesTellingOnce(store => store.write(installation, { profile: { default: 'plain' } }), [])
    }),
  )

  it.effect('clearing or swapping a chosen profile that holds a budget is refused; a harmless one passes and tells once', () =>
    Effect.gen(function* () {
      yield* refusedNaming(store => store.write(installation, {}), chosen('tight'), 'budgets.limits')
      yield* refusedNaming(store => store.write(installation, { profile: { default: 'mine' } }), chosen('tight'), 'budgets.limits')
      yield* passesTellingOnce(store => store.write(installation, {}), chosen('mine'))
    }),
  )

  it.effect('adding such a profile to the use or extends of an existing profile is refused; a harmless one passes and tells once', () =>
    Effect.gen(function* () {
      yield* refusedNaming(store => store.write(profileAt('mine'), profile('mine', { use: ['team'] })), chosen('mine'), 'members.enabled')
      yield* refusedNaming(store => store.write(profileAt('mine'), profile('mine', { extends: 'tight' })), chosen('mine'), 'budgets.limits')
      yield* passesTellingOnce(store => store.write(profileAt('mine'), profile('mine', { use: ['mine-too'] })), [[profileAt('mine-too'), profile('mine-too')]])
    }),
  )

  it.effect('removing a file that holds a budget is refused; a harmless file passes and tells once', () =>
    Effect.gen(function* () {
      yield* refusedNaming(store => store.remove(installation), [[installation, budget]], 'budgets.limits')
      yield* refusedNaming(store => store.remove(profileAt('tight')), chosen('tight'), 'budgets.limits')
      yield* passesTellingOnce(store => store.remove(installation), [[installation, { theme: 'dark' }]])
    }),
  )

  it.effect('choosing for another project reads the profile kept in that project’s folder', () =>
    Effect.gen(function* () {
      const elsewhere: ConfigTarget = { scope: 'profile', name: 'far', project: '/work/other' }
      const kept: ReadonlyArray<readonly [ConfigTarget, JsonObject]> = [[elsewhere, profile('far', { config: budget })]]
      yield* refusedNaming(store => store.write(installation, { profile: { projects: { '/work/other': 'far' } } }), kept, 'budgets.limits')
    }),
  )

  it.effect('a choice for the whole installation is judged as each trusted project resolves it', () =>
    Effect.gen(function* () {
      yield* refusedNaming(store => store.write(installation, { profile: { default: 'shared' } }), [keptIn('shared', { config: budget })], 'budgets.limits')
    }),
  )

  it.effect('a home profile of the same name applies over the project’s copy, whose settings still count', () =>
    Effect.gen(function* () {
      const both = [keptIn('shared', { config: budget }), [profileAt('shared'), profile('shared', { config: harmless })] as const]
      yield* refusedNaming(store => store.write(installation, { profile: { default: 'shared' } }), both, 'budgets.limits')
    }),
  )

  it.effect('what a home profile builds on is judged as each trusted project resolves it', () =>
    Effect.gen(function* () {
      yield* refusedNaming(
        store => store.write(profileAt('mine'), profile('mine', { use: ['base'] })),
        [keptIn('base', { config: budget }), [{ scope: 'profile', name: 'base', project: '/work/here' }, profile('base')]],
        'budgets.limits',
      )
    }),
  )

  it.effect('a trusted project whose folder is gone does not block a choice', () =>
    Effect.gen(function* () {
      yield* passesTellingOnce(store => store.write(installation, { profile: { default: 'plain' } }), [])
    }),
  )

  it.effect('when every project is trusted, a choice for the whole installation is judged in each project this installation knows', () =>
    Effect.gen(function* () {
      const everyKnown = PersonSettings.trustedProjects({
        granted: Effect.succeed([]),
        everyProject: Effect.succeed(true),
        known: Effect.succeed(['/work/other']),
      })
      yield* refusedNaming(
        store => store.write(installation, { profile: { default: 'shared' } }),
        [keptIn('shared', { config: budget })],
        'budgets.limits',
        everyKnown,
      )
    }),
  )

  it.effect('when every project is trusted and the known projects cannot be read, a choice for the whole installation is refused', () =>
    Effect.gen(function* () {
      const unknown = PersonSettings.trustedProjects({ granted: Effect.succeed([]), everyProject: Effect.succeed(true), known: Effect.succeed(undefined) })
      const { notices, store, asAgent, asOwner } = yield* world([], unknown)
      const refused = yield* asAgent(Effect.flip(store.write(installation, { profile: { default: 'plain' } })))

      assert.include(refused.message, 'cannot be read')
      assert.lengthOf(yield* Ref.get(notices), 0, 'nothing is told')
      yield* asOwner(store.write(installation, { profile: { default: 'plain' } }))
    }),
  )

  it.effect('the projects this installation knows are read only when every project is trusted', () =>
    Effect.gen(function* () {
      const known = Effect.die('the known projects were read')
      const granted = yield* PersonSettings.trustedProjects({ granted: Effect.succeed(['/work/here']), everyProject: Effect.succeed(false), known })

      assert.deepStrictEqual(granted, ['/work/here'])
    }),
  )

  it.effect('a profile that cannot be read is refused even in full access', () =>
    Effect.gen(function* () {
      const { store, asAgent } = yield* world([[profileAt('broken'), profile('broken', { version: 9 })]])
      const refused = yield* asAgent(Effect.flip(store.write(installation, { profile: { default: 'broken' } })))

      assert.include(refused.message, 'cannot be read')
    }),
  )
})
