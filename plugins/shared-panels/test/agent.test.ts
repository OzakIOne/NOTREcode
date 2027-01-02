import { assert, describe, it } from '@effect/vitest'
import { EventBus, EventBuses } from '@notrecode/events-bus'
import { contribute } from '@notrecode/kernel/contribution'
import { type Invocation, withInvocation } from '@notrecode/kernel/invocation'
import { makeKernel } from '@notrecode/kernel/kernel'
import type { KernelShape } from '@notrecode/kernel/kernel-service'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin, type Plugin } from '@notrecode/kernel/plugin'
import { temporaryDatabase } from '@notrecode/storage-test/database'
import { agent, human } from '@notrecode/kernel-test/invocation'
import { SharedPanelRefused, sharedPanelsSet } from '@notrecode/runtime-contracts/shared-panel-feed'
import { sharedPanelsChangeAs, sharedPanelsSeenOf, sharePanel } from '@notrecode/runtime-contracts/shared-panels'
import { Effect, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import { TestClock } from 'effect/testing'
import { sharedPanelsChange, sharedPanelsGet } from '../src/contracts.ts'
import { sharedPanelsPlugin } from '../src/index.ts'
import type { SharedPanelsOptions } from '../src/options.ts'

/**
 * Slice 5, points 1 and 2: the agent changes values of a shared panel itself, and hears what somebody else changed at
 * its next step. The loop's notice build is restated as the shape this plugin fills: the real generation registers the
 * loop's own contract (`plugins/agent-loop/src/context-injection-contracts.ts`), this test the same id around nothing.
 */

const database = temporaryDatabase('shared-panels-agent.db')
const alice = human('alice')
const coder = agent('coder')
const bob = human('bob')

const Notice = Schema.Struct({
  kind: Schema.String,
  key: Schema.String,
  text: Schema.String,
  summary: Schema.optionalKey(Schema.String),
  source: Schema.String,
})
const injectedContext = defineOperation({
  id: 'agent.context.inject',
  kind: 'query',
  description: 'The runtime context of one model step, as the loop collects it.',
  input: Schema.Struct({ threadId: Schema.String, agent: Schema.String, step: Schema.Int }),
  output: Schema.Array(Notice),
})
const loop = definePlugin({
  id: 'loop',
  version: '1',
  operations: [injectedContext],
  setup: Effect.succeed([contribute(injectedContext).impl({ name: 'none', strength: 'default', run: () => Effect.succeed([]) })]),
})

type Services = SqlClient.SqlClient | EventBus
const owner = (options: Partial<Parameters<typeof sharePanel>[0]> = {}, id = 'boards') =>
  definePlugin({ id, version: '1', operations: [], setup: Effect.succeed(sharePanel({ kind: 'board', plugin: id, ...options })) })

const start = (options: SharedPanelsOptions = {}, plugins: ReadonlyArray<Plugin<Services>> = [owner()]) =>
  Effect.gen(function* () {
    const bus = yield* EventBuses.inProcess()
    return yield* makeKernel([sharedPanelsPlugin(options), loop, ...plugins]).pipe(Effect.provideService(EventBus, bus))
  })

const panel = { thread: 't1', kind: 'board', id: 'one' }
let counts = 0
const set = (kernel: KernelShape, changes: (typeof sharedPanelsSet.input.Type)['changes'], as: Invocation = alice) =>
  kernel.invoke(sharedPanelsSet, { ...panel, changes, write: { client: 'laptop', count: ++counts } }).pipe(withInvocation(as))
const change = (kernel: KernelShape, changes: (typeof sharedPanelsChange.input.Type)['changes'], at: Partial<typeof panel> = {}) =>
  kernel.invoke(sharedPanelsChange, { ...panel, ...at, changes }).pipe(withInvocation(coder))
const heard = (kernel: KernelShape) => kernel.invoke(injectedContext, { threadId: 't1', agent: 'coder', step: 1 }).pipe(withInvocation(coder))
const valuesOf = (kernel: KernelShape) =>
  Effect.map(kernel.invoke(sharedPanelsGet, { thread: 't1' }).pipe(withInvocation(alice)), answer => answer.panels[0]?.values)

/** Who each writer is, as the participants plugin answers it; a person is named only through it. */
const names = new Map([
  ['alice', 'Alice Martin'],
  ['bob', 'Bob Keller'],
])
const resolve = defineOperation({
  id: 'participants.resolve',
  kind: 'query',
  description: 'The profiles of the participants named.',
  input: Schema.Struct({ ids: Schema.Array(Schema.String) }),
  output: Schema.Struct({ profiles: Schema.Array(Schema.Struct({ participant: Schema.String, kind: Schema.String, name: Schema.String })) }),
})
const contacts = definePlugin({
  id: 'contacts',
  version: '1',
  operations: [resolve],
  setup: Effect.succeed([
    contribute(resolve).impl({
      name: 'contacts',
      strength: 'default',
      run: ({ ids }) =>
        Effect.succeed({
          profiles: ids.flatMap(id => {
            const name = names.get(id)
            return name === undefined ? [] : [{ participant: id, kind: 'person', name }]
          }),
        }),
    }),
  ]),
})

/**
 * Stands in for presence, whose rule is the one that decides: whether each person shows where they are. Its answer says
 * that presence gave it, which is what keeps a writer anonymous when somebody hides.
 */
const presenceAnswering = (shows: (id: string) => boolean) =>
  definePlugin({
    id: 'presence-stand-in',
    version: '1',
    operations: [],
    setup: Effect.succeed([
      contribute(sharedPanelsSeenOf).impl({
        name: 'presence-stand-in',
        strength: 'normal',
        run: ({ people }) => Effect.succeed({ byPresence: true, seen: people.map(person => shows(person.id)) }),
      }),
    ]),
  })

const refused = <A, R>(call: Effect.Effect<A, unknown, R>) =>
  Effect.gen(function* () {
    const error = yield* Effect.flip(call)
    assert.instanceOf(error, SharedPanelRefused)
    if (!(error instanceof SharedPanelRefused)) return error
    assert.isAbove(error.hint.length, 0)

    return error
  })

describe('the agent changes values', () => {
  it.effect('in a kind only people write it writes its own keys, under agent/, and never a person’s', () =>
    Effect.gen(function* () {
      const kernel = yield* start()
      const saved = yield* change(kernel, [{ key: 'agent/score', value: 3, revision: 0 }])
      assert.deepStrictEqual(saved, { panel: 'one', saved: true, conflicts: [] })
      assert.deepStrictEqual(yield* valuesOf(kernel), { 'agent/score': 3 })

      assert.strictEqual((yield* refused(change(kernel, [{ key: 'title', value: 'x', revision: 0 }]))).reason, 'people-only')
      assert.strictEqual(
        (yield* refused(
          change(kernel, [
            { key: 'agent/b', value: 1, revision: 0 },
            { key: 'title', value: 'x', revision: 0 },
          ]),
        )).reason,
        'people-only',
      )
      assert.deepStrictEqual(yield* valuesOf(kernel), { 'agent/score': 3 }, 'nothing of a refused call was saved')
    }).pipe(Effect.scoped, Effect.provide(database)),
  )

  it.effect('a person’s own values are refused in every kind, also where anyone writes', () =>
    Effect.gen(function* () {
      const kernel = yield* start({}, [owner({ writers: 'anyone', personal: true })])
      for (const key of ['me/vote', 'person/0123456789abcdef/vote'])
        assert.strictEqual((yield* refused(change(kernel, [{ key, value: 1, revision: 0 }]))).reason, 'people-only')
    }).pipe(Effect.scoped, Effect.provide(database)),
  )

  it.effect('a key somebody changed since its revision keeps the whole call from being saved, and only that key comes back', () =>
    Effect.gen(function* () {
      const kernel = yield* start({}, [owner({ writers: 'anyone' })])
      yield* set(kernel, [{ key: 'title', value: 'Plan' }])
      const answer = yield* change(kernel, [
        { key: 'title', value: 'Agenda', revision: 0 },
        { key: 'note', value: 'new', revision: 0 },
      ])
      assert.deepStrictEqual(answer, { panel: 'one', saved: false, conflicts: [{ key: 'title', value: 'Plan', revision: 1 }] })
      assert.deepStrictEqual(yield* valuesOf(kernel), { title: 'Plan' })

      // From the revision it read, the change is taken; and the agent's own later change never conflicts with itself.
      assert.isTrue((yield* change(kernel, [{ key: 'title', value: 'Agenda', revision: 1 }])).saved)
      assert.isTrue((yield* change(kernel, [{ key: 'title', value: 'Agenda 2', revision: 1 }])).saved)
      assert.deepStrictEqual(yield* valuesOf(kernel), { title: 'Agenda 2' })
    }).pipe(Effect.scoped, Effect.provide(database)),
  )
})

describe('the agent hears what somebody else changed', () => {
  it.effect('a notice names the keys and who changed them, never a value; the agent’s own change tells it nothing', () =>
    Effect.gen(function* () {
      const kernel = yield* start({}, [owner({ writers: 'anyone' })])
      assert.deepStrictEqual(yield* heard(kernel), [], 'nothing changed, nothing is told')

      yield* set(kernel, [
        { key: 'title', value: 'A secret plan' },
        { key: 'done/1', value: true },
      ])
      const first = yield* heard(kernel)
      assert.deepStrictEqual(
        first.map(each => [each.kind, each.key]),
        [['shared-panel', 'board one']],
      )
      const text = first[0]?.text ?? ''
      assert.include(text, 'somebody changed "done/1", "title"')
      assert.include(text, 'revision 2')
      assert.include(text, 'sharedPanels.get {"thread":"t1","kind":"board","panel":"one"}')
      assert.notInclude(text, 'A secret plan')
      // The line a person reads in the thread: the same change, in their words, never the reminder the agent read.
      assert.strictEqual(first[0]?.summary, 'somebody changed done/1 and title · revision 2')

      yield* change(kernel, [{ key: 'title', value: 'Mine', revision: 1 }])
      assert.deepStrictEqual(yield* heard(kernel), first, 'its own change leaves the notice as it was, so the loop posts nothing')
    }).pipe(Effect.scoped, Effect.provide(database)),
  )

  it.effect('a change nobody pressed for is told as made by the view open in that person’s browser, not by the person', () =>
    Effect.gen(function* () {
      const kernel = yield* start({}, [owner({ writers: 'anyone' })])
      yield* set(kernel, [{ key: 'title', value: 'Plan', pressed: false }])
      const byView = yield* heard(kernel)
      const text = byView[0]?.text ?? ''
      assert.include(text, 'the view open in the browser of somebody changed "title"')
      assert.notMatch(text, /(?<!the browser of) somebody changed/u, 'the person is not told as the one who changed it')
      assert.strictEqual(byView[0]?.summary, 'the view open in the browser of somebody changed title · revision 1')

      yield* TestClock.adjust('31 seconds')
      yield* set(kernel, [{ key: 'title', value: 'Plan B' }])
      const pressed = (yield* heard(kernel))[0]?.text ?? ''
      assert.include(pressed, 'somebody changed "title"', 'the same person pressing is told as the person')
      assert.notInclude(pressed, 'open in the browser')
    }).pipe(Effect.scoped, Effect.provide(database)),
  )

  it.effect('a person’s own values are counted, not named; a new change is told at most once in 30 seconds', () =>
    Effect.gen(function* () {
      const kernel = yield* start({}, [owner({ personal: true })])
      yield* set(kernel, [{ key: 'me/vote', value: 'b' }])
      const first = (yield* heard(kernel))[0]?.text ?? ''
      assert.include(first, '1 own value of a person changed')
      assert.notInclude(first, 'person/')
      assert.notInclude(first, 'somebody changed')
      // The count stays in the person's line, and still never says who chose what.
      assert.strictEqual((yield* heard(kernel))[0]?.summary, '1 own value of a person changed · revision 1')

      yield* set(kernel, [{ key: 'question', value: 'Lunch?' }])
      assert.strictEqual((yield* heard(kernel))[0]?.text, first, 'held back within 30 seconds of the last notice')
      yield* TestClock.adjust('31 seconds')
      const next = (yield* heard(kernel))[0]?.text ?? ''
      assert.include(next, 'somebody changed "question"')
    }).pipe(Effect.scoped, Effect.provide(database)),
  )

  it.effect('a hidden person stays anonymous and a visible person is named on direct and plugin writes', () =>
    Effect.gen(function* () {
      // Bob hides in presence; the rule is presence's own, `presenceAnswering` stands in for its answer.
      const kernel = yield* start({}, [owner({ writers: 'anyone' }), contacts, presenceAnswering(id => id !== 'bob')])
      yield* set(kernel, [{ key: 'title', value: 'Plan' }], bob)
      const hiddenBy = yield* heard(kernel)
      const hidden = hiddenBy[0]?.text ?? ''
      assert.include(hidden, 'somebody changed "title"')
      assert.notInclude(hidden, 'Bob')
      assert.notInclude(hidden, 'bob')
      // A person's line names who only where the agent's does: a hidden person stays somebody.
      assert.strictEqual(hiddenBy[0]?.summary, 'somebody changed title · revision 1')

      yield* TestClock.adjust('11 minutes')
      yield* set(kernel, [{ key: 'done/1', value: true }])
      const shownBy = yield* heard(kernel)
      const shown = shownBy[0]?.text ?? ''
      assert.include(shown, 'Alice Martin changed')
      assert.notInclude(shown, 'bob')
      assert.strictEqual(shownBy[0]?.summary, 'Alice Martin changed done/1 · revision 2')

      yield* TestClock.adjust('11 minutes')
      const service: Invocation = { ...alice, participant: { kind: 'service', id: 'boards', onBehalfOf: alice.participant } }
      yield* kernel.invoke(sharedPanelsChangeAs, { ...panel, changes: [{ key: 'status', value: 'ready', revision: 0 }] }).pipe(withInvocation(service))
      const notice = (yield* heard(kernel))[0]?.text ?? ''
      assert.include(notice, 'the plugin boards (for Alice Martin) changed "status"')
    }).pipe(Effect.scoped, Effect.provide(database)),
  )

  it.effect('with no presence plugin the line names the writer the change record carries', () =>
    Effect.gen(function* () {
      // Nobody knows who hides, so the record is what names the writer: presence answers when it is installed.
      const kernel = yield* start({}, [owner({ writers: 'anyone' }), contacts])
      yield* set(kernel, [{ key: 'title', value: 'Plan' }], bob)
      const notice = yield* heard(kernel)
      assert.include(notice[0]?.text ?? '', 'Bob Keller changed "title"')
      assert.strictEqual(notice[0]?.summary, 'Bob Keller changed title · revision 1')
    }).pipe(Effect.scoped, Effect.provide(database)),
  )

  it.effect('a presence answer that failed keeps every writer somebody, also one who shows where they are', () =>
    Effect.gen(function* () {
      // What presence answers when a status cannot be read (`plugins/presence/src/plugin.ts`): nobody is shown, and it
      // is still presence that says so, so the record names nobody.
      const kernel = yield* start({}, [owner({ writers: 'anyone' }), contacts, presenceAnswering(() => false)])
      yield* set(kernel, [{ key: 'title', value: 'Plan' }], bob)
      yield* set(kernel, [{ key: 'done/1', value: true }])
      const notice = yield* heard(kernel)
      assert.include(notice[0]?.text ?? '', 'somebody changed "done/1", "title"')
      assert.strictEqual(notice[0]?.summary, 'somebody changed done/1 and title · revision 2')
    }).pipe(Effect.scoped, Effect.provide(database)),
  )

  it.effect('with no presence plugin and no writer in the record, the line says somebody', () =>
    Effect.gen(function* () {
      const kernel = yield* start({}, [owner({ writers: 'anyone' }), contacts])
      const sql = yield* SqlClient.SqlClient
      // A row of a writer this version does not read as anybody: an older record, or one another plugin wrote.
      yield* sql`INSERT INTO shared_panel_value (scope, owner, kind, panel, key, value, revision, client, unpressed, updated_at)
        VALUES ('thread', 't1', 'board', 'one', 'title', ${JSON.stringify('Plan')}, 5, ${JSON.stringify(['legacy-writer'])}, 0, 0)`
      assert.strictEqual((yield* heard(kernel))[0]?.summary, 'somebody changed title · revision 5')
    }).pipe(Effect.scoped, Effect.provide(database)),
  )

  it.effect('a person’s line names ten keys at most, then how many more', () =>
    Effect.gen(function* () {
      const kernel = yield* start({}, [owner({ writers: 'anyone' })])
      yield* set(
        kernel,
        Array.from({ length: 12 }, (_, at) => ({ key: `item/${at}`, value: at })),
      )
      const summary = (yield* heard(kernel))[0]?.summary ?? ''
      const named = Array.from({ length: 10 }, (_, at) => `item/${11 - at}`).join(', ')
      assert.strictEqual(summary, `somebody changed ${named} and 2 more · revision 12`)
    }).pipe(Effect.scoped, Effect.provide(database)),
  )

  it.effect('with agentHears off the agent hears nothing', () =>
    Effect.gen(function* () {
      const kernel = yield* start({ agentHears: 'off' })
      yield* set(kernel, [{ key: 'title', value: 'Plan' }])
      assert.deepStrictEqual(yield* heard(kernel), [])
    }).pipe(Effect.scoped, Effect.provide(database)),
  )
})
