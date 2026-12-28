import { Option, Schema } from 'effect'

/**
 * The message extension a runtime posts when the model a thread runs on changes, the first answer included: every
 * channel (web and TUI timelines, `notre threads show`, `agent.model`) reads the thread's model and its history from
 * these parts, so a delegated child, a side chat and a remote thread show theirs the same way.
 */
export const modelChangePartKind = 'agent.model'

export const ModelRef = Schema.Struct({
  /** The full model id, `<provider>/<name>`. */
  model: Schema.String,
  provider: Schema.String,
  /** The reasoning effort the provider was asked for; null when none was sent. */
  effort: Schema.NullOr(Schema.String),
})
export type ModelRef = typeof ModelRef.Type

/**
 * `initial`: the thread's first answer. `selected`: someone picked another model (picker, `/model`, a setting, a handoff).
 * `effort`: the same model with another reasoning effort. `failover`: a fallback chain answered with another model
 * because the requested one failed. `restored`: the requested model answers again after a failover.
 */
const ModelChangeReason = Schema.Literals(['initial', 'selected', 'effort', 'failover', 'restored'])

export const ModelChange = Schema.Struct({
  from: Schema.NullOr(ModelRef),
  to: ModelRef,
  reason: ModelChangeReason,
  /** The participant whose choice it was (the user who started the turn); null for an automatic change. */
  by: Schema.NullOr(Schema.String),
  /** Why, in words: the failure a failover moved past. */
  detail: Schema.NullOr(Schema.String),
  /** The run whose model call answered on `to`. */
  runId: Schema.NullOr(Schema.String),
  /**
   * Who handled the call, from the run itself: the machine whose process made it and the account that paid (null for a
   * provider without accounts, or a CLI on its own login). Absent on changes recorded before it existed.
   */
  via: Schema.optionalKey(Schema.Struct({ machine: Schema.String, account: Schema.NullOr(Schema.String) })),
})
export type ModelChange = typeof ModelChange.Type

const decodeChange = Schema.decodeUnknownOption(ModelChange)

/** An `agent.model` part's data as a change; undefined when it does not decode. */
const decode = (data: unknown): ModelChange | undefined => Option.getOrUndefined(decodeChange(data))

interface MessageLike {
  readonly seq: number
  readonly at: number
  readonly parts: ReadonlyArray<{ readonly _tag: string; readonly kind?: string; readonly data?: unknown }>
}

/** A change as a thread recorded it: the message it rode on. */
export interface RecordedModelChange extends ModelChange {
  readonly seq: number
  readonly at: number
}

/** The model change a message carries, if any. */
const changeOf = (message: MessageLike): ModelChange | undefined => {
  for (const part of message.parts) if (part._tag === 'Extension' && part.kind === modelChangePartKind) return decode(part.data)
  return undefined
}

/** Every model change of a thread, oldest first, from its messages in seq order. */
const changesOf = (messages: ReadonlyArray<MessageLike>): ReadonlyArray<RecordedModelChange> =>
  messages.flatMap(message => {
    const change = changeOf(message)
    return change === undefined ? [] : [{ ...change, seq: message.seq, at: message.at }]
  })

/** The native loop's step stamp also names the model that answered, so a window newer than the last change still knows it. */
const stepKind = 'agent.step'
const StepModel = Schema.Struct({ model: ModelRef, runId: Schema.optionalKey(Schema.String) })
const decodeStepModel = Schema.decodeUnknownOption(StepModel)

const modelOf = (message: MessageLike, runId?: string): ModelRef | undefined => {
  const change = changeOf(message)
  if (change !== undefined && (runId === undefined || runId === change.runId)) return change.to
  for (const part of message.parts) {
    if (part._tag !== 'Extension' || part.kind !== stepKind) continue
    const step = Option.getOrUndefined(decodeStepModel(part.data))
    if (runId === undefined || step?.runId === runId) return step?.model
  }
  return undefined
}

/** The model the thread runs on now, from the newest message that names one; null before the first answer. */
const currentOf = (messages: ReadonlyArray<MessageLike>, runId?: string): ModelRef | null => {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]
    const found = message === undefined ? undefined : modelOf(message, runId)
    if (found !== undefined) return found
  }
  return null
}

const label = (ref: ModelRef): string => (ref.effort === null ? ref.model : `${ref.model} · ${ref.effort}`)

/**
 * A thread's first answer, said once under it (owner round 37, council: a receipt): which machine, which account and
 * which model actually handled it, so a person sees the subscription they meant was the one used.
 */
const receipt = (change: ModelChange): string | undefined =>
  change.reason !== 'initial' || change.via === undefined
    ? undefined
    : ['Answered on', [change.via.machine, change.via.account, label(change.to)].filter(part => part !== null).join(' · ')].join(' ')

/** One line a timeline or a transcript draws for a change. */
const describe = (change: ModelChange): string => {
  const why = change.detail === null ? change.reason : `${change.reason}: ${change.detail}`
  if (change.from === null) return `Model ${label(change.to)}`
  return `Model ${label(change.from)} → ${label(change.to)} (${why})`
}

export const ModelChanges = { decode, changeOf, changesOf, currentOf, label, describe, receipt } as const
