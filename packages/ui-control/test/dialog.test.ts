import { assert, describe, it } from '@effect/vitest'
import { Deferred, Effect, Exit, Fiber, Schema } from 'effect'
import {
  dialogBodyText,
  type DialogDecision,
  type DialogHost,
  DialogBusy,
  DialogRequest,
  DialogRefused,
  type DialogTone,
  makeDialogHost,
  type PendingDialog,
} from '../src/dialog.ts'

/**
 * The dialog host is the one place a surface asks a question and gets the answer back as data: a request says what it
 * offers, a decision says what came back and who gave it, and a refusal names the recovery. Nothing here renders and
 * nothing here decides for a person -- an agent may only settle a dialog whose `decidedBy` allows it, and the `by` it is
 * credited with comes from its own `answer` call, never from the request.
 */

const choice = (id: string, label: string, tone: DialogTone) => ({ id, label, tone })

const deleteRequest = (overrides: Partial<typeof DialogRequest.Type> = {}): typeof DialogRequest.Type => ({
  plugin: 'probe',
  title: 'Delete the thread?',
  choices: [choice('delete', 'Delete', 'danger')],
  decidedBy: 'human',
  ...overrides,
})

/**
 * Run an effect that opens a dialog in the background and hand back its fiber once the host announced the dialog: the
 * announcement is the signal that `pending()` is readable, so no test races the effect that opens it.
 */
const inBackground = <A, E>(host: DialogHost, effect: Effect.Effect<A, E>) =>
  Effect.gen(function* () {
    const announced = yield* Deferred.make<void>()
    const unsubscribe = host.subscribe(() => Deferred.doneUnsafe(announced, Effect.void))
    const fiber = yield* Effect.forkChild(effect)
    yield* Deferred.await(announced)

    unsubscribe()
    return fiber
  })

const askInBackground = (host: DialogHost, request: typeof DialogRequest.Type) => inBackground(host, host.ask(request))

const refusal = <A>(effect: Effect.Effect<A, DialogRefused>) => Effect.flip(effect)

describe('a dialog host settles one request at a time', () => {
  it.effect('returns a human choice as Chosen, credited to the human', () =>
    Effect.gen(function* () {
      const host = makeDialogHost()
      const asking = yield* askInBackground(host, deleteRequest())
      const id = host.pending()?.id
      assert.isDefined(id, 'an asked dialog is pending')
      yield* host.answer({ id: id ?? '', choice: 'delete', by: 'human' })
      const decision: DialogDecision = yield* Fiber.join(asking)
      assert.deepStrictEqual(decision, { _tag: 'Chosen', choice: 'delete', by: 'human' })
      assert.isUndefined(host.pending(), 'a settled dialog is no longer pending')
    }),
  )

  it.effect('refuses an agent on a human-only request and keeps the dialog open for the human', () =>
    Effect.gen(function* () {
      const host = makeDialogHost()
      const asking = yield* askInBackground(host, deleteRequest())
      const id = host.pending()?.id ?? ''
      const denied = yield* refusal(host.answer({ id, choice: 'delete', by: 'agent' }))
      assert.strictEqual(denied._tag, 'DialogRefused')
      assert.strictEqual(denied.code, 'authority')
      assert.isNotEmpty(denied.hint, 'a refusal names the recovery')
      assert.strictEqual(host.pending()?.id, id, 'a refused answer leaves the dialog open')
      yield* host.answer({ id, choice: 'delete', by: 'human' })
      assert.deepStrictEqual(yield* Fiber.join(asking), { _tag: 'Chosen', choice: 'delete', by: 'human' })
    }),
  )

  it.effect('lets an agent answer a request that allows any caller, credited to the agent', () =>
    Effect.gen(function* () {
      const host = makeDialogHost()
      const asking = yield* askInBackground(host, deleteRequest({ decidedBy: 'any' }))
      yield* host.answer({ id: host.pending()?.id ?? '', choice: 'delete', by: 'agent' })
      assert.deepStrictEqual(yield* Fiber.join(asking), { _tag: 'Chosen', choice: 'delete', by: 'agent' })
    }),
  )

  it.effect('cancels as dismissed when the answer picks the cancel choice', () =>
    Effect.gen(function* () {
      const host = makeDialogHost()
      const asking = yield* askInBackground(host, deleteRequest())
      yield* host.answer({ id: host.pending()?.id ?? '', choice: 'cancel', by: 'human' })
      assert.deepStrictEqual(yield* Fiber.join(asking), { _tag: 'Cancelled', reason: 'dismissed' })
    }),
  )

  it.effect('keeps the dialog open when the answer names a choice the request does not offer', () =>
    Effect.gen(function* () {
      const host = makeDialogHost()
      const asking = yield* askInBackground(host, deleteRequest())
      const id = host.pending()?.id ?? ''
      const denied = yield* refusal(host.answer({ id, choice: 'keep', by: 'human' }))
      assert.strictEqual(denied.code, 'invalid-choice')
      assert.isDefined(host.pending(), 'an invalid choice leaves the dialog open')
      yield* host.answer({ id, choice: 'delete', by: 'human' })
      assert.deepStrictEqual(yield* Fiber.join(asking), { _tag: 'Chosen', choice: 'delete', by: 'human' })
    }),
  )

  it.effect('refuses an answer for a dialog that already settled', () =>
    Effect.gen(function* () {
      const host = makeDialogHost()
      const asking = yield* askInBackground(host, deleteRequest())
      const id = host.pending()?.id ?? ''
      yield* host.answer({ id, choice: 'delete', by: 'human' })
      yield* Fiber.join(asking)
      const denied = yield* refusal(host.answer({ id, choice: 'delete', by: 'human' }))
      assert.strictEqual(denied.code, 'unknown-dialog')
    }),
  )

  it.effect('refuses a second request while one is open, and takes the next one once it settled', () =>
    Effect.gen(function* () {
      const host = makeDialogHost()
      const asking = yield* askInBackground(host, deleteRequest())
      const busy = yield* Effect.flip(host.ask(deleteRequest({ title: 'Rename the thread?' })))
      assert.strictEqual(busy._tag, 'DialogBusy')
      assert.strictEqual(busy.plugin, 'probe')
      assert.isNotEmpty(busy.hint, 'a busy host names the recovery')
      assert.strictEqual(host.pending()?.request.title, 'Delete the thread?', 'the open dialog is untouched')
      yield* host.answer({ id: host.pending()?.id ?? '', choice: 'delete', by: 'human' })
      yield* Fiber.join(asking)
      const next = yield* askInBackground(host, deleteRequest({ title: 'Rename the thread?' }))
      assert.strictEqual(host.pending()?.request.title, 'Rename the thread?', 'a settled host takes the next request')
      yield* host.close()
      yield* Fiber.join(next)
    }),
  )

  it.effect('closes a pending request as cancelled by the host, and closes an idle host', () =>
    Effect.gen(function* () {
      const host = makeDialogHost()
      const asking = yield* askInBackground(host, deleteRequest())
      yield* host.close()
      assert.deepStrictEqual(yield* Fiber.join(asking), { _tag: 'Cancelled', reason: 'closed' })
      assert.isUndefined(host.pending())
      yield* host.close()
    }),
  )

  it.effect('clears the pending request when the asking fiber is interrupted', () =>
    Effect.gen(function* () {
      const host = makeDialogHost()
      const asking = yield* askInBackground(host, deleteRequest())
      const id = host.pending()?.id ?? ''
      yield* Fiber.interrupt(asking)
      assert.isUndefined(host.pending(), 'an interrupted ask leaves nothing pending')
      const denied = yield* refusal(host.answer({ id, choice: 'delete', by: 'human' }))
      assert.strictEqual(denied.code, 'unknown-dialog')
    }),
  )

  it.effect('tells every listener when a dialog opens and when it settles', () =>
    Effect.gen(function* () {
      const host = makeDialogHost()
      const seen: Array<string | undefined> = []
      const unsubscribe = host.subscribe(() => seen.push(host.pending()?.id))
      const asking = yield* askInBackground(host, deleteRequest())
      yield* host.answer({ id: host.pending()?.id ?? '', choice: 'delete', by: 'human' })
      yield* Fiber.join(asking)
      assert.deepStrictEqual(seen, ['dialog-1', undefined])
      unsubscribe()
      const next = yield* askInBackground(host, deleteRequest())
      assert.strictEqual(seen.length, 2, 'an unsubscribed listener is not told again')
      yield* host.close()
      yield* Fiber.join(next)
    }),
  )

  it.effect('names each dialog after its host, counting from one and never reusing a number', () =>
    Effect.gen(function* () {
      const first = makeDialogHost()
      const second = makeDialogHost()
      const askingFirst = yield* askInBackground(first, deleteRequest())
      const askingSecond = yield* askInBackground(second, deleteRequest())
      assert.strictEqual(first.pending()?.id, 'dialog-1')
      assert.strictEqual(second.pending()?.id, 'dialog-1', 'each host numbers its own dialogs')
      yield* first.close()
      yield* second.close()
      yield* Fiber.join(askingFirst)
      yield* Fiber.join(askingSecond)
      const next = yield* askInBackground(first, deleteRequest())
      assert.strictEqual(first.pending()?.id, 'dialog-2', 'ids are never reused on one host')
      yield* first.close()
      yield* Fiber.join(next)
    }),
  )

  it.effect('answers confirm as consent, and as no when the host closes the dialog instead', () =>
    Effect.gen(function* () {
      const host = makeDialogHost()
      const asking = yield* inBackground(host, host.confirm({ plugin: 'probe', title: 'Discard the draft?', confirmLabel: 'Discard', tone: 'danger' }))
      const pending: PendingDialog | undefined = host.pending()
      assert.deepStrictEqual(pending?.request.choices, [{ id: 'confirm', label: 'Discard', tone: 'danger' }])
      assert.strictEqual(pending?.request.decidedBy, 'human', 'confirm is human-only unless its caller says otherwise')
      yield* host.answer({ id: pending?.id ?? '', choice: 'confirm', by: 'human' })
      assert.isTrue(yield* Fiber.join(asking))

      const skipped = yield* inBackground(host, host.confirm({ plugin: 'probe', title: 'Discard the draft?', confirmLabel: 'Discard', tone: 'primary' }))
      yield* host.close()
      assert.isFalse(yield* Fiber.join(skipped), 'a closed confirm is not consent')

      const delegated = yield* inBackground(
        host,
        host.confirm({ plugin: 'probe', title: 'Retry the run?', confirmLabel: 'Retry', tone: 'primary', decidedBy: 'any' }),
      )
      yield* host.answer({ id: host.pending()?.id ?? '', choice: 'confirm', by: 'agent' })
      assert.isTrue(yield* Fiber.join(delegated))
    }),
  )
})

describe('the dialog contracts refuse what no host could honor', () => {
  // The Schema is the parser: each case hands it the raw record a caller could have sent, malformed or not.
  const decodeRequest = Schema.decodeUnknownExit(DialogRequest)
  const decodes = (request: Parameters<typeof decodeRequest>[0]) => Exit.isSuccess(decodeRequest(request))

  it('decodes inline code and limits the combined text of all parts', () => {
    const body = ['Run ', { code: 'notre web login' }, ' here.']
    assert.deepStrictEqual(Schema.decodeUnknownSync(DialogRequest)(deleteRequest({ body })).body, body)
    assert.strictEqual(dialogBodyText(body), 'Run notre web login here.')
    assert.isFalse(decodes({ ...deleteRequest(), body: [{ html: '<b>Run</b>' }] }))
    assert.isFalse(decodes(deleteRequest({ body: ['a'.repeat(2000), { code: 'b' }] })))
  })

  it('accepts the request a host is asked with', () => {
    assert.isTrue(decodes(deleteRequest()))
    assert.isTrue(decodes(deleteRequest({ body: 'This cannot be undone.', cancelLabel: 'Keep it' })))
  })

  it('refuses four choices, because a dialog offers one to three', () => {
    const choices = ['one', 'two', 'three', 'four'].map(id => ({ id, label: id, tone: 'default' as const }))
    assert.isFalse(decodes(deleteRequest({ choices })))
    assert.isTrue(decodes(deleteRequest({ choices: choices.slice(0, 3) })))
    assert.isFalse(decodes(deleteRequest({ choices: [] })))
  })

  it('refuses two choices with one id', () => {
    const choices = [
      { id: 'delete', label: 'Delete', tone: 'danger' as const },
      { id: 'delete', label: 'Delete everything', tone: 'danger' as const },
    ]
    assert.isFalse(decodes(deleteRequest({ choices })))
  })

  it('refuses the cancel id, which belongs to the host and not to a request', () => {
    assert.isFalse(decodes(deleteRequest({ choices: [{ id: 'cancel', label: 'Delete', tone: 'danger' }] })))
    assert.isFalse(decodes(deleteRequest({ choices: [{ id: 'Cancel', label: 'Delete', tone: 'danger' }] })))
    assert.isFalse(decodes(deleteRequest({ choices: [{ id: '1-delete', label: 'Delete', tone: 'danger' }] })))
  })

  it('refuses an empty or overlong title, an empty choice label, a lost plugin name and an unknown authority', () => {
    assert.isFalse(decodes(deleteRequest({ title: '' })))
    assert.isFalse(decodes(deleteRequest({ title: 'x'.repeat(121) })))
    assert.isFalse(decodes(deleteRequest({ plugin: '' })))
    assert.isFalse(decodes(deleteRequest({ body: 'x'.repeat(2001) })))
    assert.isFalse(decodes(deleteRequest({ choices: [{ id: 'delete', label: '', tone: 'danger' }] })))
    assert.isFalse(decodes(deleteRequest({ choices: [{ id: 'delete', label: 'x'.repeat(41), tone: 'danger' }] })))
    assert.isFalse(decodes({ ...deleteRequest(), decidedBy: 'robot' }))
  })
})

describe('the dialog errors are the same records a UI command refusal is', () => {
  it('carries a message and a hint a driver can print', () => {
    const busy = new DialogBusy({ plugin: 'probe', message: 'a dialog is open', hint: 'answer or cancel the open dialog first' })
    assert.strictEqual(busy.message, 'a dialog is open')
    assert.strictEqual(busy.hint, 'answer or cancel the open dialog first')
    const refused = new DialogRefused({ code: 'unknown-dialog', message: 'no such dialog', hint: 'read pending() first' })
    assert.strictEqual(refused.code, 'unknown-dialog')
  })
})
