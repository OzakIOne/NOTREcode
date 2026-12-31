import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import { withInvocation } from '@notrecode/kernel/invocation'
import type { KernelShape } from '@notrecode/kernel/kernel-service'
import { temporaryDatabase } from '@notrecode/storage-test/database'
import { agent, human } from '@notrecode/kernel-test/invocation'
import { sharedPanelsSet } from '@notrecode/runtime-contracts/shared-panel-feed'
import { sharedPanelsPlugin } from '@notrecode/shared-panels'
import { sharedPanelsGet } from '@notrecode/shared-panels/contracts'
import { threadsPlugin } from '@notrecode/threads'
import { type MessagePart, messagesSend, threadsCreate } from '@notrecode/threads/contracts'
import { Effect, type Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import { CardKey } from '../src/card-key.ts'
import { notreuiCardOpen, replyPartKind } from '../src/contracts.ts'
import { notreuiPlugin } from '../src/plugin.ts'

/**
 * A card's values are shared panels: the send of a message answers, locks and closes cards, a page only sets the values
 * a person may change, and a card kept by an older version is copied into its panel the first time it opens.
 */

const alice = human('alice')
const bot = agent('bot')

const booking = 'root = Card("Book seats", [Stepper("Seats", $n, 1, 8), Input("Code", $code, "", {type: "password"}), Button("Book", reply("Book"))])'
const lunch = 'root = Card("Lunch", [Toggle("Vegan", $vegan)])\n$vegan = false'

const withCards = Effect.gen(function* () {
  const kernel = yield* makeKernelWithBus([threadsPlugin, sharedPanelsPlugin(), notreuiPlugin()])
  const thread = (yield* kernel.invoke(threadsCreate, { title: 'booking' }).pipe(withInvocation(alice))).id
  yield* kernel
    .invoke(messagesSend, { thread, parts: [{ _tag: 'Text', text: `Here.\n\n<!--notreui\n${booking}\n-->\n\n<!--notreui\n${lunch}\n-->` }] })
    .pipe(withInvocation(bot))

  return { kernel, thread, booking: yield* CardKey.of(booking, null), lunch: yield* CardKey.of(lunch, null) }
})

const send = (kernel: KernelShape, thread: string, text: string, extra: ReadonlyArray<MessagePart> = []) =>
  kernel.invoke(messagesSend, { thread, parts: [{ _tag: 'Text', text }, ...extra] }).pipe(withInvocation(alice))

const reply = (cardKey: string, label: string, once: boolean): MessagePart => ({ _tag: 'Extension', kind: replyPartKind, data: { cardKey, label, once } })

const valuesOf = (kernel: KernelShape, thread: string, kind: string, panel: string) =>
  kernel.invoke(sharedPanelsGet, { thread, kind, panel }).pipe(
    withInvocation(alice),
    Effect.map(read => read.panels[0]?.values ?? {}),
  )

let count = 0
const setOn = (kernel: KernelShape, thread: string, card: string, changes: ReadonlyArray<{ readonly key: string; readonly value: Schema.Json }>) => {
  count += 1
  return kernel.invoke(sharedPanelsSet, { thread, kind: 'notreui-card', id: card, changes, write: { client: 'page', count } }).pipe(withInvocation(alice))
}
const refusedOn = (...input: Parameters<typeof setOn>) => Effect.flip(setOn(...input))

describe('a card in its shared panel', () => {
  it.effect('a reply answers its card and, in once mode, locks it; the person`s own message closes every card still open', () =>
    Effect.gen(function* () {
      const { kernel, thread, booking, lunch } = yield* withCards
      yield* send(kernel, thread, 'Book', [reply(booking, 'Book', true)])
      assert.deepStrictEqual(yield* valuesOf(kernel, thread, 'notreui-card', booking), { answered: ['Book'], locked: true })
      assert.deepStrictEqual(yield* valuesOf(kernel, thread, 'notreui-card', lunch), {}, 'a card`s reply closes no card')

      yield* send(kernel, thread, 'Actually, two of us')
      assert.deepStrictEqual(yield* valuesOf(kernel, thread, 'notreui-card', lunch), { closed: true })
      assert.strictEqual((yield* valuesOf(kernel, thread, 'notreui-card', booking))['closed'], true)
    }).pipe(Effect.scoped, Effect.provide(temporaryDatabase('notreui-card-panel.db')), Effect.provide(NodeServices.layer)),
  )

  it.effect('a page sets values, never the answer, the lock, the close or what a password field holds', () =>
    Effect.gen(function* () {
      const { kernel, thread, booking } = yield* withCards
      for (const change of [
        { key: 'answered', value: ['Book'] },
        { key: 'locked', value: true },
        { key: 'closed', value: true },
        { key: 'var/code', value: '1234' },
      ]) {
        const refused = yield* refusedOn(kernel, thread, booking, [change])
        assert.strictEqual(refused._tag === 'SharedPanelRefused' ? refused.reason : refused._tag, 'bad-value', change.key)
      }
      yield* setOn(kernel, thread, booking, [{ key: 'var/n', value: 3 }])
      assert.deepStrictEqual(yield* valuesOf(kernel, thread, 'notreui-card', booking), { 'var/n': 3 })
    }).pipe(Effect.scoped, Effect.provide(temporaryDatabase('notreui-card-page.db')), Effect.provide(NodeServices.layer)),
  )

  it.effect('an answered card takes nothing new until Change, and a closed one nothing at all', () =>
    Effect.gen(function* () {
      const { kernel, thread, booking } = yield* withCards
      yield* send(kernel, thread, 'Book', [reply(booking, 'Book', true)])
      const locked = yield* refusedOn(kernel, thread, booking, [{ key: 'var/n', value: 4 }])
      assert.strictEqual(locked._tag === 'SharedPanelRefused' ? locked.reason : locked._tag, 'condition')

      yield* setOn(kernel, thread, booking, [{ key: 'locked', value: false }])
      yield* setOn(kernel, thread, booking, [{ key: 'var/n', value: 4 }])
      assert.deepStrictEqual(yield* valuesOf(kernel, thread, 'notreui-card', booking), { answered: ['Book'], locked: false, 'var/n': 4 })

      yield* send(kernel, thread, 'Never mind')
      for (const change of [
        { key: 'var/n', value: 5 },
        { key: 'locked', value: false },
      ]) {
        const closed = yield* refusedOn(kernel, thread, booking, [change])
        assert.strictEqual(closed._tag === 'SharedPanelRefused' ? closed.reason : closed._tag, 'condition', change.key)
      }
    }).pipe(Effect.scoped, Effect.provide(temporaryDatabase('notreui-card-closed.db')), Effect.provide(NodeServices.layer)),
  )

  it.effect('a card kept by an older version is copied into its panels the first time it opens, and only then', () =>
    Effect.gen(function* () {
      const { kernel, thread, booking } = yield* withCards
      const sql = yield* SqlClient.SqlClient
      yield* sql`INSERT INTO notreui_cards (thread_id, card_key, card, locked, answered, revision, updated_at)
          VALUES (${thread}, ${booking}, ${JSON.stringify({ vars: { n: 2 }, initials: { n: 1 } })}, 1, ${JSON.stringify(['Book'])}, 3, 0)`
      yield* sql`INSERT INTO notreui_shared (thread_id, shared, updated_at) VALUES (${thread}, ${JSON.stringify({ vars: { team: 'blue' }, initials: {} })}, 0)`

      assert.deepStrictEqual(yield* kernel.invoke(notreuiCardOpen, { threadId: thread, cardKey: booking }).pipe(withInvocation(alice)), { shared: true })
      assert.deepStrictEqual(yield* valuesOf(kernel, thread, 'notreui-card', booking), { 'var/n': 2, locked: true, answered: ['Book'] })
      assert.deepStrictEqual(yield* valuesOf(kernel, thread, 'notreui-thread', 'vars'), { 'var/team': 'blue' })

      yield* setOn(kernel, thread, booking, [{ key: 'locked', value: false }])
      yield* kernel.invoke(notreuiCardOpen, { threadId: thread, cardKey: booking }).pipe(withInvocation(alice))
      assert.strictEqual((yield* valuesOf(kernel, thread, 'notreui-card', booking))['locked'], false, 'a panel that holds values is left as it is')
    }).pipe(Effect.scoped, Effect.provide(temporaryDatabase('notreui-card-open.db')), Effect.provide(NodeServices.layer)),
  )
})
