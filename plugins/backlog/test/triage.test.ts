import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Kernel } from '@notrecode/kernel'
import type { ScriptedTurn } from '@notrecode/models'
import type { ModelRequest } from '@notrecode/models/contracts'
import { Effect, type Scope } from 'effect'
import { backlogCapture, backlogCreate, backlogGet, backlogTriage } from '../src/contracts.ts'
import { scratch, session } from './harness.ts'

/**
 * Brain dumps (plugins/backlog/README.md D1, D3, L13–L14): `backlog.capture` turns a text into inbox items with
 * dshfiles' grammar, and `backlog.triage` moves what is ready out of the inbox — by rules for free, or with the judge
 * (`decide.ask`) when the board opts in. Triage never touches a field a person set and never closes a duplicate.
 */

const live = <A, E>(name: string, body: () => Effect.Effect<A, E, Scope.Scope | NodeServices.NodeServices>) =>
  // Boots the local runtime (SQLite, every built-in); the judge case runs a scripted model turn.
  it.live(name, () => Effect.scoped(Effect.provide(body(), NodeServices.layer)), 30_000)

const asksTriage = (request: ModelRequest) => request.messages.some(message => message.role === 'user' && message.content.includes('actionable work'))

describe('capture and triage', () => {
  live('a captured list lands in the inbox, one item per entry; triage moves the prioritised task to todo and flags a duplicate', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* session(
        { home: dirs.home, workspace: dirs.workspace },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const existing = yield* kernel.invoke(backlogCreate, { title: 'Port the feed', status: 'todo' })
          const captured = yield* kernel.invoke(backlogCapture, { text: '- bug: login fails !1 #web\n- idea: dark board\n- todo: port the FEED' })
          assert.deepStrictEqual(
            captured.map(item => [item.status, item.title, item.priority, item.tags.join(',')]),
            [
              ['inbox', 'login fails', 'urgent', 'bug,web'],
              ['inbox', 'dark board', 'none', 'idea'],
              ['inbox', 'port the FEED', 'none', 'task'],
            ],
          )
          const report = yield* kernel.invoke(backlogTriage, { ids: captured.map(item => item.id) })
          const [bug, idea, duplicate] = captured
          assert.isDefined(bug)
          assert.isDefined(idea)
          assert.isDefined(duplicate)
          assert.deepStrictEqual(
            report.map(entry => [entry.id, entry.outcome]),
            [
              [bug.id, 'accepted'],
              [idea.id, 'kept'],
              [duplicate.id, 'duplicate'],
            ],
          )
          assert.strictEqual((yield* kernel.invoke(backlogGet, { id: bug.id })).item.status, 'todo', 'a prioritised bug leaves the inbox')
          const flagged = (yield* kernel.invoke(backlogGet, { id: duplicate.id })).item
          assert.strictEqual(flagged.status, 'inbox', 'a suspected duplicate is never closed')
          assert.strictEqual(flagged.attention, 'needs-input')
          assert.include(flagged.attentionNote ?? '', `b:${existing.id}`)
          assert.isTrue(flagged.links.some(link => link.type === 'item' && link.target === existing.id && link.relation === 'related'))
        }),
      )
    }),
  )

  live('a preview suggests without writing, a dismissed suggestion stays dismissed until the item changes, and apply still writes', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* session(
        { home: dirs.home, workspace: dirs.workspace },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const [bug, idea] = yield* kernel.invoke(backlogCapture, { text: '- bug: login fails !2\n- idea: dark board' })
          assert.isDefined(bug)
          assert.isDefined(idea)
          const preview = yield* kernel.invoke(backlogTriage, { mode: 'preview' })
          assert.deepStrictEqual(
            preview.map(entry => [entry.id, entry.outcome, entry.reason]),
            [
              [bug.id, 'accepted', 'a high bug'],
              [idea.id, 'kept', 'a note, idea or question stays in the inbox'],
            ],
          )
          assert.strictEqual((yield* kernel.invoke(backlogGet, { id: bug.id })).item.status, 'inbox', 'a preview writes nothing')
          const dismissed = yield* kernel.invoke(backlogTriage, { ids: [bug.id], mode: 'dismiss' })
          assert.deepStrictEqual(
            dismissed.map(entry => [entry.id, entry.outcome]),
            [[bug.id, 'skipped']],
          )
          const after = yield* kernel.invoke(backlogTriage, { ids: [bug.id], mode: 'preview' })
          assert.deepStrictEqual(
            after.map(entry => [entry.outcome, entry.reason]),
            [['skipped', 'suggestion dismissed']],
          )
          assert.strictEqual((yield* kernel.invoke(backlogGet, { id: bug.id })).item.status, 'inbox', 'a dismissal leaves the item where it was')
          const applied = yield* kernel.invoke(backlogTriage, { ids: [bug.id] })
          assert.deepStrictEqual(
            applied.map(entry => entry.outcome),
            ['accepted'],
            'an explicit apply still accepts: the dismissal silences suggestions, not the person',
          )
          assert.strictEqual((yield* kernel.invoke(backlogGet, { id: bug.id })).item.status, 'todo')
        }),
      )
    }),
  )

  live('with triage on decide, the judge accepts an actionable capture the rules would keep; capture triages on its own', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const requests: Array<ModelRequest> = []
      const judge = (request: ModelRequest): ScriptedTurn => {
        requests.push(request)
        return { text: [asksTriage(request) ? '{"verdict":"pass","reason":"a concrete change"}' : 'ok'] }
      }
      yield* session(
        { home: dirs.home, workspace: dirs.workspace, backlog: { triage: 'decide' }, turns: [judge, judge] },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const [item] = yield* kernel.invoke(backlogCapture, { text: 'Rename the board header to Backlog' })
          assert.isDefined(item)
          const after = (yield* kernel.invoke(backlogGet, { id: item.id })).item
          assert.strictEqual(after.status, 'todo', 'the judge read it as work, so it left the inbox')
          assert.lengthOf(requests.filter(asksTriage), 1, 'one question per capture')
        }),
      )
    }),
  )
})
