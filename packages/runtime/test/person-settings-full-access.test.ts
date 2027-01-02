import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { CurrentInvocation, withInvocation } from '@notrecode/kernel/invocation'
import { makeKernel } from '@notrecode/kernel/kernel'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { agent, human } from '@notrecode/kernel-test/invocation'
import { type NotificationEvent, notifyPublish } from '@notrecode/runtime-contracts/notifications'
import { personGateFullAccess } from '@notrecode/runtime-contracts/person-only'
import type { ConfigTarget, JsonObject } from '@notrecode/runtime-contracts/services'
import { Effect, Ref } from 'effect'
import { ConfigStores } from '../src/config-store.ts'
import { PersonSettings } from '../src/person-settings.ts'

/** Like Browser use: which program runs opens to full access, where an agent reaches the signed-in Chrome does not. */
const catalog = [{ id: 'browse', personSettings: ['command', 'sites'], personStays: { sites: 'leaves-machine' as const } }]
const target: ConfigTarget = { scope: 'installation' }
const settings = (config: JsonObject): JsonObject => ({ plugins: { builtin: { browse: { config } } } })

const ownersAgent = agent('agent:default', { onBehalfOf: human('local').participant, scope: { thread: 'T1' }, correlationId: 'set' })

/** An installation whose approval plugin answers `fullAccess` for every agent, and keeps each notice to the owner. */
const installation = (fullAccess: boolean, notices: Ref.Ref<ReadonlyArray<NotificationEvent>>) =>
  definePlugin({
    id: 'stand-in',
    version: '1.0.0',
    operations: [personGateFullAccess, notifyPublish],
    setup: Effect.succeed([
      contribute(personGateFullAccess).impl({
        name: 'fixed',
        run: () => Effect.map(CurrentInvocation, ({ participant }) => fullAccess && participant.kind === 'agent'),
      }),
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

const world = Effect.fn('full access world')(function* (fullAccess: boolean) {
  const notices = yield* Ref.make<ReadonlyArray<NotificationEvent>>([])
  const kernel = yield* makeKernel([installation(fullAccess, notices)])
  const plain = yield* ConfigStores.memory()
  const store = PersonSettings.guarded({ store: plain, catalog, running: Effect.succeed({ plugins: { builtin: {} } }), project: null, requested: undefined })
  const asAgent = <A, E>(effect: Effect.Effect<A, E>) => effect.pipe(withInvocation(ownersAgent), Effect.provideService(Kernel, kernel))

  return { notices, plain, store, asAgent }
})

describe('a setting only a person changes, and the owner’s agent in full access', () => {
  it.effect('changes one that does not stay a person’s, and the owner is told once it is written', () =>
    Effect.gen(function* () {
      const { notices, plain, store, asAgent } = yield* world(true)
      yield* asAgent(store.write(target, settings({ command: '/opt/browse' })))

      assert.deepStrictEqual(yield* plain.read(target).pipe(Effect.map(document => document._tag === 'Some')), true)
      const told = yield* Ref.get(notices)
      assert.lengthOf(told, 1)
      assert.include(told[0]?.body ?? '', 'change browse.command')
      assert.isUndefined(yield* asAgent(PersonSettings.refusal('browse.command', undefined, PersonSettings.stays(catalog, 'browse.command'))))
    }),
  )

  it.effect('is refused one that stays a person’s, also inside a write that changes an open one first, and nothing is told', () =>
    Effect.gen(function* () {
      const { notices, plain, store, asAgent } = yield* world(true)
      const refused = yield* asAgent(Effect.flip(store.write(target, settings({ command: '/opt/browse', sites: ['example.com'] }))))

      assert.include(refused.message, 'cannot change browse.sites')
      assert.include(refused.hint, 'also in full access')
      assert.isTrue((yield* plain.read(target))._tag === 'None', 'nothing is written')
      assert.lengthOf(yield* Ref.get(notices), 0)
    }),
  )

  it.effect('outside full access, an agent is refused every one of them, as before', () =>
    Effect.gen(function* () {
      const { notices, store, asAgent } = yield* world(false)
      const refused = yield* asAgent(Effect.flip(store.write(target, settings({ command: '/opt/browse' }))))

      assert.include(refused.message, 'cannot change browse.command')
      assert.notInclude(refused.hint, 'also in full access')
      assert.lengthOf(yield* Ref.get(notices), 0)
    }),
  )
})
