import { HtmlLocator, HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import type { Mail } from '../src/contracts.ts'
import { messagesPanel } from '../src/ui-metadata.ts'
import MessagesIsland, { LoadMessages, Messages, MessagesMessage, MessagesNoDeps, messagesUrl } from '../src/ui/messages.ts'

/** The Agent messages panel: one box of `agents.read` at a time, each mail with its state, the box in the panel's URL. */

const at = Date.UTC(2026, 11, 13, 12, 0, 0)

const mail = (over: Partial<Mail> & Pick<Mail, 'id' | 'body' | 'state'>): Mail => ({
  from: { id: 'agent:planner', kind: 'agent' },
  fromThread: 't-planner',
  to: 'agent:coder',
  toKind: 'agent',
  thread: 't-coder',
  agent: 'coder',
  replyTo: null,
  depth: 0,
  reason: null,
  messageId: null,
  runId: null,
  answerId: null,
  createdAt: at,
  deliveredAt: at,
  readAt: null,
  answeredAt: null,
  ...over,
})

const rows = [
  mail({ id: 'm1', body: 'Add a minimap.', state: 'answered', answeredAt: at }),
  mail({ id: 'm2', body: 'Review this.', state: 'refused', reason: 'Too many messages this hour.' }),
]

const row = (id: string) => Locator.attr('data-mail', id)
const box = (value: string) => Locator.attr('data-mail-box', value)

const opened = Effect.gen(function* () {
  const s = yield* HtmlScene.make(MessagesNoDeps, {})

  return s
    .resolve(messagesUrl.reading, messagesUrl.defaults)
    .expectExact(LoadMessages.make({ box: 'all' }))
    .resolve(LoadMessages, MessagesMessage.Loaded({ box: 'all', rows }))
})

describe('Agent messages panel', () => {
  it('is a panel kind of agent-mail drawn by its own island, one per panel', () => {
    assert.deepInclude(messagesPanel, {
      plugin: 'agent-mail',
      id: 'agent-mail.messages',
      multiple: true,
      source: { _tag: 'Island', module: '@notrecode/agent-mail/ui/messages' },
    })
    assert.strictEqual(MessagesIsland.component, Messages)
  })

  it.effect('scene: lists each mail with its state, and a refused one with why', () =>
    Effect.gen(function* () {
      const s = yield* opened
      s.expect(Locator.inside(row('m1'), Locator.attr('data-mail-state', 'answered')))
        .toHaveText('answered')
        .expect(Locator.attr('data-mail-route', 'm1'))
        .toHaveText('agent:planner → agent:coder')
        .expect(Locator.attr('data-mail-body', 'm2'))
        .toHaveText('Too many messages this hour.')
        .expect(Locator.attr('data-panel-count', '2'))
        .toExist()
    }),
  )

  it.effect('scene: a box reads that box and writes it to the URL', () =>
    Effect.gen(function* () {
      const s = yield* opened
      s.click(box('out'))
        .expectExact(messagesUrl.save({ box: 'out' }, 'push'), LoadMessages.make({ box: 'out' }))
        .resolve(messagesUrl.writing, undefined)
        .resolve(LoadMessages, MessagesMessage.Loaded({ box: 'out', rows: [] }))
        .expect(Locator.attr('data-mail-empty', ''))
        .toExist()
        .expect(row('m1'))
        .toBeAbsent()
    }),
  )

  it.effect('scene: a failed read says so with a Retry, and no empty state', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(MessagesNoDeps, {})
      s.resolve(messagesUrl.reading, { box: 'in' })
        .resolve(LoadMessages, MessagesMessage.Failed({ message: 'The messages could not be read (boom).' }))
        .expect(HtmlLocator.role('alert'))
        .toExist()
        .expect(Locator.attr('data-mail-empty', ''))
        .toBeAbsent()
        .click(HtmlLocator.role('button', { name: 'Retry' }))
        .expectExact(LoadMessages.make({ box: 'in' }))
        .resolve(LoadMessages, MessagesMessage.Loaded({ box: 'in', rows }))
        .expect(HtmlLocator.role('alert'))
        .toBeAbsent()
    }),
  )

  // Writing-plugins rule 7: two Agent messages panels keep their own box and rows.
  it.effect('two instances keep their own state: a box picked in one leaves the other alone', () =>
    Effect.gen(function* () {
      const first = yield* opened
      const second = yield* opened
      first
        .click(box('in'))
        .resolve(messagesUrl.writing, undefined)
        .resolve(LoadMessages, MessagesMessage.Loaded({ box: 'in', rows: [] }))
      first.expect(Locator.attr('data-agent-mail', 'in')).toExist().expect(row('m1')).toBeAbsent()
      second.expect(Locator.attr('data-agent-mail', 'all')).toExist().expect(row('m1')).toExist()
    }),
  )
})
