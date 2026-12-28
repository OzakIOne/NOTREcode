import { contribute } from '@notrecode/kernel/contribution'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { resolveModelDefaults } from '@notrecode/runtime-contracts/model-defaults'
import { ReasoningEffort } from '@notrecode/runtime-contracts/reasoning-effort'
import { Effect, Option, Schema } from 'effect'
import { providerOf, modelNameOf, type ModelLimits } from './contracts.ts'
import type { ModelsSettings } from './settings.ts'

const accountRows = Schema.decodeUnknownOption(
  Schema.Struct({
    models: Schema.Array(
      Schema.Struct({
        id: Schema.String,
        effort: Schema.NullOr(ReasoningEffort),
        autoEffort: Schema.NullOr(ReasoningEffort),
        contextWindowOverride: Schema.NullOr(Schema.Number),
        contextWindow: Schema.NullOr(Schema.Number),
      }),
    ),
  }),
)

export const defaultsContribution = (settings: ModelsSettings, limits: (id: string) => Effect.Effect<ModelLimits | null>) =>
  contribute(resolveModelDefaults).impl({
    name: 'route',
    run: input =>
      Effect.gen(function* () {
        const kernel = yield* Kernel
        const groups = settings.defaults ?? {}
        const match = Object.entries(groups).find(([, group]) => group.routes.includes(input.model))
        const group = match?.[1]
        const provider = input.provider && group?.providers?.[input.provider] ? input.provider : providerOf(input.model)
        const override = group?.providers?.[provider]
        const shared = match?.[0] ?? ''
        const account =
          input.account && group
            ? yield* kernel.invokeEncoded('accounts.modelSettings', { account: input.account }).pipe(
                Effect.map(raw => Option.getOrUndefined(accountRows(raw))?.models.find(row => row.id === input.model || row.id === modelNameOf(input.model))),
                Effect.orElseSucceed(() => undefined),
              )
            : undefined
        const accountEffort = account?.effort ?? account?.autoEffort
        const exact = settings.reasoningEfforts?.[input.model]
        const choices = [
          [input.effort, 'Turn'],
          [accountEffort, 'Account'],
          [exact, input.model],
          [override?.effort, provider],
          [group?.effort, shared],
          [settings.reasoningEfforts?.[provider], provider],
        ] as const
        const [effort, effortSource] = choices.find(([value]) => value != null) ?? [null, '']
        const cap = account?.contextWindowOverride ?? override?.contextCap ?? group?.contextCap ?? null
        const window = cap === null ? null : (account?.contextWindow ?? (yield* limits(input.model))?.contextWindow ?? null)
        const limited = window !== null && cap !== null && window < cap
        const capSource = account?.contextWindowOverride ? 'Account' : override?.contextCap ? provider : shared
        const contextSource = limited ? 'Model limit' : cap ? capSource : ''

        return { effort: effort ?? null, effortSource, contextCap: limited ? window : cap, contextSource }
      }),
  })
