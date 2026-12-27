import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { messagesList, threadsGet, threadsList } from '@notrecode/threads/contracts'
import { projectsAdd } from '@notrecode/threads/projects'
import { Effect, FileSystem, Path, Schema, type Scope } from 'effect'
import { backlogClaim, backlogCreate, backlogGet, backlogStart, backlogStartSelection, backlogUpdate, type Item } from '../src/contracts.ts'
import { as, scratch, scriptedRoute, session } from './harness.ts'

const live = <A, E>(name: string, body: () => Effect.Effect<A, E, Scope.Scope | NodeServices.NodeServices | Path.Path>) =>
  it.live(name, () => Effect.scoped(Effect.provide(body(), NodeServices.layer)))

const attempts = (item: Item) => item.links.filter(link => link.type === 'thread' && link.relation === 'attempt').map(link => link.target)

/**
 * `budgets.list` as this case reads it, decoded here rather than through `@notrecode/budgets/contracts`: the backlog
 * asks the kernel by id, and the plugin's package is not a dependency of this one.
 */
const BudgetsListed = Schema.Array(Schema.Struct({ budget: Schema.Struct({ subject: Schema.optionalKey(Schema.String), limit: Schema.Number }) }))
const decodeBudgets = Schema.decodeUnknownEffect(BudgetsListed)

/** The text of a thread's first message, as `messages.list` answers it. */
const firstMessage = (threadId: string) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const listed = yield* kernel.invoke(messagesList, { thread: threadId, limit: 1 })
    const first = listed.messages[0]

    return (first?.parts ?? []).flatMap(part => (part._tag === 'Text' ? [part.text] : [])).join('\n')
  })

/**
 * Starting from a selection (owner ask `ask00055`): one thread for each item, or one thread for all of them, on one route.
 * The rule lives in `backlog.startSelection`, so these cases drive it as the CLI and an agent do, on the same real
 * implementation the board calls: a scripted model, real threads, real claims, no mock.
 */
describe('backlog.startSelection starts a pick', () => {
  live('one thread for each item: each item gets its own thread, run and claim', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* session(
        { home: dirs.home, workspace: dirs.workspace, turns: [{ text: ['done'] }, { text: ['done'] }] },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const first = yield* kernel.invoke(backlogCreate, { title: 'First', status: 'todo' })
          const second = yield* kernel.invoke(backlogCreate, { title: 'Second', status: 'todo' })
          const started = yield* kernel.invoke(backlogStartSelection, { ids: [first.id, second.id], route: scriptedRoute })
          assert.strictEqual(started.mode, 'each')
          assert.lengthOf(started.threads, 2, 'one thread for each item')
          assert.deepStrictEqual(started.started, [first.id, second.id])
          assert.deepStrictEqual(started.failed, [])
          assert.notStrictEqual(started.threads[0]?.threadId, started.threads[1]?.threadId, 'two threads, never one')
          const [one, two] = yield* Effect.forEach([first.id, second.id], id => kernel.invoke(backlogGet, { id }))
          assert.deepStrictEqual(attempts(one!.item), [started.threads[0]?.threadId], 'each item links its own attempt')
          assert.deepStrictEqual(attempts(two!.item), [started.threads[1]?.threadId])
        }),
      )
    }),
  )

  live('one thread for all: its first message names every item, and every item is linked to it', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* session(
        { home: dirs.home, workspace: dirs.workspace, turns: [{ text: ['done'] }] },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const first = yield* kernel.invoke(backlogCreate, { title: 'Fix the login', status: 'todo' })
          const second = yield* kernel.invoke(backlogCreate, { title: 'Name the project', status: 'todo' })
          const started = yield* kernel.invoke(backlogStartSelection, { ids: [first.id, second.id], mode: 'one', route: scriptedRoute })
          assert.strictEqual(started.mode, 'one')
          assert.lengthOf(started.threads, 1, 'one thread for all of them')
          const [thread] = started.threads
          assert.deepStrictEqual(thread?.items, [first.id, second.id])
          const message = yield* firstMessage(thread?.threadId ?? '')
          assert.include(message, `b:${first.id} Fix the login`, 'the first message names each item with its ref and title')
          assert.include(message, `b:${second.id} Name the project`)
          const [one, two] = yield* Effect.forEach([first.id, second.id], id => kernel.invoke(backlogGet, { id }))
          assert.deepStrictEqual(attempts(one!.item), [thread?.threadId], 'every item links the one thread the way a single start does')
          assert.deepStrictEqual(attempts(two!.item), [thread?.threadId])
          assert.deepStrictEqual(
            two!.item.links.filter(link => link.type === 'run').map(link => link.target),
            one!.item.links.filter(link => link.type === 'run').map(link => link.target),
            'and the same run',
          )
        }),
      )
    }),
  )

  live('a start that fails in the middle does not stop the others, and the answer names which failed and why', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* session(
        { home: dirs.home, workspace: dirs.workspace, turns: [{ text: ['done'] }, { text: ['done'] }] },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const first = yield* kernel.invoke(backlogCreate, { title: 'Starts', status: 'todo' })
          const blocked = yield* kernel.invoke(backlogCreate, { title: 'Waits on another', status: 'todo' })
          const third = yield* kernel.invoke(backlogCreate, { title: 'Starts too', status: 'todo' })
          const blocker = yield* kernel.invoke(backlogCreate, { title: 'The blocker', status: 'todo' })
          // The middle item waits on an open blocker, so its own start is refused while the others still start.
          yield* kernel.invoke(backlogUpdate, { id: blocked.id, addLinks: [{ type: 'item', target: blocker.id, relation: 'depends-on' }] })
          const started = yield* kernel.invoke(backlogStartSelection, { ids: [first.id, blocked.id, third.id], route: scriptedRoute })
          assert.deepStrictEqual(started.started, [first.id, third.id], 'the others still start')
          assert.deepStrictEqual(
            started.failed.map(entry => entry.id),
            [blocked.id],
            'the item that could not start is named',
          )
          assert.include(started.failed[0]?.message ?? '', 'not ready', 'with why')
          assert.include(started.failed[0]?.hint ?? '', `b:${blocker.id}`, 'and what to do next')
          assert.lengthOf(started.threads, 2, 'two threads started, and no third')
          assert.isNull((yield* kernel.invoke(backlogGet, { id: blocked.id })).item.claim, 'the item that failed keeps no claim')
        }),
      )
    }),
  )

  live('a repeated press starts nothing twice', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* session(
        { home: dirs.home, workspace: dirs.workspace, turns: [{ text: ['done'] }, { text: ['done'] }] },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const first = yield* kernel.invoke(backlogCreate, { title: 'Once', status: 'todo' })
          const second = yield* kernel.invoke(backlogCreate, { title: 'Also once', status: 'todo' })
          const threadsBefore = (yield* kernel.invoke(threadsList, {})).threads.length
          const press = kernel.invoke(backlogStartSelection, { ids: [first.id, second.id], route: scriptedRoute })
          const started = yield* press.pipe(as({ id: 'agent:alice', kind: 'agent' }))
          const again = yield* press.pipe(as({ id: 'agent:alice', kind: 'agent' }))
          assert.lengthOf(started.threads, 2)
          assert.lengthOf(again.threads, 0, 'the second press starts no thread')
          assert.deepStrictEqual(
            again.failed.map(entry => entry.id),
            [first.id, second.id],
            'it names the items it could not start',
          )
          assert.lengthOf((yield* kernel.invoke(threadsList, {})).threads, threadsBefore + 2, 'two threads in all, never four')
        }),
      )
    }),
  )

  // The reviewer's find: a claim written item by item left the first item held when the second one was refused.
  live('one thread for all is all or none: a blocked item refuses the thread, and no claim or slot is left behind', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* session(
        { home: dirs.home, workspace: dirs.workspace, turns: [{ text: ['done'] }] },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const blocker = yield* kernel.invoke(backlogCreate, { title: 'Blocker', status: 'todo' })
          const first = yield* kernel.invoke(backlogCreate, { title: 'First', status: 'todo' })
          const second = yield* kernel.invoke(backlogCreate, { title: 'Second', status: 'todo' })
          yield* kernel.invoke(backlogUpdate, { id: second.id, addLinks: [{ type: 'item', target: blocker.id, relation: 'depends-on' }] })
          const before = (yield* kernel.invoke(threadsList, {})).threads.length

          const refused = yield* Effect.flip(kernel.invoke(backlogStartSelection, { ids: [first.id, second.id], mode: 'one', route: scriptedRoute }))
          assert.strictEqual(refused._tag, 'TransitionRefused', 'the second item is not ready')
          assert.strictEqual((yield* kernel.invoke(threadsList, {})).threads.length, before, 'and no thread was created')

          const held = (yield* kernel.invoke(backlogGet, { id: first.id })).item
          assert.isNull(held.claim, 'the first item is not left claimed until its lease ends')
          assert.notInclude(
            held.links.map(link => link.type),
            'host',
            'and holds no slot on a host for a thread that never started',
          )
          assert.strictEqual(held.status, 'todo', 'and did not move')
        }),
      )
    }),
  )

  // The reviewer's find: the claims were written one item at a time, so a conflict on the last item left the earlier
  // ones held until their lease ended, marked blocked, with a history line for a start that never happened.
  live('one thread for all is all or none: a claim taken on the last item refuses the start, and the items before it stay untouched', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* session(
        { home: dirs.home, workspace: dirs.workspace, turns: [{ text: ['done'] }] },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const first = yield* kernel.invoke(backlogCreate, { title: 'First', status: 'todo' })
          const second = yield* kernel.invoke(backlogCreate, { title: 'Second', status: 'todo' })
          const taken = yield* kernel.invoke(backlogCreate, { title: 'Already running', status: 'todo' })
          // Another agent is on the last item: a live claim means one attempt owns it, and the start may not take it.
          yield* kernel.invoke(backlogClaim, { id: taken.id }).pipe(as({ id: 'agent:alice', kind: 'agent' }))
          const before = yield* Effect.forEach([first.id, second.id], id => kernel.invoke(backlogGet, { id }))
          const threadsBefore = (yield* kernel.invoke(threadsList, {})).threads.length

          const refused = yield* Effect.flip(kernel.invoke(backlogStartSelection, { ids: [first.id, second.id, taken.id], mode: 'one', route: scriptedRoute }))
          assert.strictEqual(refused._tag, 'ClaimConflict', 'the last item is claimed by another agent')
          if (refused._tag === 'ClaimConflict') assert.strictEqual(refused.id, taken.id, 'and the refusal names it')
          assert.strictEqual((yield* kernel.invoke(threadsList, {})).threads.length, threadsBefore, 'and no thread was created')

          const after = yield* Effect.forEach([first.id, second.id], id => kernel.invoke(backlogGet, { id }))
          after.forEach((each, index) => {
            assert.isNull(each.item.claim, 'an item before the taken one keeps no claim')
            assert.strictEqual(each.item.attention, 'none', 'and is not marked blocked')
            assert.notInclude(
              each.item.links.map(link => link.type),
              'host',
              'and holds no slot',
            )
            assert.strictEqual(each.item.status, 'todo', 'and did not move')
            assert.lengthOf(each.activity, before[index]?.activity.length ?? 0, 'and gained no history line')
          })
        }),
      )
    }),
  )

  // The reviewer's find: one thread for several items counted every item against the host's slots.
  live('one thread for all holds one slot: with the local cap at 1, two items start in one thread', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* session(
        { home: dirs.home, workspace: dirs.workspace, backlog: { slots: { local: 1 } }, turns: [{ text: ['done'] }] },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const first = yield* kernel.invoke(backlogCreate, { title: 'First', status: 'todo' })
          const second = yield* kernel.invoke(backlogCreate, { title: 'Second', status: 'todo' })
          const started = yield* kernel.invoke(backlogStartSelection, { ids: [first.id, second.id], mode: 'one', route: scriptedRoute })
          assert.lengthOf(started.threads, 1, 'one thread, so the one slot the cap allows takes it')
          const [thread] = started.threads
          const [one, two] = yield* Effect.forEach([first.id, second.id], id => kernel.invoke(backlogGet, { id }))
          assert.deepStrictEqual(attempts(one!.item), [thread?.threadId])
          assert.deepStrictEqual(attempts(two!.item), [thread?.threadId], 'both items are the one attempt')
        }),
      )
    }),
  )

  // The reviewer's find: only the first budget capped the thread, so the others' were ignored without a word.
  live('one thread for all carries the sum of the budgets its items name', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      // The budgets plugin loads once the installation defines a budget; the case then reads what the start wrote there.
      yield* fs.makeDirectory(dirs.home, { recursive: true })
      yield* fs.writeFileString(
        path.join(dirs.home, 'config.json'),
        JSON.stringify({
          plugins: {
            builtin: {
              budgets: {
                enabled: true,
                config: {
                  budgets: [{ id: 'installation-cap', scope: 'installation', metric: 'costMicros', window: 'total', limit: 9_000_000 }],
                },
              },
            },
          },
        }),
      )
      yield* session(
        { home: dirs.home, workspace: dirs.workspace, turns: [{ text: ['done'] }] },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const first = yield* kernel.invoke(backlogCreate, { title: 'First', status: 'todo', budgetMicros: 1_000_000 })
          const second = yield* kernel.invoke(backlogCreate, { title: 'Second', status: 'todo', budgetMicros: 2_000_000 })
          const free = yield* kernel.invoke(backlogCreate, { title: 'No budget', status: 'todo' })
          const started = yield* kernel.invoke(backlogStartSelection, { ids: [first.id, second.id, free.id], mode: 'one', route: scriptedRoute })
          const [thread] = started.threads
          const budgets = yield* decodeBudgets(yield* kernel.invokeEncoded('budgets.list', {}))
          const cap = budgets.find(entry => entry.budget.subject === thread?.threadId)
          assert.strictEqual(cap?.budget.limit, 3_000_000, 'the thread is capped by what its items ask for together')
        }),
      )
    }),
  )

  live('one thread for items of different projects is refused until the project is named', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* session(
        { home: dirs.home, workspace: dirs.workspace, turns: [{ text: ['done'] }] },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          yield* kernel.invoke(projectsAdd, { path: dirs.root })
          yield* kernel.invoke(projectsAdd, { path: dirs.workspace })
          const here = yield* kernel.invoke(backlogCreate, { title: 'Here', status: 'todo', project: dirs.root })
          const there = yield* kernel.invoke(backlogCreate, { title: 'There', status: 'todo', project: dirs.workspace })
          const loose = yield* kernel.invoke(backlogCreate, { title: 'Nowhere', status: 'todo' })
          const refused = yield* Effect.flip(kernel.invoke(backlogStartSelection, { ids: [here.id, there.id], mode: 'one', route: scriptedRoute }))
          assert.strictEqual(refused._tag, 'ItemInvalid')
          if (refused._tag === 'ItemInvalid') {
            assert.include(refused.message, dirs.root)
            assert.include(refused.message, dirs.workspace)
            assert.include(refused.hint, 'project', 'the refusal says what to name')
          }
          const mixed = yield* Effect.flip(kernel.invoke(backlogStartSelection, { ids: [here.id, loose.id], mode: 'one', route: scriptedRoute }))
          assert.strictEqual(mixed._tag, 'ItemInvalid', 'an item with no project disagrees too')
          // The rule is `backlog.start`'s: the selection is one start with the others as `alsoIds`, so a start called
          // straight with items of two projects meets the same refusal instead of running them all in the first one's.
          const straight = yield* Effect.flip(kernel.invoke(backlogStart, { id: here.id, alsoIds: [there.id], route: scriptedRoute }))
          assert.strictEqual(straight._tag, 'ItemInvalid', 'a start of several items of different projects is refused too')
          if (straight._tag === 'ItemInvalid') {
            assert.include(straight.message, dirs.root, 'and names the projects it would have to choose between')
            assert.include(straight.message, dirs.workspace)
            assert.include(straight.hint, 'project', 'with what to name instead')
          }
          assert.isNull((yield* kernel.invoke(backlogGet, { id: here.id })).item.claim, 'and claimed nothing')

          const named = yield* kernel.invoke(backlogStartSelection, { ids: [here.id, there.id], mode: 'one', project: dirs.root, route: scriptedRoute })
          assert.lengthOf(named.threads, 1, 'the project the caller names makes it one thread')
          assert.strictEqual((yield* kernel.invoke(threadsGet, { thread: named.threads[0]?.threadId ?? '' })).project, dirs.root, 'which runs in that project')
        }),
      )
    }),
  )
})
