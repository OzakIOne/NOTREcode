import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { type MentionObserver, NotificationInstallation } from '@notrecode/runtime-contracts/notifications'
import { Effect, Schema } from 'effect'
import { builtin } from '../src/builtin.ts'
import { type BuiltinPlugin, distributionBuiltins } from '../src/builtins.ts'
import { mergeConfig } from '../src/config.ts'
import { notificationInstallationLayer } from '../src/notification-installation.ts'

/**
 * The inbox reads the writers whose `@name` mentions reach a person from the entries that declare one: the runtime names
 * no writer itself, and an entry that is off is never imported (M55: a solo boot evaluates no comments code).
 */

const configWith = (builtin: Readonly<Record<string, { readonly enabled: boolean }>>) =>
  mergeConfig({
    home: '/home',
    project: null,
    installation: { plugins: { builtin } },
    projectFile: {},
    homeSettings: new Map(),
    join: (...segments) => segments.join('/'),
    resolve: (base, target) => `${base}/${target}`,
  })

const writer = (): MentionObserver => () => {
  throw new Error('no case here observes a write')
}

const entry = (id: string, mentionWriter?: () => Promise<MentionObserver>) =>
  builtin({
    id,
    description: `fixture: ${id}`,
    enabledByDefault: true,
    config: Schema.Struct({}),
    plugins: () => [],
    ...(mentionWriter === undefined ? {} : { mentionWriter }),
  })

const observers = (options: {
  readonly catalog: ReadonlyArray<BuiltinPlugin>
  readonly distribution?: ReadonlyArray<BuiltinPlugin>
  readonly switches?: Readonly<Record<string, { readonly enabled: boolean }>>
}) =>
  NotificationInstallation.pipe(
    Effect.flatMap(installation => installation.mentionObservers),
    Effect.provide(
      notificationInstallationLayer({
        currentConfig: Effect.succeed(configWith(options.switches ?? {})),
        catalog: options.catalog,
        ...(options.distribution === undefined ? {} : { distribution: options.distribution }),
      }),
    ),
  )

describe('mention writers', () => {
  it.effect('an enabled entry hands the inbox its writer, and one that is off is never imported', () =>
    Effect.gen(function* () {
      const notes = writer()
      const catalog = [entry('notes', async () => notes), entry('off', () => Promise.reject(new Error('imported while off'))), entry('silent')]
      assert.deepStrictEqual(yield* observers({ catalog, switches: { off: { enabled: false } } }), [notes])
    }),
  )

  it.effect('an entry a host replaces keeps the shipped writer, unless it declares its own', () =>
    Effect.gen(function* () {
      const [shipped, own] = [writer(), writer()]
      const distribution = [entry('notes', async () => shipped)]
      assert.deepStrictEqual(yield* observers({ catalog: [entry('notes')], distribution }), [shipped])
      assert.deepStrictEqual(yield* observers({ catalog: [entry('notes', async () => own)], distribution }), [own])
    }),
  )

  it.layer(NodeServices.layer)(it => {
    it.effect('the shipped comments entry declares the writer of a comment’s mentions', () =>
      Effect.gen(function* () {
        const declaring = (yield* distributionBuiltins()).filter(each => each.mentionWriter !== undefined)
        assert.deepStrictEqual(
          declaring.map(each => each.id),
          ['comments'],
        )
        assert.isFunction(yield* Effect.promise(async () => await declaring[0]?.mentionWriter?.()))
      }),
    )
  })
})
