import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { Effect, Schema, type Scope } from 'effect'
import { backlogCreate, backlogList, backlogReorder, backlogUpdate, Item } from '../src/contracts.ts'
import { scratch, session } from './harness.ts'

/**
 * Linear's issue properties on a backlog item (plugins/backlog/README.md L4, L10, L11): an estimate in points, a
 * due day, and the shared manual order a board drag writes through `backlog.reorder`.
 */

const live = <A, E>(name: string, body: () => Effect.Effect<A, E, Scope.Scope | NodeServices.NodeServices>) =>
  it.live(name, () => Effect.scoped(Effect.provide(body(), NodeServices.layer)))

describe('item properties', () => {
  it('an item stored before estimate, dueOn and rank existed still decodes, with none of them set', () => {
    const stored = {
      id: 'k3f9',
      title: 'Old item',
      body: '',
      status: 'todo',
      priority: 'none',
      tags: [],
      assignee: null,
      parent: null,
      project: null,
      attention: 'none',
      attentionNote: null,
      links: [],
      claim: null,
      external: null,
      budgetMicros: null,
      revision: 0,
      createdBy: { id: 'web-dev', kind: 'human' },
      createdAt: 1,
      updatedAt: 1,
    }
    const item = Schema.decodeUnknownSync(Schema.fromJsonString(Item))(JSON.stringify(stored))
    assert.strictEqual(item.estimate, null)
    assert.strictEqual(item.dueOn, null)
    assert.strictEqual(item.rank, 0)
  })

  live('estimate and due day are set on create, changed and cleared on update; a bad day is refused', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* session(
        { home: dirs.home, workspace: dirs.workspace },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const item = yield* kernel.invoke(backlogCreate, { title: 'Sized', estimate: 3, dueOn: '2026-12-24' })
          assert.strictEqual(item.estimate, 3)
          assert.strictEqual(item.dueOn, '2026-12-24')
          const changed = yield* kernel.invoke(backlogUpdate, { id: item.id, estimate: 8, dueOn: null })
          assert.strictEqual(changed.estimate, 8)
          assert.strictEqual(changed.dueOn, null)
          const cleared = yield* kernel.invoke(backlogUpdate, { id: item.id, estimate: null })
          assert.strictEqual(cleared.estimate, null)
          const refused = yield* Effect.flip(kernel.invokeEncoded(backlogUpdate.id, { id: item.id, dueOn: '24/12/2026' }))
          assert.strictEqual(refused._tag, 'InvalidInput', 'a due day is YYYY-MM-DD')
        }),
      )
    }),
  )

  live('reorder puts the moved items after the anchor, in their order, and the list reads them back in that order', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* session(
        { home: dirs.home, workspace: dirs.workspace },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const a = yield* kernel.invoke(backlogCreate, { title: 'a', status: 'todo' })
          const b = yield* kernel.invoke(backlogCreate, { title: 'b', status: 'todo' })
          const c = yield* kernel.invoke(backlogCreate, { title: 'c', status: 'todo' })
          const d = yield* kernel.invoke(backlogCreate, { title: 'd', status: 'todo' })
          const manual = (items: ReadonlyArray<Item>) =>
            items
              .toSorted((left, right) => left.rank - right.rank)
              .map(each => each.title)
              .join('')
          const first = yield* kernel.invoke(backlogReorder, { ids: [a.id, b.id, c.id, d.id], after: null })
          assert.strictEqual(manual(first), 'abcd', 'the moved items come back in the order given')
          yield* kernel.invoke(backlogReorder, { ids: [d.id, a.id], after: b.id })
          assert.strictEqual(manual((yield* kernel.invoke(backlogList, {})).items), 'bdac', 'd then a land right after b')
          yield* kernel.invoke(backlogReorder, { ids: [c.id], after: null })
          assert.strictEqual(manual((yield* kernel.invoke(backlogList, {})).items), 'cbda', 'no anchor is the top')
          const self = yield* Effect.flip(kernel.invoke(backlogReorder, { ids: [c.id], after: c.id }))
          assert.strictEqual(self._tag, 'ItemInvalid', 'an item is never placed after itself')
        }),
      )
    }),
  )
})

describe('list search', () => {
  // The composer's `@b:k3f9` and the palette's `b:k3f9` search `backlog.list` with what was typed: an item's ref finds it.
  live('finds an item by its ref, with or without `b:`, as well as by its title and body', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* session(
        { home: dirs.home, workspace: dirs.workspace },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const item = yield* kernel.invoke(backlogCreate, { title: 'Ship the strip', body: 'the release notes' })
          yield* kernel.invoke(backlogCreate, { title: 'Another one' })
          const found = (search: string) => kernel.invoke(backlogList, { search }).pipe(Effect.map(board => board.items.map(each => each.id)))
          assert.deepStrictEqual(yield* found(item.id), [item.id])
          assert.deepStrictEqual(yield* found(`b:${item.id.toUpperCase()}`), [item.id])
          assert.deepStrictEqual(yield* found('STRIP'), [item.id])
          assert.deepStrictEqual(yield* found('release notes'), [item.id])
        }),
      )
    }),
  )
})
