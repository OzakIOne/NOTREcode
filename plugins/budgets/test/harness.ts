import * as NodeServices from '@effect/platform-node/NodeServices'
import { agentLoopPlugin } from '@maocode/agent-loop'
import { delegationPlugin } from '@maocode/delegation'
import { contribute, definePlugin } from '@maocode/kernel'
import { human } from '@maocode/kernel-test/invocation'
import { notifyPublish } from '@maocode/runtime-contracts/notifications'
import type { Kernel } from '@maocode/kernel'
import { modelsPlugin, scriptedModels, type ScriptedStep } from '@maocode/models'
import { builtin, builtinPlugins, local } from '@maocode/runtime'
import { triggersPlugin } from '@maocode/triggers'
import { ConfigProvider, Effect, FileSystem, Layer, Ref, Schema, type Scope } from 'effect'
import { budgetsPlugin, type BudgetsOptions } from '../src/index.ts'

const NoConfig = Schema.Struct({})

/** One micro-dollar per token in and out, so a spend reads as a token count. */
const fakePrice = { inputPerMillion: 1_000_000, outputPerMillion: 1_000_000 }

export const alice = human('alice', { correlationId: 'test' })

/** A receiver an installation could install instead of the center: it records each neutral event and accepts it. */
const captureReceiver = (seen: Ref.Ref<ReadonlyArray<string>>) =>
  definePlugin({
    id: 'budgets-capture',
    version: '1.0.0',
    operations: [notifyPublish],
    setup: Effect.succeed([
      contribute(notifyPublish).impl({
        name: 'capture',
        run: event =>
          Effect.gen(function* () {
            yield* Ref.update(seen, events => [
              ...events,
              `${event.producer}/${event.kind}:${event.audience._tag}:${event.audience._tag === 'Participant' ? event.audience.participant : ''}`,
            ])
            return { _tag: 'Accepted' } as const
          }),
      }),
    ]),
  })

export interface SessionOptions {
  readonly turns: ReadonlyArray<ScriptedStep>
  readonly budgets: BudgetsOptions
  readonly agents?: ReadonlyArray<{ readonly id: string; readonly systemPrompt: string; readonly tools: ReadonlyArray<string> }>
  /**
   * Where the neutral events budgets publishes are recorded, when given: the inbox built-in is left out of this session
   * and a capture receiver accepts `notify.publish` instead, so the writer is proven without a center.
   */
  readonly capture?: Ref.Ref<ReadonlyArray<string>>
}

/** The local runtime (SQLite, threads, runs, inbox, usage) with scripted models at a fake price, the agent loop, triggers, delegation and budgets. */
export const session = <A, E>(options: SessionOptions, use: Effect.Effect<A, E, Kernel | Scope.Scope>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const home = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-budgets-' })
    const extra = [
      builtin({
        id: 'models',
        description: 'Scripted models at a fake price.',
        enabledByDefault: true,
        config: NoConfig,
        plugins: () => [modelsPlugin(), scriptedModels({ price: fakePrice, turns: options.turns })],
      }),
      builtin({
        id: 'agent-loop',
        description: 'Native agent loop.',
        enabledByDefault: true,
        config: NoConfig,
        plugins: () => [agentLoopPlugin({ defaultModel: 'scripted/default', agents: options.agents ?? [{ id: 'worker', systemPrompt: 'WORKER', tools: [] }] })],
      }),
    ]
    const capture = options.capture
    const runtime = local({
      project: null,
      pluginLoad: 'off',
      builtins: [
        ...builtinPlugins.filter(entry => entry.id !== 'triggers' && entry.id !== 'delegation' && (capture === undefined || entry.id !== 'inbox')),
        ...extra,
      ],
      plugins: [
        triggersPlugin({ reconcileInterval: '50 millis', restartDelay: '50 millis' }),
        delegationPlugin(),
        budgetsPlugin(options.budgets),
        ...(capture === undefined ? [] : [captureReceiver(capture)]),
      ],
    })
    const environment = Layer.mergeAll(NodeServices.layer, ConfigProvider.layer(ConfigProvider.fromEnv({ env: { NOTRECODE_HOME: home } })))
    return yield* use.pipe(Effect.provide(runtime.pipe(Layer.provide(environment))))
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))
