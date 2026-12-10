import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import type { InboxItem } from '../src/contracts.ts'
import { IslandEvents } from '@maocode/web-plugin'
import Island, { InboxMessage, Load, NotificationInboxEvents, NotificationInboxNoDeps, RunAnswer } from '../src/ui/notifications.ts'
import { notificationsPanel } from '../src/ui-metadata.ts'
import { buttonClasses } from '@maocode/web-plugin/button-classes'

const holding = (className: string) => new RegExp(className.replaceAll(/[.*+?^${}()|[\]\\]/gu, '\\$&'), 'u')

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
    actor: 'codex',
    threadTitle: 'Docs style',
    choices: [
      { label: 'Concise', command: 'questions.answer', input: { id: 'q-1', selected: ['Concise'] }, primary: false, quiet: false, hint: 'Short pages' },
      { label: 'Detailed', command: 'questions.answer', input: { id: 'q-1', selected: ['Detailed'] }, primary: false, quiet: false },
    ],
    answers: [
      { label: 'Skip', command: 'runs.approve', input: { runId: 'run-1' }, primary: false, quiet: true, hint: 'The agent continues without an answer' },
    ],
  }

  it.effect('an ask reads its question, then where and who asked, and answers in place with one choice, never a dumped body', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(NotificationInboxNoDeps, {})
      s.resolve(Load, InboxMessage.Loaded({ items: [ask] }))
      const row = Locator.attr('data-inbox-item', 'row-1')
      s.expect(Locator.inside(row, Locator.attr('data-part', 'title'))).toHaveText('Which style should the docs use?')
      s.expect(Locator.inside(row, Locator.attr('data-part', 'thread'))).toHaveText('Docs style')
      // Who asked is a muted fact of the meta line, not a link.
      s.expect(Locator.inside(row, Locator.attr('data-part', 'reason'))).toHaveText('codex asked you')
      s.expect(Locator.inside(row, Locator.tag('a'))).toBeAbsent()
      s.expect(Locator.inside(row, Locator.attr('data-part', 'evidence'))).toBeAbsent()
      s.expect(Locator.text('- Concise: short pages')).toBeAbsent()
      s.expect(Locator.inside(row, Locator.attr('data-part', 'choices'))).toHaveText('ConciseShort pagesDetailedSkip')
      // Codex-ask15: the page is titled once, with no helper line under it (the inbox's own term, the bell's word).
      s.expect(Locator.text('Notices and questions that wait for you.')).toBeAbsent()
      s.click(Locator.attr('data-choice', 'Concise'))
      s.expectHas(RunAnswer.make({ operation: 'questions.answer', input: { id: 'q-1', selected: ['Concise'] }, notice: 'Answered · Concise' }))
      s.resolve(RunAnswer, InboxMessage.Decided({ notice: 'Answered · Concise' }))
      s.resolve(Load, InboxMessage.Loaded({ items: [] }))
    }),
  )

  // Codex-ask13: a chip keeps its hint under its label and says what a press does; the dot and who asks lead the row.
  it.effect('an ask chip keeps its hint under its label, names its answer to a reader with no tooltip, and the unread dot and avatar lead', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(NotificationInboxNoDeps, {})
      s.resolve(Load, InboxMessage.Loaded({ items: [ask] }))
      const concise = Locator.attr('data-choice', 'Concise')
      s.expect(Locator.inside(concise, Locator.attr('data-part', 'choice-label'))).toHaveText('Concise')
      s.expect(Locator.inside(concise, Locator.attr('data-part', 'choice-hint'))).toHaveText('Short pages')
      s.expect(Locator.inside(Locator.attr('data-choice', 'Detailed'), Locator.attr('data-part', 'choice-hint'))).toBeAbsent()
      // Council round 9 (codex-ask18): the chip already names its answer, so no bubble repeats it over the next row.
      s.expect(concise).toHaveAttribute('data-tip', false)
      s.expect(concise).toHaveAttribute('aria-label', 'Answer: Concise, Short pages')
      // Council round 7 (codex-ask16): the run card's choices and these chips are one style, the hint in the muted ink.
      s.expect(concise).toHaveAttribute('class', holding(buttonClasses.choice))
      s.expect(Locator.inside(concise, Locator.attr('data-part', 'choice-hint'))).toHaveAttribute('class', buttonClasses.choiceHint)
      const lead = Locator.inside(Locator.attr('data-inbox-item', 'row-1'), Locator.attr('data-part', 'lead'))
      s.expect(Locator.inside(lead, Locator.attr('data-part', 'unread'))).toExist()
      s.expect(Locator.inside(lead, Locator.attr('data-actor', 'codex'))).toHaveAttribute('data-maker', 'codex')
    }),
  )

  it.effect('the title of an ask opens its thread', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(NotificationInboxNoDeps, {})
      s.resolve(Load, InboxMessage.Loaded({ items: [ask] }))
      s.click(Locator.inside(Locator.attr('data-inbox-item', 'row-1'), Locator.attr('data-part', 'title'))).emitted(
        IslandEvents.RunCommand({ command: 'thread.open', input: { threadId: 'thread-1' } }),
      )
    }),
  )

  // Codex-ask12/13: the chips are the answer; Skip ends their row as a ghost button, its consequence in its tooltip,
  // and runs on one press, unconfirmed.
  it.effect('an ask with chips ends their row with a ghost Skip, its consequence in its tooltip, answered on one press', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(NotificationInboxNoDeps, {})
      s.resolve(Load, InboxMessage.Loaded({ items: [ask] }))
      const row = Locator.attr('data-inbox-item', 'row-1')
      s.expect(Locator.inside(row, Locator.attr('data-part', 'answers'))).toBeAbsent()
      const skip = Locator.inside(Locator.inside(row, Locator.attr('data-part', 'choices')), Locator.attr('data-answer', 'Skip'))
      s.expect(skip).toHaveAttribute('data-answer-style', 'ghost')
      // At least 32 px on a desktop, as the card's Skip.
      s.expect(skip).toHaveAttribute('class', holding(buttonClasses.ghost))
      s.expect(Locator.attr('data-answer', 'Skip')).toHaveAttribute('data-tip', 'The agent continues without an answer')
      s.click(Locator.attr('data-answer', 'Skip'))
      s.expectHas(RunAnswer.make({ operation: 'runs.approve', input: { runId: 'run-1' }, notice: 'Skip: done.' }))
      s.resolve(RunAnswer, InboxMessage.Decided({ notice: 'Skip: done.' }))
      s.resolve(Load, InboxMessage.Loaded({ items: [] }))
    }),
  )
})
