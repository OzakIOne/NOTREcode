import { ReasoningEffort } from '@notrecode/runtime-contracts/reasoning-effort'
import { settingKindKey } from '@notrecode/runtime-contracts/settings'
import { Effect, Schema, SchemaGetter, SchemaIssue } from 'effect'

export const defaultMaxOutputTokens = 200

/** One model in the setting's list: a route, and whether it may run now. */
export const TitleModelRoute = Schema.Struct({
  model: Schema.NonEmptyString,
  account: Schema.NullOr(Schema.NonEmptyString),
  effort: Schema.NullOr(ReasoningEffort),
  /** A switched-off row is kept in the list and never called (default: on). */
  enabled: Schema.optionalKey(Schema.Boolean),
})
export type TitleModelRoute = typeof TitleModelRoute.Type

/** One row as it may be saved: a route, or the bare `provider/model` id installations held before it picked one. */
const TitleModelChoice = Schema.Union([TitleModelRoute, Schema.NonEmptyString])

/** What the setting was before it held a list: one route, or the one `provider/model` id saved before that. */
const TitleModelValue = Schema.Union([TitleModelChoice, Schema.Array(TitleModelChoice)])

type TitleModelValue = typeof TitleModelValue.Type

const asRoutes = (value: TitleModelValue): ReadonlyArray<TitleModelRoute> =>
  (Array.isArray(value) ? value : [value]).map(row => (typeof row === 'string' ? { model: row, account: null, effort: null } : row))

/**
 * The models that write thread titles, in order: the first names the thread, the next ones take over when it cannot (a
 * spent or signed-out account, a model that is down or answers nothing). It reads a list, one route, or the one
 * `provider/model` id installations saved before the setting chose a model, account and effort, so such a saved config
 * still boots: a config its Schema refuses would stop the server rather than turn the feature off. Writing the setting
 * keeps the list.
 */
const TitleModel = Schema.Json.annotate({
  [settingKindKey]: 'title-model',
  description:
    'Generate title sends up to 8,000 characters of the thread’s messages to the first model and account. If it can’t answer, the next model gets the same messages.',
}).pipe(
  Schema.decodeTo(Schema.Array(TitleModelRoute), {
    decode: SchemaGetter.transformEffect((value: Schema.Json) =>
      Schema.decodeUnknownEffect(TitleModelValue)(value).pipe(
        Effect.map(asRoutes),
        Effect.mapError(
          () =>
            new SchemaIssue.InvalidValue({
              message: 'a title model is a list of routes (`{ model, account, effort }`), one route, or one `provider/model` id',
            }),
        ),
      ),
    ),
    encode: SchemaGetter.transform(routes => routes),
  }),
)

const AutomaticTitles = Schema.Union([
  Schema.Literal('model').annotate({ title: 'When a title model is chosen' }),
  Schema.Literal('always').annotate({ title: 'Always' }),
  Schema.Literal('asked').annotate({ title: 'Only when asked' }),
])

/** `plugins.builtin.thread-titles.config`; every field is optional. */
export const ThreadTitlesConfig = Schema.Struct({
  model: Schema.optionalKey(TitleModel).annotate({
    description:
      'Generate title sends up to 8,000 characters of the thread’s messages to the first model and account. If it can’t answer, the next model gets the same messages.',
  }),
  automatic: Schema.optionalKey(AutomaticTitles).annotate({
    description:
      'When new threads are named automatically after their first answer. When a title model is chosen (default): only while a title model is set. Always: the cheapest available model when none is chosen, else the answering agent names the thread. Only when asked: titles only when a person asks.',
    default: 'model',
  }),
  /** Output tokens one title may spend. Default 200: a title is a line, the rest is room for a model that thinks first. */
  maxOutputTokens: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 16, maximum: 4_000 }))).annotate({
    description: 'Output tokens one title may spend (16–4000). Default 200.',
    default: defaultMaxOutputTokens,
  }),
})
export type ThreadTitlesConfig = typeof ThreadTitlesConfig.Type

/**
 * A config as a person or an older version writes it: `model` may still be one route or the `provider/model` string the
 * setting held before it held a list, which `TitleRoutes.from` reads as a list of one.
 */
export type ThreadTitlesConfigInput = Omit<ThreadTitlesConfig, 'model'> & {
  readonly model?: TitleModelRoute | string | ReadonlyArray<TitleModelRoute | string>
}

export class TitleRoutes {
  /** One saved value as the list it means: nothing, a list, one route, or the `provider/model` string of an older version. */
  static readonly from = (value: TitleModelValue | null | undefined): ReadonlyArray<TitleModelRoute> =>
    value === null || value === undefined ? [] : asRoutes(value)

  /** The models that may run now: a switched-off row is kept, and skipped. */
  static readonly enabled = (config: ThreadTitlesConfigInput): ReadonlyArray<TitleModelRoute> =>
    TitleRoutes.from(config.model).filter(route => route.enabled !== false)

  static readonly automatic = (config: ThreadTitlesConfigInput): boolean =>
    config.automatic === 'always' || (config.automatic !== 'asked' && TitleRoutes.from(config.model).length > 0)
}
