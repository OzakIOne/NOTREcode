import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import type { InboxItem } from '../src/contracts.ts'
import Island, { InboxMessage, Load, NotificationInboxEvents, NotificationInboxNoDeps, RunAnswer } from '../src/ui/notifications.ts'
import { notificationsPanel } from '../src/ui-metadata.ts'

/**
 * The Notifications panel is the inbox plugin's own view (audit finding 3): the bell opens it as `notification-inbox`,
 * a panel kind this plugin contributes from its `./ui/notifications` island, so the page carries none of it while the
 * inbox is off.
 */

const empty = Locator.attr('id', 'inbox-empty')
const retry = Locator.attr('data-part', 'retry')

describe('the Notifications panel', () => {
  it('is the inbox plugin’s panel kind, drawn by its own island, counting the unread notices', () => {
    assert.deepInclude(notificationsPanel, { plugin: 'inbox', id: 'notification-inbox', multiple: false })
    assert.deepStrictEqual(notificationsPanel.source, { _tag: 'Island', module: '@maocode/inbox/ui/notifications' })
    assert.deepStrictEqual(notificationsPanel.badge, { operation: 'inbox.counts', field: 'unread', watch: 'inbox.watch' })
    assert.strictEqual(Island.events, NotificationInboxEvents)
  })

  // Writing-plugins rule 7: two panels of the kind (two windows) keep their own read and their own failure.
  it.effect('two panels keep their own state: a failed read in one leaves the other empty', () =>
    Effect.gen(function* () {
      const first = yield* HtmlScene.make(NotificationInboxNoDeps, {})
      const second = yield* HtmlScene.make(NotificationInboxNoDeps, {})
      first.resolve(Load, InboxMessage.LoadFailed({ message: 'The inbox could not be read.' }))
      second.resolve(Load, InboxMessage.Loaded({ items: [] }))
      first.expect(retry).toExist().expect(empty).toBeAbsent()
      second.expect(empty).toExist().expect(retry).toBeAbsent()
    }),
  )

  /** The one row of a question codex asked in "Docs style", as `inbox.list` hands it over. */
  const ask: InboxItem = {
    id: 'row-1',
    participant: { id: 'alice', kind: 'human', installation: null },
    thread: 'thread-1',
    runId: null,
    kind: 'needsApproval',
    needsYou: true,
    title: 'Which style should the docs use?',
    body: 'Which style should the docs use?\n- Concise: short pages\n- Detailed: every option',
    url: null,
    source: null,
    status: 'unread',
    createdAt: 0,
    updatedAt: 0,
    notification: {
      producer: 'agent-loop',
      kind: 'questions.asked',
      kindVersion: 1,
      eventId: 'q-1',
      severity: 'blocking',
      subject: { kind: 'question', id: 'q-1', thread: 'thread-1' },
      actions: [],
      groupKey: 'questions',
    },
    seenAt: null,
    archivedAt: null,
    snooze: null,
    expiresAt: null,
    resolvedAt: null,
    resolution: null,
    reason: 'codex asked you',
    threadTitle: 'Docs style',
    choices: [
      { label: 'Concise', command: 'questions.answer', input: { id: 'q-1', selected: ['Concise'] }, primary: false, quiet: false },
      { label: 'Detailed', command: 'questions.answer', input: { id: 'q-1', selected: ['Detailed'] }, primary: false, quiet: false },
    ],
  }

  it.effect('an ask reads its question, then where and who asked, and answers in place with one choice, never a dumped body', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(NotificationInboxNoDeps, {})
      s.resolve(Load, InboxMessage.Loaded({ items: [ask] }))
      const row = Locator.attr('data-inbox-item', 'row-1')
      s.expect(Locator.inside(row, Locator.attr('data-part', 'title'))).toHaveText('Which style should the docs use?')
      s.expect(Locator.inside(row, Locator.attr('data-part', 'thread'))).toHaveText('Docs style')
      s.expect(Locator.inside(row, Locator.attr('data-part', 'state'))).toHaveText('codex asked you')
      s.expect(Locator.inside(row, Locator.attr('data-part', 'evidence'))).toBeAbsent()
      s.expect(Locator.text('- Concise: short pages')).toBeAbsent()
      s.expect(Locator.inside(row, Locator.attr('data-part', 'choices'))).toHaveText('ConciseDetailed')
      s.click(Locator.attr('data-choice', 'Concise'))
      s.expectHas(RunAnswer.make({ operation: 'questions.answer', input: { id: 'q-1', selected: ['Concise'] }, notice: 'Answered · Concise' }))
      s.resolve(RunAnswer, InboxMessage.Decided({ notice: 'Answered · Concise' }))
      s.resolve(Load, InboxMessage.Loaded({ items: [] }))
    }),
  )
})
