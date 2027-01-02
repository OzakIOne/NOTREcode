import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { withInvocation } from '@notrecode/kernel/invocation'
import { type Kernel, Kernel as KernelService } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { human } from '@notrecode/kernel-test/invocation'
import { notificationsPreferences } from '@notrecode/notification-routing/contracts'
import {
  NotificationKinds,
  notifyPublish,
  notifyResolve,
  notifyRoute,
  type PublishReceipt,
  type RouteRequest,
} from '@notrecode/runtime-contracts/notifications'
import { Effect, Layer, Ref, Schema } from 'effect'
import { builtin, local, type ProfileOptions } from '../src/index.ts'
import { environment, platform, scratch } from './harness.ts'

const NoConfig = Schema.Struct({})

const session = <A, E>(options: { readonly home: string; readonly profile: ProfileOptions; readonly use: Effect.Effect<A, E, Kernel> }) =>
  options.use.pipe(Effect.provide(local(options.profile).pipe(Layer.provide(environment({ NOTRECODE_HOME: options.home })))))

const request = (audience: RouteRequest['audience']): RouteRequest => ({
  audience,
  kind: 'threads.mention',
  severity: 'blocking',
  subject: { kind: 'thread', id: 't1' },
})

/** The local participant: what every `notre` process calls itself, and the installation owner membership reports. */
const asLocal = withInvocation(human('local', { correlationId: 'notify-routing' }))

const fixtureKind = NotificationKinds.define({
  id: 'fixture.ready',
  title: 'A test notification',
  version: 1,
  producer: 'fixture',
  severity: 'ready',
  payload: Schema.String,
})

const publish = (audience: RouteRequest['audience'], eventId = 'one') =>
  NotificationKinds.publish({
    kind: fixtureKind,
    payload: 'ready',
    audience,
    eventId,
    subject: { kind: 'fixture', id: 'ask' },
    title: 'Ready',
    occurredAt: 1,
  })

/** A receiver an operator could drop in instead of the center: it records the neutral event and nothing else. */
const replacementReceiver = (seen: Ref.Ref<ReadonlyArray<string>>) =>
  builtin({
    id: 'fixture-receiver',
    description: 'fixture: a notification receiver that records the events it accepts',
    enabledByDefault: false,
    config: NoConfig,
    plugins: () => [
      definePlugin({
        id: 'fixture-receiver',
        version: '1.0.0',
        operations: [notifyPublish, notifyResolve],
        setup: Effect.succeed([
          contribute(notifyPublish).impl({
            name: 'fixture',
            run: event =>
              Effect.gen(function* () {
                yield* Ref.update(seen, events => [...events, `${event.producer}/${event.kind}:${event.eventId}`])

                return { _tag: 'Accepted' } satisfies PublishReceipt
              }),
          }),
          contribute(notifyResolve).impl({ name: 'fixture', run: () => Effect.succeed({ _tag: 'Accepted' } satisfies PublishReceipt) }),
        ]),
      }),
    ],
  })

describe('the notification router is composed like any other built-in', () => {
  it.live('its operations load and a route resolves through membership, so an Owner audience reaches the installation owner', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* session({
        home: dirs.home,
        profile: { project: dirs.project, pluginLoad: 'off' },
        use: Effect.gen(function* () {
          const kernel = yield* KernelService
          const routed = yield* kernel.invoke(notifyRoute, request({ _tag: 'Owner' })).pipe(asLocal)
          assert.strictEqual(routed._tag, 'Routed')
          if (routed._tag !== 'Routed') return
          assert.deepStrictEqual(
            routed.recipients.map(recipient => recipient.participant.id),
            ['local'],
            'membership named the installation owner; before this composition the audience was Unsupported',
          )
          assert.deepStrictEqual(routed.recipients[0]?.channels, [{ channel: 'in-app', decision: 'deliver', reason: 'default' }])
        }),
      })
    }).pipe(Effect.provide(platform)),
  )

  it.live('routing needs no center: with the inbox built-in off, a route still resolves and a publish is an honest NoAdapter', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      // The center is the plugin this case leaves out: the installation switches it off.
      yield* dirs.writeJson(dirs.installationFile, { plugins: { builtin: { inbox: { enabled: false } } } })
      yield* session({
        home: dirs.home,
        profile: { project: dirs.project, pluginLoad: 'off' },
        use: Effect.gen(function* () {
          const kernel = yield* KernelService
          const routed = yield* kernel.invoke(notifyRoute, request({ _tag: 'Caller' })).pipe(asLocal)
          assert.strictEqual(routed._tag, 'Routed')
          assert.strictEqual((yield* publish({ _tag: 'Caller' }))._tag, 'NoAdapter', 'nothing stores the event, and nothing claims it did')
          // Settings lists every kind the producers declare, in words, with no center loaded to register them.
          const settings = yield* kernel.invoke(notificationsPreferences, {}).pipe(asLocal)
          assert.deepInclude(settings.kinds, { id: 'questions.asked', title: 'An agent asks you a question', severity: 'blocking' })
          assert.deepStrictEqual(settings.channels, ['in-app'])
        }),
      })
    }).pipe(Effect.provide(platform)),
  )

  it.live('the center is replaceable: another receiver accepts the same neutral event while the inbox built-in is off', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const seen = yield* Ref.make<ReadonlyArray<string>>([])
      yield* dirs.writeJson(dirs.installationFile, { plugins: { builtin: { 'fixture-receiver': { enabled: true }, inbox: { enabled: false } } } })
      yield* session({
        home: dirs.home,
        profile: {
          project: dirs.project,
          pluginLoad: 'off',
          builtins: distribution => [...distribution, replacementReceiver(seen)],
        },
        use: Effect.gen(function* () {
          assert.strictEqual((yield* publish({ _tag: 'Owner' }))._tag, 'Accepted')
          assert.deepStrictEqual(yield* Ref.get(seen), ['fixture/fixture.ready:one'])
        }),
      })
    }).pipe(Effect.provide(platform)),
  )

  it.live('an audience nobody decides is a typed refusal with a recovery path, never a broadcast', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* session({
        home: dirs.home,
        profile: { project: dirs.project, pluginLoad: 'off' },
        use: Effect.gen(function* () {
          const kernel = yield* KernelService
          const routed = yield* kernel.invoke(notifyRoute, request({ _tag: 'Team', team: 'notre://did:key:x/team/1' })).pipe(asLocal)
          assert.strictEqual(routed._tag, 'Unsupported')
          if (routed._tag !== 'Unsupported') return
          assert.strictEqual(routed.audience, 'Team')
          assert.include(routed.hint, 'notre plugins enable team', 'the runtime names the plugin that decides a Team audience')
          assert.isTrue((yield* Effect.option(kernel.operation('team.list')))._tag === 'None', 'the team plugin is off by default')
        }),
      })
    }).pipe(Effect.provide(platform)),
  )
})
