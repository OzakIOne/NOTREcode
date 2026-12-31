import type { Kernel } from '@notrecode/kernel/kernel-service'
import { MissedPolicy, RateLimit, TriggerAction, TriggerName, TriggerSource, TriggerSpec, WhereClause } from '@notrecode/runtime-contracts/trigger-spec'
import { Effect, Option, Schema } from 'effect'
import type { PluginOperationFailed } from './contracts.ts'
import { Store } from './store.ts'

/** The trigger operations a pack goes through, by id: the plugin manager works without the triggers plugin. */
const operations = {
  create: 'triggers.create',
  disable: 'triggers.disable',
  enable: 'triggers.enable',
  get: 'triggers.get',
  list: 'triggers.list',
  remove: 'triggers.remove',
  update: 'triggers.update',
} as const

/** What a pack reads of a trigger those operations answer. */
const StoredTrigger = Schema.Struct({
  name: TriggerName,
  source: TriggerSource,
  where: Schema.Array(WhereClause),
  action: TriggerAction,
  dedupKey: Schema.NullOr(Schema.String),
  rateLimit: RateLimit,
  onMissed: MissedPolicy,
  once: Schema.Boolean,
  enabled: Schema.Boolean,
  origin: Schema.Literals(['api', 'file']),
})
type StoredTrigger = typeof StoredTrigger.Type

/** A trigger spec with writable fields, so `where` and `dedupKey` are set only when present. */
type TriggerSpecFields = { -readonly [Key in keyof TriggerSpec]: TriggerSpec[Key] }

/** The spec of a stored trigger, as `triggers.create` takes it. */
const specOf = (trigger: StoredTrigger): TriggerSpec => {
  const spec: TriggerSpecFields = {
    name: trigger.name,
    source: trigger.source,
    action: trigger.action,
    rateLimit: trigger.rateLimit,
    onMissed: trigger.onMissed,
    once: trigger.once,
    enabled: trigger.enabled,
  }
  if (trigger.where.length > 0) spec.where = trigger.where
  if (trigger.dedupKey !== null) spec.dedupKey = trigger.dedupKey
  return spec
}

/** Runs an operation by id and answers its encoded output; its failure names the operation and its reason. */
type CallById = (operation: string, input: Schema.Json) => Effect.Effect<Schema.Json, PluginOperationFailed, Kernel>

/** A pack's triggers, over the operations that own them, so a guard or an observer on those sees what a pack does. */
const over = (call: CallById) => {
  // An answer in another shape fails the pack: read as "no such trigger", it would add a second one.
  const decoded = <A>(operation: string, schema: Schema.Decoder<A>, answer: Schema.Json) =>
    Schema.decodeUnknownEffect(schema)(answer).pipe(
      Effect.mapError(error =>
        Store.failed(
          `${operation} answered in a shape packs do not read: ${error.message}`,
          'Update NOTREcode or the triggers plugin, then run the pack command again.',
        ),
      ),
    )

  const read = (id: string) =>
    Effect.option(call(operations.get, { id })).pipe(
      Effect.flatMap(
        Option.match({
          onNone: () => Effect.succeed(Option.none<TriggerSpec>()),
          onSome: answer => Effect.map(decoded(operations.get, StoredTrigger, answer), stored => Option.some(specOf(stored))),
        }),
      ),
    )

  /** The triggers someone made through the operations, not the ones a file in the project declares. */
  const list = call(operations.list, { spentLimit: 1_000 }).pipe(
    Effect.flatMap(answer => decoded(operations.list, Schema.Array(StoredTrigger), answer)),
    Effect.map(all => all.filter(trigger => trigger.origin === 'api').map(specOf)),
  )

  const save = (id: string, trigger: TriggerSpec, exists: boolean) =>
    Effect.gen(function* () {
      if (!exists) return yield* Effect.asVoid(call(operations.create, { ...trigger, id }))
      yield* call(operations.update, {
        id,
        name: trigger.name,
        source: trigger.source,
        where: trigger.where ?? [],
        action: trigger.action,
        dedupKey: trigger.dedupKey ?? null,
        ...(trigger.rateLimit === undefined ? {} : { rateLimit: trigger.rateLimit }),
        ...(trigger.onMissed === undefined ? {} : { onMissed: trigger.onMissed }),
        ...(trigger.once === undefined ? {} : { once: trigger.once }),
      })
      yield* call(trigger.enabled === false ? operations.disable : operations.enable, { id })
    })

  const remove = (id: string) => Effect.asVoid(call(operations.remove, { id, confirm: true }))

  return { read, list, save, remove }
}

export const PackTriggers = { operations, over }
