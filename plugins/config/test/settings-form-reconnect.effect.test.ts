// @vitest-environment happy-dom
import { BrowserHost } from '@effect/ui/html'
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { configGet, configSchema, type EffectiveSetting, type SettingInfo } from '@notrecode/config/contracts'
import { contribute } from '@notrecode/kernel/contribution'
import { CurrentInvocation } from '@notrecode/kernel/invocation'
import { makeKernel } from '@notrecode/kernel/kernel'
import { definePlugin } from '@notrecode/kernel/plugin'
import { human } from '@notrecode/kernel-test/invocation'
import type { ConnectionStatus } from '@notrecode/transport/client'
import { KernelClient } from '@notrecode/web-plugin/client'
import { Effect, Queue, Stream, SubscriptionRef } from 'effect'
import { appeared } from '@notrecode/web-testing/appeared'
import { Config, ConfigMessage, ConfigNoDeps, SetConfigValue } from '../src/ui/settings-form.ts'

const alice = human('alice')

const info = (name: string): SettingInfo => ({
  key: `demo.${name}`,
  plugin: 'demo',
  description: '',
  path: [name],
  scopes: ['installation'],
  saves: 'installation',
  apply: 'live',
  secret: false,
  hasDefault: true,
  default: '',
  env: null,
  jsonSchema: { type: 'string' },
})

const setting = (name: string, value: string): EffectiveSetting => ({
  key: `demo.${name}`,
  plugin: 'demo',
  source: 'installation',
  value,
  default: '',
  hasDefault: true,
  modified: true,
  layers: [],
  apply: 'live',
  scopes: ['installation'],
  secret: false,
  description: '',
  note: null,
})

const plugins = [{ id: 'demo', title: 'Demo', description: '', settings: [info('greeting'), info('name')] }]
const props = { plugin: 'demo', query: '', modifiedOnly: false }
const field = (name: string) => `#setting-demo-${name}`

describe('the settings page after a reconnect', () => {
  it.live('reads again under a person who is typing: the text, the field and the scroll position stay', () =>
    Effect.gen(function* () {
      const status = yield* SubscriptionRef.make<ConnectionStatus>('connected')
      const heard = yield* Queue.unbounded<ConnectionStatus>()
      let name = 'before'
      const kernel = yield* makeKernel([
        definePlugin({
          id: 'settings-fixture',
          version: '1.0.0',
          operations: [configSchema, configGet],
          setup: Effect.succeed([
            contribute(configSchema).impl({ name: 'impl', run: () => Effect.succeed({ plugins }) }),
            contribute(configGet).impl({
              name: 'impl',
              run: () => Effect.sync(() => ({ settings: [setting('greeting', 'hello'), setting('name', name)] })),
            }),
          ]),
        }),
      ])
      const client = KernelClient.of({
        participant: alice.participant,
        invoke: (operation, input) => kernel.invoke(operation, input).pipe(Effect.provideService(CurrentInvocation, alice)),
        invokeById: (operation, input) => kernel.invokeEncoded(operation, input).pipe(Effect.provideService(CurrentInvocation, alice)),
        stream: () => Stream.never,
        generations: Stream.empty,
        status: Stream.tap(SubscriptionRef.changes(status), now => Queue.offer(heard, now)),
        nextAttempt: Stream.empty,
        retryNow: Effect.void,
        protocol: Effect.succeed(2),
        backlog: Effect.succeed({ streams: 0, queued: 0 }),
      })
      const page = yield* Effect.acquireRelease(
        Effect.sync(() => document.body.appendChild(document.createElement('div'))),
        created => Effect.sync(() => created.remove()),
      )
      yield* BrowserHost.mountEffect(Config, props, page, { head: false }).pipe(Effect.provideService(KernelClient, client))
      const typed = yield* appeared(page, field('greeting'))
      if (!(typed instanceof HTMLInputElement)) return assert.fail('a text field')
      typed.focus()
      typed.value = 'half typ'
      typed.dispatchEvent(new Event('input', { bubbles: true }))
      page.scrollTop = 120

      yield* Queue.take(heard)
      yield* SubscriptionRef.set(status, 'reconnecting')
      yield* Queue.take(heard)
      name = 'after'
      yield* SubscriptionRef.set(status, 'connected')

      const other = page.querySelector<HTMLInputElement>(field('name'))
      assert.strictEqual(other?.value, 'before')
      yield* Effect.callback<void>(resume => {
        const look = () => (page.querySelector<HTMLInputElement>(field('name'))?.value === 'after' ? resume(Effect.void) : requestAnimationFrame(look))
        look()
      })
      assert.strictEqual(page.querySelector(field('greeting')), typed, 'the same field')
      assert.strictEqual(typed.value, 'half typ')
      assert.strictEqual(document.activeElement, typed)
      assert.strictEqual(page.scrollTop, 120)
    }).pipe(Effect.scoped),
  )

  it.effect('keeps showing an edit whose save is still on its way when the read answers first', () =>
    Effect.gen(function* () {
      const read = (greeting: string) =>
        ConfigMessage.Loaded({
          plugins,
          slotItems: {},
          pluginNames: {},
          settings: [setting('greeting', greeting), setting('name', 'before')],
          themes: [],
        })
      const s = yield* HtmlScene.make(ConfigNoDeps, props)
      s.subscription('config:0', read('hello'))
        .change(Locator.attr('id', 'setting-demo-greeting'), 'good evening')
        .keepPending(SetConfigValue)
        .subscription('config:0', read('hello'))
        .expect(Locator.attr('id', 'setting-demo-greeting'))
        .toHaveValue('good evening')
      s.resolve(SetConfigValue, ConfigMessage.Saved({ key: 'demo.greeting', notice: 'Saved demo.greeting.' }))
        .subscription('config:1', read('good night'))
        .expect(Locator.attr('id', 'setting-demo-greeting'))
        .toHaveValue('good night')
    }),
  )
})
