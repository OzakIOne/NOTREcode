import { assert, describe, it } from '@effect/vitest'
import { InboxActions, type InboxItem } from '@maocode/inbox/contracts'
import type { Model } from '../src/app/model.ts'
import { TuiModel } from '../src/app/model.ts'
import { darkTheme } from '../src/app/theme.ts'
import { Update } from '../src/app/update.ts'
import { view } from '../src/app/view.ts'
import { Canvas } from '../src/render/screen.ts'

const accessRequest = (change: Partial<InboxItem> = {}): InboxItem => ({
  id: 'n1',
  participant: { id: 'owner', kind: 'human', installation: null },
  thread: null,
  runId: null,
  kind: 'notification',
  needsYou: true,
  title: 'Someone asks to sign in to 127.0.0.1:3000',
  body: 'Compare the code with the browser.',
  url: null,
  source: null,
  status: 'unread',
  createdAt: 0,
  updatedAt: 0,
  notification: {
    producer: 'web-auth',
    kind: 'web.access-request',
    kindVersion: 1,
    eventId: 'e1',
    severity: 'blocking',
    subject: { kind: 'web.access-request', id: 'RHEJ1-5Z8S8', label: 'work-jazz' },
    actions: [
      { id: 'approve', label: 'Approve', operation: 'web.approveAccess', fields: [], style: 'primary' },
      { id: 'deny', label: 'Deny', operation: 'web.denyAccess', fields: [], style: 'danger' },
    ],
    groupKey: 'web.access-request',
  },
  seenAt: null,
  archivedAt: null,
  snooze: null,
  expiresAt: Number.MAX_SAFE_INTEGER,
  resolvedAt: null,
  resolution: null,
  ...change,
})

const inbox = (item: InboxItem): Model => ({
  ...TuiModel.initial({ width: 80, height: 24, channel: 'local' }),
  connection: 'ready',
  overlay: { _tag: 'Inbox', index: 0 },
  inboxItems: [item],
})

const pressChar = (model: Model, text: string) => Update.apply(model, { _tag: 'Input', event: { _tag: 'Key', key: { id: 'char', text } } })

describe('the inbox card for a sign-in request', () => {
  it('shows the match code and the a/d keys, and each key sends an inbox row and event reference, never a target operation', () => {
    const model = inbox(accessRequest())
    const text = Canvas.toPlainText(view(model, darkTheme).screen)
    assert.include(text, 'Match code: work-jazz')
    assert.include(text, 'a Approve   d Deny')
    assert.deepStrictEqual(pressChar(model, 'a').commands, [{ _tag: 'DecideInbox', id: 'n1', eventId: 'e1', action: 'approve' }])
    assert.deepStrictEqual(pressChar(model, 'd').commands, [{ _tag: 'DecideInbox', id: 'n1', eventId: 'e1', action: 'deny' }])
  })

  it('offers nothing once the request is decided or expired', () => {
    for (const item of [accessRequest({ resolvedAt: 1, resolution: 'resolved' }), accessRequest({ expiresAt: 1 })]) {
      const model = inbox(item)
      assert.notInclude(Canvas.toPlainText(view(model, darkTheme).screen), 'a Approve')
      assert.deepStrictEqual(pressChar(model, 'a').commands, [])
    }
  })
})

const updateNotice = (change: Partial<InboxItem> = {}): InboxItem =>
  accessRequest({
    id: 'n2',
    needsYou: false,
    title: 'Claude Code 2.1.0 is available (you run 2.0.3)',
    body: 'Update all from Settings › Harnesses.',
    notification: {
      producer: 'ai-accounts',
      kind: 'harness.update-available',
      kindVersion: 1,
      eventId: 'e2',
      severity: 'info',
      subject: { kind: 'harness.update-available', id: 'claude', label: 'Claude Code 2.1.0' },
      actions: [
        {
          id: 'update',
          label: 'Update',
          operation: 'harness.updateNow',
          fields: [],
          style: 'primary',
          confirmation: { title: 'Update this CLI?', confirm: 'Update', cancel: 'Cancel' },
        },
      ],
      groupKey: 'harness.update-available',
    },
    ...change,
  })

describe('a release notice', () => {
  it('asks the action s own dialog, and sends the confirmed action only once that dialog is answered', () => {
    const model = inbox(updateNotice())
    const card = Canvas.toPlainText(view(model, darkTheme).screen)
    assert.include(card, 'u Update')

    const asked = pressChar(model, 'u')
    assert.deepStrictEqual(asked.commands, [], 'the press asks; it runs nothing')
    const asking = Canvas.toPlainText(view(asked.model, darkTheme).screen)
    assert.include(asking, 'Update this CLI?')
    assert.include(asking, '[ Cancel ] [ Update ]')

    // The number key picks the choice the dialog offers; `apps/tui/test/dialog.test.ts` walks the rest of its keys.
    assert.deepStrictEqual(pressChar(asked.model, '1').commands, [{ _tag: 'DecideInbox', id: 'n2', eventId: 'e2', action: 'update', confirm: true }])
  })

  it('keeps the plain actions of another kind in one press', () => {
    const model = inbox(accessRequest())
    assert.deepStrictEqual(pressChar(model, 'u').commands, [])
    assert.notInclude(Canvas.toPlainText(view(model, darkTheme).screen), 'u Update')
  })

  it('drops the action once the notice is resolved or expired', () => {
    for (const item of [updateNotice({ resolvedAt: 1, resolution: 'resolved' }), updateNotice({ expiresAt: 1 })]) {
      const model = inbox(item)
      assert.notInclude(Canvas.toPlainText(view(model, darkTheme).screen), 'u Update')
      assert.deepStrictEqual(pressChar(model, 'u').commands, [])
    }
  })
})

describe('the confirmed-action contract', () => {
  it('lists only the actions that carry a confirmation, and sends them with confirm', () => {
    const item = updateNotice()
    assert.deepStrictEqual(
      InboxActions.confirmed(item, 0).map(action => action.id),
      ['update'],
    )
    assert.deepStrictEqual(InboxActions.oneClick(item, 0), [])
    assert.deepStrictEqual(InboxActions.callConfirmed(item, 'update', 0), { id: 'n2', eventId: 'e2', action: 'update', confirm: true })
    assert.strictEqual(InboxActions.callConfirmed(item, 'approve', 0), undefined)
    assert.strictEqual(InboxActions.callConfirmed(updateNotice({ resolvedAt: 1, resolution: 'resolved' }), 'update', 0), undefined)
  })
})

describe('the inbox row of a question an agent asked', () => {
  it('says who asks before the body, as the web row does', () => {
    const item = accessRequest({
      kind: 'needsApproval',
      title: 'Which style?',
      body: 'Which style?',
      reason: 'codex asked you',
      notification: null,
      expiresAt: null,
    })
    assert.include(Canvas.toPlainText(view(inbox(item), darkTheme).screen), 'codex asked you · Which style?')
  })
})
