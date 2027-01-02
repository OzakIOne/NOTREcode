import { contribute } from '@notrecode/kernel/contribution'
import type { InvokeError } from '@notrecode/kernel/errors'
import { CurrentInvocation } from '@notrecode/kernel/invocation'
import { isLoaded, Kernel } from '@notrecode/kernel/kernel-service'
import { whenLoaded } from '@notrecode/kernel/when-loaded'
import { type SharedPanelFailure, type SharedPanelRefused, sharedPanelsSet } from '@notrecode/runtime-contracts/shared-panel-feed'
import { type PanelCondition, sharedPanelsSeed, sharePanel } from '@notrecode/runtime-contracts/shared-panels'
import { type Message, messagesSend } from '@notrecode/threads/contracts'
import { Context, Effect, Schema } from 'effect'
import { openCards, threadCards } from './closed.ts'
import { answeredKey, cardKind, closedKey, lockedKey, threadKind, threadPanel, varPrefix } from './card-values.ts'
import { NotreUiStorageFailure, replyPartKind } from './contracts.ts'
import { evaluateProgram } from './lang/evaluate.ts'
import { parseProgram } from './lang/parse.ts'
import { secretBindings } from './lang/secrets.ts'

/**
 * A card's values and its thread's `@` values are shared panels (`plugins/shared-panels`), with the keys of
 * `card-values.ts`. Only the send of a message sets `locked: true`, `answered` and `closed` (`FromSend`), so no card is
 * locked without its reply and no page closes one. A client may write `locked: false`, which is Change. The conditions
 * the store checks inside its write keep a closed card closed and an answered one answered, whichever window writes.
 */

/** Upstream's cap on the labels a card keeps. */
const answeredMost = 50

/** True while this plugin writes from the send of a message: only then is a card answered, locked or closed. */
const FromSend = Context.Reference<boolean>('notrecode/notreui/FromSend', { defaultValue: () => false })

const CardValue = (key: string): Schema.Decoder<unknown> | undefined => {
  if (key.startsWith(varPrefix) && key.length > varPrefix.length) return Schema.Json
  if (key === lockedKey) return Schema.Boolean
  if (key === answeredKey) return Schema.Array(Schema.String.check(Schema.isMaxLength(200))).check(Schema.isMaxLength(answeredMost))
  if (key === closedKey) return Schema.Literal(true)
  return undefined
}

const ThreadValue = (key: string): Schema.Decoder<unknown> | undefined => (key.startsWith(varPrefix) && key.length > varPrefix.length ? Schema.Json : undefined)

const empty = { vars: {}, initials: {} }

/** The program evaluated before anybody touched it: its first values and the variables bound to a password field. */
export const programStart = (source: string) => {
  const evaluation = evaluateProgram(parseProgram(source), { card: empty, shared: empty })
  return { initials: { card: evaluation.state.card.initials, shared: evaluation.state.shared.initials }, secrets: secretBindings(evaluation.root) }
}

/** The names bound to a password field of the thread's cards: of one card's scope, or with no card, of the thread's `@` scope. */
const secretsOf = Effect.fn('notreui secrets')(function* (thread: string, card: string | undefined) {
  const { programs } = yield* threadCards(thread)
  const sources = card === undefined ? [...programs.values()] : [programs.get(card) ?? '']
  const scope = card === undefined ? 'shared' : 'card'

  return new Set(sources.flatMap(source => programStart(source).secrets.flatMap(binding => (binding.scope === scope ? [binding.name] : []))))
})

const secretKeys = (changes: ReadonlyArray<{ readonly key: string; readonly value?: Schema.Json }>, secrets: ReadonlySet<string>) =>
  changes.flatMap(change =>
    change.key.startsWith(varPrefix) && change.value !== undefined && secrets.has(change.key.slice(varPrefix.length)) ? [change.key] : [],
  )

const closedCondition: PanelCondition = { _tag: 'Unset', key: closedKey, or: [], refused: 'A later message closed this card, so it only shows what was set.' }
const answeredCondition: PanelCondition = {
  _tag: 'Unset',
  key: lockedKey,
  or: [false],
  refused: 'This card was answered; press Change to answer it again.',
}

const cardPanel = sharePanel({
  kind: cardKind,
  plugin: 'notreui',
  value: CardValue,
  // A person reads a card's change in the card's own words: the label it was answered with, and the values that were
  // set, never the keys the card keeps for itself.
  reads: {
    words: [
      { start: answeredKey, words: 'answered' },
      { start: varPrefix, words: 'changed' },
    ],
    hidden: [lockedKey, closedKey],
    picked: answeredKey,
    noun: 'card',
  },
  // A card stands for itself in its own thread only.
  resolve: ({ thread, id }) => Effect.succeed(thread === undefined ? undefined : { panel: id }),
  admit: ({ thread, id, changes }) =>
    Effect.gen(function* () {
      if (yield* FromSend) return {}
      const told = changes.filter(change => change.key === answeredKey || change.key === closedKey || (change.key === lockedKey && change.value !== false))
      const secrets = thread === undefined ? new Set<string>() : yield* secretsOf(thread, id)
      // Change unlocks a card: only a closed one stays as it is.
      const unlocks = changes.some(change => change.key === lockedKey)

      return {
        bad: [...told.map(change => change.key), ...secretKeys(changes, secrets)],
        conditions: unlocks ? [closedCondition] : [closedCondition, answeredCondition],
      }
    }),
})

const threadVarsPanel = sharePanel({
  kind: threadKind,
  plugin: 'notreui',
  value: ThreadValue,
  resolve: ({ thread, id }) => Effect.succeed(thread === undefined || id !== threadPanel ? undefined : { panel: id }),
  admit: ({ thread, changes }) =>
    Effect.map(thread === undefined ? Effect.succeed(new Set<string>()) : secretsOf(thread, undefined), secrets => ({ bad: secretKeys(changes, secrets) })),
})

const ReplyData = Schema.Struct({
  cardKey: Schema.String,
  label: Schema.optionalKey(Schema.String),
  once: Schema.optionalKey(Schema.Boolean),
})
const replyOf = (message: Message) => {
  for (const part of message.parts) {
    if (part._tag !== 'Extension' || part.kind !== replyPartKind) continue
    const data = Schema.decodeUnknownOption(ReplyData)(part.data)
    if (data._tag === 'Some') return data.value
  }
  return undefined
}

/** One call of the send path on one card: its own client, so a send retried with the same message changes nothing more. */
const writeCard = (thread: string, card: string, message: string, changes: ReadonlyArray<{ readonly key: string; readonly value: Schema.Json }>) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    yield* kernel.invoke(sharedPanelsSet, { thread, kind: cardKind, id: card, changes, write: { client: `send:${message}`.slice(0, 64), count: 1 } })
  }).pipe(Effect.provideService(FromSend, true))

const AnsweredRead = Schema.Struct({ panels: Schema.Array(Schema.Struct({ values: Schema.Record(Schema.String, Schema.Json) })) })
const isLabels = Schema.is(Schema.Array(Schema.String))

/** The labels a card answered with so far. */
const answeredOf = Effect.fn('notreui answered')(function* (thread: string, card: string) {
  const kernel = yield* Kernel
  const read = yield* kernel.invokeEncoded('sharedPanels.get', { thread, kind: cardKind, panel: card })
  const values = Schema.decodeUnknownOption(AnsweredRead)(read)
  const answered = values._tag === 'Some' ? values.value.panels[0]?.values[answeredKey] : undefined

  return isLabels(answered) ? answered : []
})

/**
 * After a message is stored: its card's reply answers the card (and locks it in `once` mode), and a message the person
 * wrote closes the cards that were open before it. A failure here leaves the message as sent and is logged.
 */
const afterSend = contribute(messagesSend).around({
  name: 'notreui-cards',
  wrap: next => input =>
    Effect.gen(function* () {
      const kernel = yield* Kernel
      const { participant } = yield* CurrentInvocation
      const shared = yield* isLoaded(kernel, sharedPanelsSet.id)
      const isReply = input.parts.some(part => part._tag === 'Extension' && part.kind === replyPartKind)
      const closes = shared && participant.kind === 'human' && !isReply
      const open = closes ? yield* openCards(input.thread).pipe(Effect.orElseSucceed(() => [])) : []

      const message = yield* next(input)
      if (!shared) return message
      const settle = Effect.gen(function* () {
        const reply = replyOf(message)
        if (reply !== undefined) {
          const before = yield* answeredOf(message.thread, reply.cardKey)
          const label = reply.label?.trim() ?? ''
          const answered = label === '' ? before : [...before, label].slice(-answeredMost)
          yield* writeCard(message.thread, reply.cardKey, message.id, [
            { key: answeredKey, value: answered },
            ...(reply.once === true ? [{ key: lockedKey, value: true }] : []),
          ])
        }
        yield* Effect.forEach(open, card => writeCard(message.thread, card.key, message.id, [{ key: closedKey, value: true }]), { discard: true })
      })
      yield* settle.pipe(Effect.catchCause(cause => Effect.logWarning('the cards of a sent message were not answered or closed', cause)))

      return message
    }),
})

/** What the old tables kept of one card, for its first copy into the shared panels. */
interface Kept {
  readonly vars: Readonly<Record<string, Schema.Json>>
  readonly locked: boolean
  readonly answered: ReadonlyArray<string>
}

/** A copy into the shared panels that failed, told as this plugin's storage failure with what to do. */
const seeded = <A, R>(copy: Effect.Effect<A, SharedPanelFailure | SharedPanelRefused | InvokeError, R>) =>
  copy.pipe(
    Effect.catchTags({
      SharedPanelFailure: error =>
        Effect.fail(new NotreUiStorageFailure({ message: `the card's values could not be copied (${error.message})`, hint: error.hint })),
      SharedPanelRefused: error =>
        Effect.fail(new NotreUiStorageFailure({ message: `the card's values could not be copied (${error.message})`, hint: error.hint })),
    }),
  )

/**
 * Makes a card ready to be shared: the first time, what the old tables kept of it and of its thread's `@` values is
 * copied into their panels, with `closed` from the thread's messages. A panel that holds anything is left as it is.
 */
export const openCard = <E>(kept: {
  readonly card: (thread: string, card: string) => Effect.Effect<Kept | undefined, E>
  readonly shared: (thread: string) => Effect.Effect<Readonly<Record<string, Schema.Json>> | undefined, E>
}) =>
  Effect.fn('notreui card open')(function* (input: { readonly threadId: string; readonly cardKey: string }) {
    const kernel = yield* Kernel
    if (!(yield* isLoaded(kernel, sharedPanelsSeed.id))) return { shared: false }
    const { threadId: thread, cardKey } = input
    const { closed } = yield* threadCards(thread)
    const card = yield* kept.card(thread, cardKey)
    const values = [
      ...Object.entries(card?.vars ?? {}).map(([name, value]) => ({ key: `${varPrefix}${name}`, value })),
      ...(card?.locked === true ? [{ key: lockedKey, value: true }] : []),
      ...(card === undefined || card.answered.length === 0 ? [] : [{ key: answeredKey, value: [...card.answered].slice(-answeredMost) }]),
      ...(closed.includes(cardKey) ? [{ key: closedKey, value: true }] : []),
    ]
    // The copy of what was already answered, locked or closed is the send path's own record, so it is let through as such.
    if (values.length > 0)
      yield* seeded(kernel.invoke(sharedPanelsSeed, { thread, kind: cardKind, id: cardKey, values }).pipe(Effect.provideService(FromSend, true)))
    const vars = Object.entries((yield* kept.shared(thread)) ?? {}).map(([name, value]) => ({ key: `${varPrefix}${name}`, value }))
    if (vars.length > 0) yield* seeded(kernel.invoke(sharedPanelsSeed, { thread, kind: threadKind, id: threadPanel, values: vars }))

    return { shared: true }
  })

/** The two kinds of panel and the send path, each off while the plugin that keeps panels is off. */
export const cardPanels = [...cardPanel, ...threadVarsPanel, whenLoaded(afterSend)]
