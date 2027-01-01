import { Deferred, Effect, Schema } from 'effect'

/**
 * A dialog asked as data and answered as data. A surface shows the request; a person or, where the request allows it, an
 * agent settles it through `answer`; the asking effect resumes with the decision. Nothing here renders, reads a DOM or
 * reaches the kernel: the web panel and the TUI draw the same `PendingDialog`, and a test drives the same `answer` a
 * click and a WebMCP command reach. A decision is consent in the UI, not an authorization grant -- approvals stay where
 * they are -- and `by` comes from the call that answered, never from the request, so no `decidedBy: 'human'` dialog can
 * be settled by an agent argument.
 */

/** What a choice looks like: a quiet default button, the one the dialog recommends, or the destructive one. */
export const DialogTone = Schema.Literals(['default', 'primary', 'danger'])
export type DialogTone = typeof DialogTone.Type

/** The id a choice may not take: the host owns it, and it always means "settle as dismissed". */
const cancelledChoiceId = 'cancel'
const choiceIdPattern = /^[a-z][a-z0-9-]{0,31}$/u

/** One way out of a dialog: its id (what `answer` names), its label and its tone. */
export const DialogChoice = Schema.Struct({
  id: Schema.String.check(
    Schema.isPattern(choiceIdPattern, { message: 'a lowercase id, at most 32 characters' }),
    Schema.makeFilter<string>(id => (id === cancelledChoiceId ? `"${cancelledChoiceId}" belongs to the host` : undefined)),
  ),
  label: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(40)),
  tone: DialogTone,
})
export type DialogChoice = typeof DialogChoice.Type

/** Two choices an `answer` could not tell apart: the same id twice. What the Schema cannot state where a dialog asks it. */
const uniqueChoiceIds = Schema.makeFilter<ReadonlyArray<DialogChoice>>(choices =>
  new Set(choices.map(choice => choice.id)).size === choices.length ? undefined : 'two choices with one id',
)

/** Who may settle a dialog: `human` refuses `by: 'agent'`, `any` lets an agent answer too. */
const DialogAuthority = Schema.Literals(['human', 'any'])
type DialogAuthority = typeof DialogAuthority.Type

const DialogBodyPart = Schema.Union([Schema.NonEmptyString, Schema.Struct({ code: Schema.NonEmptyString })])
type DialogBodyPart = typeof DialogBodyPart.Type

/** The same words on surfaces without inline formatting. */
export const dialogBodyText = (body: string | ReadonlyArray<DialogBodyPart>): string =>
  typeof body === 'string' ? body : body.map(part => (typeof part === 'string' ? part : part.code)).join('')

export const DialogBody = Schema.Union([
  Schema.String.check(Schema.isMaxLength(2000)),
  Schema.Array(DialogBodyPart).check(
    Schema.isMinLength(1),
    Schema.makeFilter<ReadonlyArray<DialogBodyPart>>(parts => (dialogBodyText(parts).length <= 2000 ? undefined : 'at most 2000 characters')),
  ),
])
export type DialogBody = typeof DialogBody.Type

/**
 * What a surface shows: which plugin asks, the question, at most three ways out, and who may take them. It carries the
 * question only, never the answer, so a request is the same record in a log, a snapshot and a test.
 */
export const DialogRequest = Schema.Struct({
  plugin: Schema.NonEmptyString,
  title: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(120)),
  body: Schema.optionalKey(DialogBody),
  choices: Schema.Array(DialogChoice).check(Schema.isMinLength(1), Schema.isMaxLength(3), uniqueChoiceIds),
  cancelLabel: Schema.optionalKey(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(40))),
  decidedBy: DialogAuthority,
})
export type DialogRequest = typeof DialogRequest.Type

/** Who settled a dialog, as the host was told: a person at the surface, or an agent through its own command. */
const DialogAnswerer = Schema.Literals(['human', 'agent'])
type DialogAnswerer = typeof DialogAnswerer.Type

/**
 * What came back: a choice, with who took it, or that nobody did -- dismissed by the cancel choice, or closed by the host
 * when the surface went away. A surface that only sees this record still knows what to render and what to log.
 */
export const DialogDecision = Schema.Union([
  Schema.TaggedStruct('Chosen', { choice: Schema.String, by: DialogAnswerer }),
  Schema.TaggedStruct('Cancelled', { reason: Schema.Literals(['dismissed', 'closed']) }),
])
export type DialogDecision = typeof DialogDecision.Type

/** The dialog a surface is showing right now: its host-assigned id and the request to draw. */
export const PendingDialog = Schema.Struct({ id: Schema.NonEmptyString, request: DialogRequest })
export type PendingDialog = typeof PendingDialog.Type

/**
 * A request arrived while one is still open. Recovery: settle the open one -- `answer` or `close` -- and ask again. The
 * host keeps one dialog per surface so a second question never stacks under the first, where a person cannot see it.
 */
export class DialogBusy extends Schema.TaggedError<DialogBusy>()('DialogBusy', {
  plugin: Schema.String,
  message: Schema.String,
  hint: Schema.String,
}) {}

/** Why the host refused an answer, each with the recovery that settles or re-reads the dialog. */
const DialogRefusalCode = Schema.Literals(['unknown-dialog', 'invalid-choice', 'authority'])
type DialogRefusalCode = typeof DialogRefusalCode.Type

/**
 * An answer the host would not take: the dialog is gone, the choice is not one the request offers, or an agent tried a
 * dialog only a person may settle. The same fields `UiCommandRefused` carries, so a controller maps one onto the other
 * without inventing a code.
 */
export class DialogRefused extends Schema.TaggedError<DialogRefused>()('DialogRefused', {
  code: DialogRefusalCode,
  message: Schema.String,
  hint: Schema.String,
}) {}

/**
 * The one dialog surface a plugin asks questions through. `ask` resumes with the decision, `pending` is what to draw,
 * `answer` and `close` settle it, and `subscribe` tells the view when either changed.
 */
export interface DialogHost {
  /** Show `request` and resume with the decision. One open dialog per host; a second ask fails `DialogBusy` at once. */
  readonly ask: (request: DialogRequest) => Effect.Effect<DialogDecision, DialogBusy>
  /** Ask one yes/no question: `true` only for the confirm choice. `decidedBy` defaults to `human`. */
  readonly confirm: (input: {
    readonly plugin: string
    readonly title: string
    readonly body?: DialogBody
    readonly confirmLabel: string
    readonly tone: 'primary' | 'danger'
    readonly decidedBy?: DialogAuthority
  }) => Effect.Effect<boolean, DialogBusy>
  /** What the surface should draw now, or `undefined` when no dialog is open. */
  readonly pending: () => PendingDialog | undefined
  /** Settle the open dialog with one of its choices, or with `cancel`. `by` is who is answering, never the request's. */
  readonly answer: (input: { readonly id: string; readonly choice: string; readonly by: DialogAnswerer }) => Effect.Effect<void, DialogRefused>
  /** Settle the open dialog as `Cancelled{reason: 'closed'}`: the surface went away, nobody answered. */
  readonly close: () => Effect.Effect<void>
  /** Listen for open and settle; the returned function unsubscribes. */
  readonly subscribe: (listener: () => void) => () => void
}

interface OpenDialog {
  readonly id: string
  readonly request: DialogRequest
  readonly done: Deferred.Deferred<DialogDecision>
}

/**
 * One host records at most one open dialog. Every transition -- open, settle, close, interrupt -- clears the record
 * before it tells the listeners, so a listener that reads `pending()` always sees the state after the change, and the
 * waiting `Deferred` is completed exactly once because the record it came from is already gone.
 */
export const makeDialogHost = (): DialogHost => {
  let asked = 0
  let open: OpenDialog | undefined = undefined
  const listeners = new Set<() => void>()

  const announce = () => {
    listeners.forEach(listener => listener())
  }

  const settle = (spoken: OpenDialog, decision: DialogDecision) => {
    open = undefined
    announce()
    Deferred.doneUnsafe(spoken.done, Effect.succeed(decision))
  }

  const ask = (request: DialogRequest): Effect.Effect<DialogDecision, DialogBusy> =>
    Effect.suspend(() =>
      // Opening and installing the interrupt handler are one step: a listener told about the dialog may interrupt the
      // asking fiber before it ever awaits, and the interrupt must still clear what the listener just saw.
      Effect.uninterruptibleMask(restore => {
        if (open !== undefined) {
          return Effect.fail(
            new DialogBusy({
              plugin: request.plugin,
              message: `${request.plugin} asked "${request.title}" while "${open.request.title}" is still open`,
              hint: 'answer or cancel the open dialog first',
            }),
          )
        }
        const spoken: OpenDialog = { id: `dialog-${++asked}`, request, done: Deferred.makeUnsafe<DialogDecision>() }
        open = spoken
        announce()
        // The handler wraps the restored wait, never sits inside it: an interrupt pending at the restore boundary would
        // otherwise end the fiber before a handler written inside the wait was ever installed.
        return restore(Deferred.await(spoken.done)).pipe(
          // An interrupted ask leaves nothing on the surface: the fiber that would have read the decision is gone.
          Effect.onInterrupt(() =>
            Effect.sync(() => {
              if (open === spoken) {
                open = undefined
                announce()
              }
            }),
          ),
        )
      }),
    )

  return {
    ask,
    confirm: input => {
      const question: DialogRequest = {
        plugin: input.plugin,
        title: input.title,
        choices: [{ id: 'confirm', label: input.confirmLabel, tone: input.tone }],
        decidedBy: input.decidedBy ?? 'human',
      }
      const request: DialogRequest = input.body === undefined ? question : { ...question, body: input.body }
      return ask(request).pipe(Effect.map(decision => decision._tag === 'Chosen' && decision.choice === 'confirm'))
    },
    pending: () => (open === undefined ? undefined : { id: open.id, request: open.request }),
    answer: input =>
      Effect.suspend(() => {
        if (open === undefined || open.id !== input.id) {
          return Effect.fail(
            new DialogRefused({
              code: 'unknown-dialog',
              message: `no dialog ${input.id} is open`,
              hint: 'read pending() and answer the dialog it names',
            }),
          )
        }
        if (input.by === 'agent' && open.request.decidedBy === 'human') {
          return Effect.fail(
            new DialogRefused({
              code: 'authority',
              message: `"${open.request.title}" is for a person to answer`,
              hint: 'ask a person to answer it, or close it',
            }),
          )
        }
        const cancels = input.choice === cancelledChoiceId
        if (!cancels && !open.request.choices.some(choice => choice.id === input.choice)) {
          return Effect.fail(
            new DialogRefused({
              code: 'invalid-choice',
              message: `"${open.request.title}" offers no choice ${input.choice}`,
              hint: `answer with one of ${open.request.choices.map(choice => choice.id).join(', ')}, or cancel`,
            }),
          )
        }
        settle(open, cancels ? { _tag: 'Cancelled', reason: 'dismissed' } : { _tag: 'Chosen', choice: input.choice, by: input.by })
        return Effect.void
      }),
    close: () =>
      Effect.sync(() => {
        if (open !== undefined) settle(open, { _tag: 'Cancelled', reason: 'closed' })
      }),
    subscribe: listener => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
}
