import { Host } from '@notrecode/host'
import { contribute } from '@notrecode/kernel/contribution'
import { definePlugin } from '@notrecode/kernel/plugin'
import { type PersonGateStep, PersonGate } from '@notrecode/runtime-contracts/person-only'
import { onSubscription, tellOnceSpent } from './subscription.ts'
import { Secrets } from '@notrecode/runtime-contracts/secrets'
import { contributeUi } from '@notrecode/runtime-contracts/ui'
import { migrate } from '@notrecode/storage'
import { Effect, FileSystem, Path, SubscriptionRef } from 'effect'
import { ChildProcessSpawner } from 'effect/process'
import { SqlClient } from 'effect/sql'
import {
  type EvalProgress,
  evalsAsk,
  evalsRoutes,
  evalsEstimate,
  evalsHistory,
  evalsNew,
  evalsProgress,
  evalsResults,
  evalsRun,
  evalsTasks,
  operations,
} from './contracts.ts'
import { runEnvironment } from './environment.ts'
import { exposures } from './exposures.ts'
import type { EvalsOptions } from './options.ts'
import { makeRunner } from './runner.ts'
import { makeStore, migrations } from './store.ts'
import { evalsPanel } from './ui-metadata.ts'

/**
 * Evals: the same small deterministic tasks under several agent configurations (model, preset), each run in a scratch
 * home and workspace of its own that are removed afterwards, gated by a per-run budget and an accepted total, with pass,
 * cost, tokens and time stored per run. Inspect AI's task / solver / scorer split on NOTREcode's own CLI
 * (plans/work/agent-profiles-and-evals.md §5).
 */
/**
 * A judge call billed per use is a person's step, also in full access. One on a subscription account spends quota, so the
 * owner's own agent in full access may start it, and the owner is told once it spent something, also when it failed.
 */
const askStep = (subscription: boolean): PersonGateStep => ({
  operation: evalsAsk.id,
  step: 'run it with `notre evals ask`',
  undo: subscription ? 'nothing takes back a turn already spent on the subscription account' : 'stop the run from the Evals panel and delete its results',
  ...(subscription ? {} : { stays: 'money' as const }),
})

export const evalsPlugin = (options: EvalsOptions = {}) =>
  definePlugin({
    id: 'evals',
    version: '0.1.0',
    operations,
    setup: Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      yield* migrate({ plugin: 'evals', migrations })
      const runner = makeRunner({
        options,
        store: makeStore(sql),
        fs: yield* FileSystem.FileSystem,
        path: yield* Path.Path,
        spawner: yield* ChildProcessSpawner.ChildProcessSpawner,
        environment: runEnvironment(yield* Host, options.environment ?? []),
        secrets: yield* Effect.serviceOption(Secrets),
        playing: yield* SubscriptionRef.make<ReadonlyMap<string, EvalProgress>>(new Map()),
      })

      return [
        contribute(evalsTasks).impl({ name: 'files', strength: 'default', run: () => runner.tasks }),
        contribute(evalsNew).impl({ name: 'files', strength: 'default', run: runner.create }),
        contribute(evalsHistory).impl({ name: 'sqlite', strength: 'default', run: runner.history }),
        contribute(evalsEstimate).impl({ name: 'builtin', strength: 'default', run: runner.estimate }),
        contribute(evalsRun).impl({ name: 'cli', strength: 'default', run: runner.run }),
        contribute(evalsResults).impl({ name: 'sqlite', strength: 'default', run: runner.read }),
        contribute(evalsAsk).admit({
          name: 'person-only',
          guard: input => Effect.flatMap(onSubscription([input.judge]), subscription => PersonGate.require(askStep(subscription))),
        }),
        contribute(evalsAsk).impl({
          name: 'judge',
          strength: 'default',
          run: input =>
            Effect.flatMap(onSubscription([input.judge]), subscription => runner.ask(input).pipe(tellOnceSpent({ subscription, step: askStep(true) }))),
        }),
        contribute(evalsRoutes).impl({ name: 'accounts', strength: 'default', run: () => runner.routes }),
        contribute(evalsProgress).impl({ name: 'memory', strength: 'default', run: runner.progress }),
        exposures,
        contributeUi({ plugin: 'evals', entries: [evalsPanel] }),
      ]
    }),
  })
