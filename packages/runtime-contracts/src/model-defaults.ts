import { defineOperation } from '@notrecode/kernel/operation'
import { Schema } from 'effect'
import { ReasoningEffort } from './reasoning-effort.ts'

export const EffectiveModelDefaults = Schema.Struct({
  effort: Schema.NullOr(ReasoningEffort),
  effortSource: Schema.String,
  contextCap: Schema.NullOr(Schema.Number),
  contextSource: Schema.String,
})

export const resolveModelDefaults = defineOperation({
  id: 'models.defaults.resolve',
  kind: 'query',
  exposure: ['ui'],
  description: 'Resolve effort and context budget for an exact route, with the source of each value.',
  input: Schema.Struct({
    model: Schema.String,
    provider: Schema.optionalKey(Schema.String),
    account: Schema.optionalKey(Schema.String),
    effort: Schema.optionalKey(ReasoningEffort),
  }),
  output: EffectiveModelDefaults,
})
