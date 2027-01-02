import { EventBus } from '@notrecode/events-bus/bus'
import { contribute } from '@notrecode/kernel/contribution'
import { definePlugin } from '@notrecode/kernel/plugin'
import { onSubscription, tellOnceSpent } from '@notrecode/evals/subscription'
import { type PersonGateStep, PersonGate } from '@notrecode/runtime-contracts/person-only'
import { contributeUi } from '@notrecode/runtime-contracts/ui'
import { migrate } from '@notrecode/storage'
import { Effect, FileSystem, Path } from 'effect'
import { SqlClient } from 'effect/sql'
import { makeBench } from './bench.ts'
import {
  operations,
  skillbenchDraft,
  skillbenchEstimate,
  skillbenchLeaderboard,
  skillbenchLint,
  skillbenchLive,
  skillbenchMatch,
  skillbenchMatches,
  skillbenchRun,
} from './contracts.ts'
import { makeDraft } from './draft.ts'
import { exposures } from './exposures.ts'
import { makeLiveBoard } from './live.ts'
import { makeStore, migrations } from './store.ts'
import { arenaPanel } from './ui-metadata.ts'

/** Every route a call names: a judge's or a player's `account`, when it names one. */
interface Route {
  readonly account?: string | undefined
}

/**
 * A match or a draft spends tokens on a model billed per use: only a person starts it, also in full access. One whose every
 * turn runs on a subscription account spends quota, so the owner's own agent in full access may start it, and the owner is
 * told once it spent something, also when it failed or was stopped (`tellOnceSpent`).
 */
const personOnlyStep = (operation: string, command: string, subscription: boolean): PersonGateStep => ({
  operation,
  step: `run \`notre skill-bench ${command}\``,
  undo: 'stop the run or delete the draft from the Skill bench panel',
  ...(subscription ? {} : { stays: 'money' as const }),
})

/** The routes a match runs on: each player's (the top-level one, or each of `agents`) and each judge's. */
interface MatchRoutes extends Route {
  readonly agents?: ReadonlyArray<Route> | undefined
  readonly judge?: Route | undefined
  readonly judges?: ReadonlyArray<Route> | undefined
}
const matchRoutes = (input: MatchRoutes): ReadonlyArray<Route> => [
  ...(input.agents ?? [input]),
  ...(input.judge === undefined ? [] : [input.judge]),
  ...(input.judges ?? []),
]

/**
 * Skill bench: is a skill any good, and is it better than another? A free lint, drafted tasks for review, and matches
 * played through evals.run with a blind pairwise judge, stored and ranked (plans/work/agent-profiles-and-evals.md §14).
 */
export const skillBenchPlugin = () =>
  definePlugin({
    id: 'skill-bench',
    version: '0.1.0',
    operations,
    setup: Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      yield* migrate({ plugin: 'skill-bench', migrations })
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const live = yield* makeLiveBoard({ bus: yield* EventBus })
      const bench = makeBench({ fs, path, store: makeStore(sql), live })
      const draft = makeDraft({ fs, path, resolve: bench.resolveSource })

      const draftStep = (subscription: boolean) => personOnlyStep(skillbenchDraft.id, 'draft', subscription)
      const runStep = (subscription: boolean) => personOnlyStep(skillbenchRun.id, 'run', subscription)

      return [
        contribute(skillbenchLint).impl({ name: 'builtin', strength: 'default', run: bench.lint }),
        contribute(skillbenchDraft).admit({
          name: 'person-only',
          guard: input => Effect.flatMap(onSubscription([input]), subscription => PersonGate.require(draftStep(subscription))),
        }),
        contribute(skillbenchDraft).impl({
          name: 'model',
          strength: 'default',
          run: input =>
            Effect.flatMap(onSubscription([input]), subscription =>
              PersonGate.covering(draft(input)).pipe(tellOnceSpent({ subscription, step: draftStep(true) })),
            ),
        }),
        contribute(skillbenchEstimate).impl({ name: 'evals', strength: 'default', run: bench.estimate }),
        contribute(skillbenchRun).admit({
          name: 'person-only',
          guard: input => Effect.flatMap(onSubscription(matchRoutes(input)), subscription => PersonGate.require(runStep(subscription))),
        }),
        contribute(skillbenchRun).impl({
          name: 'evals',
          strength: 'default',
          run: input =>
            Effect.flatMap(onSubscription(matchRoutes(input)), subscription =>
              PersonGate.covering(bench.run(input)).pipe(tellOnceSpent({ subscription, step: runStep(true) })),
            ),
        }),
        contribute(skillbenchMatches).impl({ name: 'sqlite', strength: 'default', run: bench.matches }),
        contribute(skillbenchMatch).impl({ name: 'sqlite', strength: 'default', run: bench.match }),
        contribute(skillbenchLeaderboard).impl({ name: 'sqlite', strength: 'default', run: bench.leaderboard }),
        contribute(skillbenchLive).impl({ name: 'events-bus', strength: 'default', run: () => live.changes }),
        exposures,
        contributeUi({ plugin: 'skill-bench', entries: [arenaPanel] }),
      ]
    }),
  })
