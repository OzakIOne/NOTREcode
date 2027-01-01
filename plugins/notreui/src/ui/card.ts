import { Command, Component, Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { IslandEvents, type IslandModule, IslandParams } from '@notrecode/web-plugin'
import { copyText } from '@notrecode/web-plugin/clipboard'
import { KernelClient } from '@notrecode/web-plugin/client'
import { describeError } from '@notrecode/web-plugin/errors'
import { openLink } from '@notrecode/web-plugin/open-link'
import { pagePathOpeners } from '@notrecode/web-plugin/path-openers'
import { AskToEdit, openSharedPanel } from '@notrecode/web-plugin/shared-panel'
import { Effect, Equal, Match, Predicate, Record, Schema, Stream } from 'effect'
import { answeredKey, cardKind, closedKey, lockedKey, threadKind, threadPanel, varPrefix } from '../card-values.ts'
import { notreuiCardOpen, notreuiSavedList, notreuiSavedRemove, notreuiSavedSave, replyPartKind } from '../contracts.ts'
import { runAction, writeBinding } from '../lang/actions.ts'
import { Coerce } from '../lang/coerce.ts'
import { evaluateProgram } from '../lang/evaluate.ts'
import { secretBindings } from '../lang/secrets.ts'
import { emptyScope, type ActionEffect, type ActionValue, type Evaluation, type Program, type ProgramState, type Value } from '../lang/types.ts'
import { CardChrome, CardState } from './card-chrome.ts'
import { renderValue } from './render.ts'

const { isAction, isBinding, isComponent } = Coerce
const { actionsRow, answeredStrip, building, classes: chromeClasses, closedNote, codeFallback, diagnosticsDisclosure, errorLine, expandDialog } = CardChrome

/**
 * A hidden `<!--notreui … -->` comment drawn as its card (`markdown.comment:notreui`), the island upstream's `init.js`
 * was for Rune. The Markdown renderer passes `{ threadId, name }`, and the comment's `text` and `open` as props that change
 * while the reply streams. While `open` the card draws what has arrived, locked, over a "Building view…" line, and calls
 * nothing; once `-->` arrives the same card is kept under its `cardKey` in that thread (`id:<Card id>` or
 * `hash:<16 hex sha-256 of the program>`), so the same program in the same thread is the same card across reloads and pages.
 *
 * - **Values.** The card's `$` values, its lock, its answers and whether it is closed are one shared panel, the thread's
 *   `@` values another (`card-values.ts`): `notreui.card.open` makes them ready, and every window and every person who
 *   has the thread open sees a change at once. Every bound field and every action re-evaluates the program locally and
 *   sets what changed. Password fields' variables stay on the page: they are never set and never pinned.
 * - **Effects.** `reply` posts the text with `messages.send` and starts a turn with `agent.run`; the post carries a
 *   `notreui.reply` part with the card, the label and the mode, and its send answers the card (and locks it in `once`
 *   mode) on the server. Until then the card shows the answer itself; a refused post takes it back. The post closes no
 *   card. `copy` writes the clipboard, `open` opens an `http(s)` URL in a new tab, `reset()` unlocks.
 * - **Closed.** A message the person writes after the card closes it on the server: an unanswered card turns read-only
 *   and shows Closed beside its actions; Expand, Pin and Copy program still work. An answered card keeps its strip.
 * - **Without shared panels** (the plugin is off) the card keeps its values on this page only.
 * - **Look-only**: somebody who may read the thread but not post in it sees the values, the answer and Closed, and
 *   presses nothing; no Change, no error line.
 * - **Chrome** (`card-chrome.ts`): Expand, Pin / Unpin, Copy program, the answered strip with Change, the lines left
 *   out; a program that draws nothing shows its code.
 */

const Values = Schema.Record(Schema.String, Schema.Json)
type Values = typeof Values.Type
const Changes = Schema.Array(Schema.Tuple([Schema.String, Schema.Json]))
type Changes = typeof Changes.Type

export const CardMessage = UiSchema.TaggedEnum({
  /** The whole program is here, and this is the key it is kept under. */
  Configured: { source: Schema.String, threadId: Schema.String, cardKey: Schema.String },
  /** What the card's panel and the thread's panel hold, with this page's changes on top. */
  ValuesChanged: { card: Values, thread: Values, loaded: Schema.Boolean },
  /** The one thing to tell the person about their changes; `readOnly` when it says they may only look. */
  NoticeChanged: { text: Schema.NullOr(Schema.String), readOnly: Schema.Boolean },
  BallotChanged: { text: Schema.NullOr(Schema.String) },
  /** Shared panels are off: the card keeps its values on this page. */
  Unshared: {},
  SavedFound: { savedId: Schema.NullOr(Schema.String) },
  LoadFailed: { message: Schema.String },
  /** The person may read the thread, not post in it: the card shows its values and takes nothing. */
  LookOnly: {},
  SetUi: { key: Schema.String, value: Schema.Json },
  /** A failure's location or a changed file pressed: runs the page command of the opener a plugin declares for its path. */
  OpenedFile: { command: Schema.String, input: Schema.Record(Schema.String, Schema.Json) },
  Act: { action: Schema.NullOr(Schema.Json), fallback: Schema.NullOr(Schema.String), label: Schema.NullOr(Schema.String) },
  Bind: { binding: Schema.Json, value: Schema.Json },
  Written: {},
  Replied: {},
  ReplyFailed: { message: Schema.String },
  Change: {},
  Expand: {},
  Collapse: {},
  PinToggled: {},
  Pinned: { id: Schema.String },
  Unpinned: {},
  PinFailed: { message: Schema.String },
  CopyProgram: {},
  /** A copy press inside the card (Code, DiffCard, Link, Sources, Copy CSV). */
  CopyRequested: { text: Schema.String },
  Copied: { ok: Schema.Boolean, what: Schema.String },
  Opened: {},
})
export type CardMessage = typeof CardMessage.Type

/** `before`: how many labels the card's panel held when it was pressed; one more there means the send answered it. */
const Answer = Schema.Struct({ label: Schema.String, once: Schema.Boolean, before: Schema.Number })

const CardModel = Schema.Struct({
  source: Schema.String,
  threadId: Schema.String,
  cardKey: Schema.String,
  /** The card's panel as this page shows it: `var/<name>`, `locked`, `answered`, `closed`. */
  values: Values,
  /** The thread's `@` values, `var/<name>`. */
  threadValues: Values,
  /** What was typed in password fields, by scope: on this page only. */
  secrets: Schema.Struct({ card: Values, shared: Values }),
  /** The values are shared panels; false: they live in this page only. */
  shared: Schema.Boolean,
  /** Only the right to read the thread: the values show, nothing can be pressed or changed. */
  lookOnly: Schema.Boolean,
  loading: Schema.Boolean,
  replying: Schema.Boolean,
  /** The answer on its way, shown until its send answered the card. */
  answering: Schema.NullOr(Answer),
  ui: Schema.Record(Schema.String, Schema.Json),
  savedId: Schema.NullOr(Schema.String),
  pinning: Schema.Boolean,
  expanded: Schema.Boolean,
  status: Schema.String,
  notice: Schema.String,
  ballot: Schema.String,
  error: Schema.String,
})
type CardModel = typeof CardModel.Type

const blank: ProgramState = { card: emptyScope, shared: emptyScope }

const varsOf = (values: Values, secrets: Values): Values => {
  const vars: Record<string, Schema.Json> = {}
  for (const [key, value] of Object.entries(values)) if (key.startsWith(varPrefix)) vars[key.slice(varPrefix.length)] = value
  return { ...vars, ...secrets }
}

/** The program evaluated against what the card shows now; its first values come from the program itself. */
const evaluationOf = (model: CardModel): Evaluation =>
  evaluateProgram(CardState.program(model.source), {
    card: { vars: varsOf(model.values, model.secrets.card), initials: {} },
    shared: { vars: varsOf(model.threadValues, model.secrets.shared), initials: {} },
  })

const isLabels = Schema.is(Schema.Array(Schema.String))

/** Upstream's cap on the labels a card keeps: a full list does not grow, so a send is seen through `replying`. */
const answeredMost = 50

const keptLabels = (values: Values): ReadonlyArray<string> => {
  const kept = values[answeredKey]
  return isLabels(kept) ? kept : []
}

/** The answer on its way, until the card's panel holds it. */
const answeringOf = (model: CardModel): CardModel['answering'] => {
  const answering = model.answering
  if (answering === null) return null
  const kept = keptLabels(model.values).length
  return kept > answering.before || (kept >= answeredMost && !model.replying) ? null : answering
}

const lockedOf = (model: CardModel): boolean => model.values[lockedKey] === true || answeringOf(model)?.once === true

const answeredOf = (model: CardModel): ReadonlyArray<string> => {
  const answering = answeringOf(model)
  return [...keptLabels(model.values), ...(answering === null ? [] : [answering.label])].slice(-answeredMost)
}

/** Closed and never answered: read-only, with the Closed label beside its actions (upstream `retired && !answered`). */
/** Takes no press and no typing: answered once, closed, still loading, or the person may only read. */
const frozenOf = (model: CardModel): boolean => lockedOf(model) || isClosed(model) || model.loading || model.lookOnly

/**
 * Why a look-only card's controls are greyed (orchestrator, 30 Dec: "a greyed control on a card says why when it's
 * touched or focused"): the page's tip on a pointer resting on the card, the same words for a screen reader, and on a
 * press (a finger has no hover, `tips.ts`) one quiet line under the card. The thread's View only line holds the ask.
 */
export const lookOnlyReason = 'View only: Ask to edit below'
/** The same once this page asked: the button below is gone. */
export const lookOnlyAskedReason = 'View only: Asked to edit'
const lookOnlyTouched = 'lookOnly:touched'
const reasonOf = (model: CardModel) => (model.ui[lookOnlyTouched] === 'asked' ? lookOnlyAskedReason : lookOnlyReason)

const isClosed = (model: CardModel): boolean => model.values[closedKey] === true && answeredOf(model).length === 0

// ---------------------------------------------------------------- commands

/** Sets what changed on the card's panel and the thread's; the panels save it, also after this command ended. */
class WriteValues extends Command.Service<WriteValues>()('notreui/CardWrite', {
  args: { threadId: Schema.String, cardKey: Schema.String, card: Changes, thread: Changes },
  success: CardMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return (input: { readonly threadId: string; readonly cardKey: string; readonly card: Changes; readonly thread: Changes }) =>
        Effect.gen(function* () {
          if (input.card.length > 0) {
            const panel = yield* openSharedPanel({ thread: input.threadId, kind: cardKind, id: input.cardKey })
            yield* panel.setTogether(input.card)
          }
          if (input.thread.length > 0) {
            const panel = yield* openSharedPanel({ thread: input.threadId, kind: threadKind, id: threadPanel })
            yield* panel.setTogether(input.thread)
          }

          return CardMessage.Written()
        }).pipe(Effect.scoped, Effect.provideService(KernelClient, client))
    }),
  )
}

/** Whether this program is pinned from this thread: the pin button reads Unpin. A failed list only hides that. */
class FindSaved extends Command.Service<FindSaved>()('notreui/CardFindSaved', {
  args: { threadId: Schema.String, source: Schema.String },
  success: CardMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return (input: { readonly threadId: string; readonly source: string }) =>
        client.invoke(notreuiSavedList, { search: input.source.slice(0, 2_000) }).pipe(
          Effect.map(saved =>
            CardMessage.SavedFound({ savedId: saved.cards.find(card => card.source === input.source && card.threadId === input.threadId)?.id ?? null }),
          ),
          Effect.orElseSucceed(() => CardMessage.SavedFound({ savedId: null })),
        )
    }),
  )
}

/** Posts the reply to the thread and starts a turn; its send answers the card on the server. */
class SendReply extends Command.Service<SendReply>()('notreui/CardReply', {
  args: { threadId: Schema.String, cardKey: Schema.String, text: Schema.String, label: Schema.String, once: Schema.Boolean },
  success: CardMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return (input: { readonly threadId: string; readonly cardKey: string; readonly text: string; readonly label: string; readonly once: boolean }) =>
        Effect.andThen(
          // The `notreui.reply` part marks the post as this card's answer: it closes no card, a message typed by hand does.
          client.invokeById('messages.send', {
            thread: input.threadId,
            parts: [
              { _tag: 'Text', text: input.text },
              { _tag: 'Extension', kind: replyPartKind, data: { cardKey: input.cardKey, label: input.label, once: input.once } },
            ],
          }),
          client.invokeById('agent.run', { threadId: input.threadId }),
        ).pipe(
          Effect.match({
            onSuccess: () => CardMessage.Replied(),
            onFailure: error => CardMessage.ReplyFailed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

class Pin extends Command.Service<Pin>()('notreui/CardPin', {
  args: { source: Schema.String, threadId: Schema.String, vars: Schema.Record(Schema.String, Schema.Json) },
  success: CardMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return (input: { readonly source: string; readonly threadId: string; readonly vars: { readonly [name: string]: Schema.Json } }) =>
        client.invoke(notreuiSavedSave, { source: input.source, vars: input.vars, ...(input.threadId === '' ? {} : { threadId: input.threadId }) }).pipe(
          Effect.match({
            onSuccess: card => CardMessage.Pinned({ id: card.id }),
            onFailure: error => CardMessage.PinFailed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

class Unpin extends Command.Service<Unpin>()('notreui/CardUnpin', { args: { id: Schema.String }, success: CardMessage }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return ({ id }: { readonly id: string }) =>
        client.invoke(notreuiSavedRemove, { id, confirm: true }).pipe(
          Effect.match({
            onSuccess: () => CardMessage.Unpinned(),
            // Already gone (deleted from the Saved panel): the card is unpinned either way.
            onFailure: error => (error._tag === 'NotreUiNotFound' ? CardMessage.Unpinned() : CardMessage.PinFailed({ message: describeError(error) })),
          }),
        )
    }),
  )
}

class CopyText extends Command.Service<CopyText>()('notreui/CardCopy', { args: { text: Schema.String, what: Schema.String }, success: CardMessage }) {
  static readonly layer = this.toLayer(
    Effect.succeed(({ text, what }: { readonly text: string; readonly what: string }) => Effect.map(copyText(text), ok => CardMessage.Copied({ ok, what }))),
  )
}

class OpenUrl extends Command.Service<OpenUrl>()('notreui/CardOpen', { args: { url: Schema.String }, success: CardMessage }) {
  static readonly layer = this.toLayer(
    Effect.succeed(({ url }: { readonly url: string }) =>
      Effect.sync(() => {
        openLink(url)
        return CardMessage.Opened()
      }),
    ),
  )
}

// ---------------------------------------------------------------- update helpers

type CardCommand = ReturnType<typeof WriteValues.make> | ReturnType<typeof SendReply.make> | ReturnType<typeof CopyText.make> | ReturnType<typeof OpenUrl.make>

/** What an update decides: the next model and the commands it starts. */
interface Next {
  readonly model: CardModel
  readonly commands: ReadonlyArray<CardCommand>
}

/** The names bound to a password field, by scope. */
const secretsOf = (model: CardModel) => {
  const bindings = secretBindings(evaluationOf(model).root)
  return {
    card: new Set(bindings.flatMap(b => (b.scope === 'card' ? [b.name] : []))),
    shared: new Set(bindings.flatMap(b => (b.scope === 'shared' ? [b.name] : []))),
  }
}

/** The keys of a scope that differ from what the panel holds; a value never set that is still the program's first one is left out. */
const changesOf = (scope: ProgramState['card'], held: Values, secrets: ReadonlySet<string>): Changes =>
  Object.entries(scope.vars).flatMap(([name, value]): Changes => {
    if (secrets.has(name)) return []
    const key = `${varPrefix}${name}`
    const was = Object.hasOwn(held, key) ? held[key] : scope.initials[name]
    return Equal.equals(was, value) ? [] : [[key, value]]
  })

const picked = (vars: Values, names: ReadonlySet<string>): Values => Record.filter(vars, (_, name) => names.has(name))

/** Shows the program's new state, keeps its secrets on the page and sets the rest; `unlock` also sets `locked: false`. */
const persist = (model: CardModel, program: ProgramState, unlock: boolean, extra: Partial<CardModel> = {}): Next => {
  const secrets = secretsOf(model)
  const card: Changes = [
    ...changesOf(program.card, model.values, secrets.card),
    ...(unlock && model.values[lockedKey] === true ? [[lockedKey, false] as const] : []),
  ]
  const thread = changesOf(program.shared, model.threadValues, secrets.shared)
  const next: CardModel = {
    ...model,
    ...extra,
    values: { ...model.values, ...Object.fromEntries(card) },
    threadValues: { ...model.threadValues, ...Object.fromEntries(thread) },
    secrets: { card: picked(program.card.vars, secrets.card), shared: picked(program.shared.vars, secrets.shared) },
  }
  const writes = model.shared && (card.length > 0 || thread.length > 0)
  return { model: next, commands: writes ? [WriteValues.make({ threadId: model.threadId, cardKey: model.cardKey, card, thread })] : [] }
}

/** Runs a press: the action's state change, then its effects in order (reply, copy, open, unlock), then one write. */
const press = (model: CardModel, input: { readonly action: ActionValue | null; readonly fallback: string | null; readonly label: string | null }): Next => {
  if (lockedOf(model) || model.replying || isClosed(model) || model.lookOnly) return { model, commands: [] }
  const evaluation = evaluationOf(model)
  const outcome: { readonly state: ProgramState; readonly effects: ReadonlyArray<ActionEffect> } =
    input.action === null
      ? { state: evaluation.state, effects: input.fallback === null ? [] : [{ _tag: 'Reply', text: input.fallback, mode: 'once' }] }
      : runAction(CardState.program(model.source), evaluation.state, input.action)
  let answering: CardModel['answering'] = null
  let unlock = false
  let error = ''
  const commands: Array<CardCommand> = []
  for (const effect of outcome.effects) {
    Match.valueTags(effect, {
      Reply: reply => {
        if (model.threadId === '') {
          error = 'This card is not in a thread, so its answer cannot be sent.'
          return
        }
        const label = CardState.answeredLabel(input.label, reply.text)
        const once = reply.mode === 'once'
        commands.push(SendReply.make({ threadId: model.threadId, cardKey: model.cardKey, text: reply.text, label, once }))
        answering = { label, once, before: keptLabels(model.values).length }
      },
      Copy: copy => {
        commands.push(CopyText.make({ text: copy.text, what: 'Copied' }))
      },
      Open: open => {
        if (CardState.openable(open.url)) commands.push(OpenUrl.make({ url: open.url.trim() }))
      },
      Unlock: () => {
        unlock = true
      },
    })
  }
  const written = persist(model, outcome.state, unlock, { answering, replying: answering !== null, error, status: '' })
  return { model: written.model, commands: [...written.commands, ...commands] }
}

/** The answer the send made, in the values this page shows until the panel brings it (or for good, without panels). */
const answeredHere = (model: CardModel): Values => {
  const answering = answeringOf(model)
  if (answering === null) return model.values
  return { ...model.values, [answeredKey]: [...answeredOf(model)], ...(answering.once ? { [lockedKey]: true } : {}) }
}

// ---------------------------------------------------------------- component

/** The comment as the Markdown renderer hands it over, changing while the reply streams (`markdown.comment:notreui`). */
const CardProps = Schema.Struct({ text: Schema.optionalKey(Schema.String), open: Schema.optionalKey(Schema.String) })

const CardDef = Html.component({ name: 'NotreUiCard', props: CardProps, model: CardModel, message: CardMessage, events: IslandEvents })

/** The card itself, drawn through the catalog with this island as its host; `path` keeps the expand copy's state apart. */
const cardBody = CardDef.fragment((h, model: CardModel, input: { readonly evaluation: Evaluation; readonly program: Program; readonly path: string }) => {
  const drawn = renderValue<CardMessage>(
    {
      h,
      // Until the panels answered the card draws its first values, and a press would change what it has not seen.
      locked: frozenOf(model),
      answered: answeredOf(model),
      ui: key => model.ui[key],
      setUi: (key, value) => CardMessage.SetUi({ key, value }),
      act: act => CardMessage.Act({ action: act.action === null ? null : { ...act.action }, fallback: act.fallback ?? null, label: act.label ?? null }),
      bind: (binding, value) => CardMessage.Bind({ binding: { ...binding }, value }),
      copy: text => CardMessage.CopyRequested({ text }),
      ...(model.threadId === ''
        ? {}
        : {
            openFile: (facts: { readonly path: string; readonly line?: number; readonly change?: boolean }) => {
              const opening = pagePathOpeners.opening({
                path: facts.path,
                line: facts.line,
                threadId: model.threadId,
                ...(facts.change === true ? { change: true } : {}),
              })
              return opening === undefined
                ? null
                : {
                    title: opening.title,
                    message: CardMessage.OpenedFile({ command: opening.command.replace(/^page\./u, ''), input: opening.input }),
                  }
            },
          }),
      effects: action => runAction(input.program, input.evaluation.state, action).effects,
    },
    input.evaluation.root,
    input.path,
  )
  return drawn.length === 0 ? [codeFallback(h, model.source)] : drawn
})

/** The key of a program that arrived whole, in the thread the card stands in. */
const configured = ([source]: readonly [string]) =>
  Stream.fromEffect(
    Effect.gen(function* () {
      const params = yield* IslandParams
      const cardKey = yield* CardState.key(source)

      return CardMessage.Configured({ source, threadId: params['threadId'] ?? '', cardKey })
    }),
  )

/** What the card draws of `source`: the values it holds for that program, or its first values until they are read. */
const modelFor = (model: CardModel, source: string): CardModel =>
  model.cardKey !== '' && model.source === source
    ? model
    : { ...model, source, values: {}, threadValues: {}, secrets: { card: {}, shared: {} }, answering: null, loading: true, notice: '', ballot: '', error: '' }

/**
 * The card's panel and the thread's, after `notreui.card.open` made them ready: their values as they change, and the
 * one thing to tell about a change. Without shared panels the card keeps its values on this page. Opening needs the right
 * to post; somebody refused it still follows both panels with the right to read and sees the card look-only, as a board
 * opens to look at only.
 */
/** Once this page asked to edit the thread, the press line has nothing below to point at: it goes, and stays gone. */
const editAsked = ([threadId]: readonly [string]) =>
  AskToEdit.sentOn(threadId).pipe(Stream.map(() => CardMessage.SetUi({ key: lookOnlyTouched, value: 'asked' })))

const followPanels = ([threadId, cardKey]: readonly [string, string]) =>
  Stream.unwrap(
    Effect.gen(function* () {
      const client = yield* KernelClient
      const opened = yield* client.invoke(notreuiCardOpen, { threadId, cardKey }).pipe(Effect.result)
      const refused = opened._tag === 'Failure' && Predicate.isTagged(opened.failure, 'OperationDenied')
      if (opened._tag === 'Failure' && !refused) return Stream.succeed<CardMessage>(CardMessage.LoadFailed({ message: describeError(opened.failure) }))
      if (opened._tag === 'Success' && !opened.success.shared) return Stream.succeed<CardMessage>(CardMessage.Unshared())
      const card = yield* openSharedPanel({ thread: threadId, kind: cardKind, id: cardKey })
      const thread = yield* openSharedPanel({ thread: threadId, kind: threadKind, id: threadPanel })
      const valuesAndNotice = Stream.merge(
        Stream.zipLatest(card.values, thread.values).pipe(
          Stream.map(([one, two]): CardMessage => CardMessage.ValuesChanged({ card: one.values, thread: two.values, loaded: one.loaded && two.loaded })),
        ),
        Stream.zipLatest(card.notice, thread.notice).pipe(
          Stream.map(([one, two]): CardMessage => {
            const notice = one ?? two
            return CardMessage.NoticeChanged({ text: notice?.text ?? null, readOnly: notice?.kind === 'read-only' })
          }),
        ),
      )
      const values = Stream.merge(
        valuesAndNotice,
        Stream.zipLatest(card.ballot, thread.ballot).pipe(Stream.map(([one, two]): CardMessage => CardMessage.BallotChanged({ text: one ?? two }))),
      )

      return refused ? Stream.concat(Stream.succeed(CardMessage.LookOnly()), values) : values
    }),
  )

const titleOf = (root: Value): string => {
  if (isComponent(root)) {
    const head = root.args[0]
    if (typeof head === 'string' && head.trim() !== '') return head.trim()
  }
  return 'Card'
}

export const NotreUiCard = CardDef.make({
  init: $ =>
    $.set({
      source: '',
      threadId: '',
      cardKey: '',
      values: {},
      threadValues: {},
      secrets: { card: {}, shared: {} },
      shared: false,
      lookOnly: false,
      loading: true,
      replying: false,
      answering: null,
      ui: {},
      savedId: null,
      pinning: false,
      expanded: false,
      status: '',
      notice: '',
      ballot: '',
      error: '',
    }),
  subscriptions: $ => [
    $.props.open !== 'true' && Subscription.make('program', [$.props.text ?? ''] as const, configured),
    $.model.threadId !== '' && $.model.cardKey !== '' && Subscription.make('panels', [$.model.threadId, $.model.cardKey] as const, followPanels),
    $.model.lookOnly && $.model.threadId !== '' && Subscription.make('edit-asked', [$.model.threadId] as const, editAsked),
  ],
  update: {
    Configured: ($, { source, threadId, cardKey }) => {
      // Tabs switched and rows opened while the program streamed (`ui`) stay as they are.
      const model = { ...modelFor($.model, source), threadId, cardKey }
      return threadId === '' ? $.set({ ...model, loading: false, shared: false }) : $.set(model).run(FindSaved.make({ threadId, source }))
    },
    ValuesChanged: ($, { card, thread, loaded }) => {
      // The send answered the card once its answer is in the panel; until then this page shows it itself.
      const model: CardModel = { ...$.model, values: card, threadValues: thread, shared: true, loading: !loaded }
      return $.set({ ...model, answering: answeringOf(model) })
    },
    // A thread whose rule lets this person only read makes the card look-only, as a refused open does; the thread's one
    // Ask to edit line above the composer says so for every card (members' banner), so the card draws no notice.
    NoticeChanged: ($, { text, readOnly }) => $.set({ ...$.model, notice: text ?? '', lookOnly: $.model.lookOnly || readOnly }),
    // Shown for look-only cards too: it says how the votes are seen, which a reader needs to know.
    BallotChanged: ($, { text }) => $.set({ ...$.model, ballot: text ?? '' }),
    Unshared: $ => $.set({ ...$.model, shared: false, loading: false }),
    LookOnly: $ => $.set({ ...$.model, lookOnly: true }),
    SavedFound: ($, { savedId }) => $.set({ ...$.model, savedId }),
    LoadFailed: ($, { message }) =>
      // The card still draws from its program; it only cannot remember what was typed or answered.
      $.set({ ...$.model, loading: false, shared: false, threadId: '', error: `The card's values could not be read: ${message}` }),
    SetUi: ($, { key, value }) => $.set({ ...$.model, ui: { ...$.model.ui, [key]: value } }),
    OpenedFile: ($, { command, input }) => $.evolve({}).emit(IslandEvents.RunCommand({ command, input })),
    Bind: ($, { binding, value }) => {
      const model = $.model
      if (lockedOf(model) || isClosed(model) || model.lookOnly || !isBinding(binding)) return $.set(model)
      const next = persist(model, writeBinding(evaluationOf(model).state, binding, value), false)
      return $.set(next.model).run(...next.commands)
    },
    Act: ($, input) => {
      const next = press($.model, { action: isAction(input.action) ? input.action : null, fallback: input.fallback, label: input.label })
      return $.set(next.model).run(...next.commands)
    },
    Written: $ => $.set($.model),
    Replied: $ => {
      const model = $.model
      // Without panels nothing else keeps the answer: this page does.
      if (!model.shared) return $.set({ ...model, values: answeredHere(model), answering: null, replying: false })
      const sent: CardModel = { ...model, replying: false }
      return $.set({ ...sent, answering: answeringOf(sent) })
    },
    ReplyFailed: ($, { message }) => $.set({ ...$.model, replying: false, answering: null, error: `The answer was not sent: ${message}` }),
    Change: $ => {
      const model = $.model
      if (model.lookOnly) return $.set(model)
      const next = persist(model, evaluationOf(model).state, true, { error: '' })
      return $.set(next.model.shared ? next.model : { ...next.model, values: { ...next.model.values, [lockedKey]: false } }).run(...next.commands)
    },
    Expand: $ => $.set({ ...$.model, expanded: true }),
    Collapse: $ => $.set({ ...$.model, expanded: false }),
    PinToggled: $ => {
      const model = $.model
      if (model.pinning) return $.set(model)
      if (model.savedId !== null) return $.set({ ...model, pinning: true, error: '' }).run(Unpin.make({ id: model.savedId }))
      const secrets = secretsOf(model).card
      const vars = Record.filter(evaluationOf(model).state.card.vars, (_, name) => !secrets.has(name))
      return $.set({ ...model, pinning: true, error: '' }).run(Pin.make({ source: model.source, threadId: model.threadId, vars }))
    },
    Pinned: ($, { id }) => $.set({ ...$.model, pinning: false, savedId: id, status: 'Pinned to Saved cards' }),
    Unpinned: $ => $.set({ ...$.model, pinning: false, savedId: null, status: 'Unpinned' }),
    PinFailed: ($, { message }) => $.set({ ...$.model, pinning: false, error: message }),
    CopyRequested: ($, { text }) => $.set($.model).run(CopyText.make({ text, what: 'Copied' })),
    CopyProgram: $ => $.set($.model).run(CopyText.make({ text: CardState.comment($.model.source), what: 'Program copied' })),
    Copied: ($, { ok, what }) =>
      what === '' ? $.set($.model) : $.set({ ...$.model, status: ok ? what : '', error: ok ? $.model.error : 'The clipboard is not available on this page.' }),
    Opened: $ => $.set($.model),
  },
  view: (h, held) => {
    const model = modelFor(held, h.props.text ?? '')
    if (h.props.open === 'true') {
      const program = CardState.program(model.source, true)
      const evaluation = evaluateProgram(program, blank)
      const started = CardState.draws(evaluation.root)
      return h.section
        .class(chromeClasses.island)
        .attr('data-notreui-card-island', '')
        .attr('aria-busy', 'true')
        .children(started && h.div.class(chromeClasses.body).children(...cardBody(h, model, { evaluation, program, path: 'root' })), building(h, started))
    }
    const program = CardState.program(model.source)
    const evaluation = evaluationOf(model)
    const locked = lockedOf(model)
    const draws = CardState.draws(evaluation.root)
    const closed = isClosed(model)
    const answered = () =>
      !closed &&
      locked &&
      answeredStrip(h, {
        answered: answeredOf(model),
        change: model.threadId === '' || model.lookOnly ? null : CardMessage.Change(),
        busy: model.replying,
      })
    return h.section
      .class(chromeClasses.island)
      .attr('data-notreui-card-island', model.cardKey)
      .attr('data-notreui-locked', String(locked || closed))
      .attr('data-notreui-closed', String(closed))
      .attr('aria-busy', String(model.loading || model.replying))
      .children(
        h.div
          .class(chromeClasses.body)
          .attr('data-tip', model.lookOnly ? reasonOf(model) : undefined)
          .attr('aria-description', model.lookOnly ? reasonOf(model) : undefined)
          .on('pointerdown', () =>
            model.lookOnly && model.ui[lookOnlyTouched] === undefined ? CardMessage.SetUi({ key: lookOnlyTouched, value: true }) : undefined,
          )
          .children(...(draws ? cardBody(h, model, { evaluation, program, path: 'root' }) : [codeFallback(h, model.source)])),
        model.lookOnly &&
          model.ui[lookOnlyTouched] === true &&
          h.p.class(chromeClasses.note).attr('role', 'status').attr('data-notreui-look-only', '').children(lookOnlyReason),
        answered(),
        diagnosticsDisclosure(h, evaluation.diagnostics),
        // A look-only card draws no notice: the thread's one Ask to edit line says it for every card (owner, 30 Dec).
        errorLine(h, model.error === '' && !model.lookOnly ? model.notice : model.error),
        model.ballot !== '' && h.p.class(chromeClasses.note).attr('data-notreui-ballot', '').children(model.ballot),
        actionsRow(h, {
          expand: draws ? CardMessage.Expand() : null,
          pin: draws && !model.loading ? { pinned: model.savedId !== null, busy: model.pinning, onPress: CardMessage.PinToggled() } : null,
          copy: CardMessage.CopyProgram(),
          closed,
          status: model.status,
        }),
        draws &&
          expandDialog(h, {
            key: `notreui-expand-${model.cardKey}`,
            open: model.expanded,
            title: titleOf(evaluation.root),
            close: CardMessage.Collapse(),
            body: () => [...cardBody(h, model, { evaluation, program, path: 'root' }), closed ? closedNote(h) : answered()],
          }),
      )
  },
})

export default {
  component: NotreUiCard.pipe(
    Component.provide([WriteValues.layer, FindSaved.layer, SendReply.layer, Pin.layer, Unpin.layer, CopyText.layer, OpenUrl.layer], {
      local: true,
    }),
  ),
  events: IslandEvents,
} satisfies IslandModule
