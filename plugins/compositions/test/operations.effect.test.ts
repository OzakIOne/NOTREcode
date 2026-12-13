import { HtmlLocator, HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { IslandEvents } from '@notrecode/web-plugin'
import { Effect } from 'effect'
import type { OperationPlan, OperationRow } from '../src/operations-view.ts'
import Island, { ExplainOperation, LoadOperations, Operations, OperationsMessage, OperationsNoDeps, operationsUrl } from '../src/ui/operations.ts'
import { operationsPanel } from '../src/ui-metadata.ts'

/**
 * The Operations panel as an Effect UI island (it was a sandboxed frame): the registry grouped by namespace, one plan
 * opening under its row as a table or a graph, Table | Graph and the filters in the panel's own URL state, and two
 * panels that keep their own open rows, filters and view (writing plugins, rule 7).
 */

const row = (id: string, over: Partial<OperationRow> = {}): OperationRow => ({
  id,
  kind: 'query',
  description: `${id} does a thing`,
  implementedBy: 'core',
  contributions: 1,
  direct: true,
  unresolved: null,
  ...over,
})

const rows: ReadonlyArray<OperationRow> = [
  row('threads.list'),
  row('threads.create', { kind: 'mutation', contributions: 3, direct: false, implementedBy: 'threads/store' }),
  row('accounts.add', { kind: 'mutation', description: 'Add an AI account' }),
  row('ghost.op', { implementedBy: null, unresolved: 'no implementation' }),
]

const plan: OperationPlan = {
  operationId: 'threads.create',
  generation: 7,
  direct: false,
  steps: [
    { contribution: 'members/admit-agent', plugin: 'members', phase: 'admit', placedBy: ['unordered: verdicts combine as Deny > Ask > Defer > Allow'] },
    { contribution: 'threads/store', plugin: 'threads', phase: 'impl', placedBy: ['winner'] },
    { contribution: 'titles/name-it', plugin: 'titles', phase: 'finalize', placedBy: ['band:default'] },
  ],
  impl: { winner: 'threads/store', shadowed: [{ contribution: 'legacy/store', lostBecause: 'lower authority' }] },
  skipped: [],
}

/** A panel that read its URL state: the defaults, as a link with no `p.compositions.*` names opens it. */
const opened = HtmlScene.make(OperationsNoDeps, {}).pipe(Effect.map(s => s.resolve(operationsUrl.reading, operationsUrl.defaults)))

const loaded = OperationsMessage.Loaded({ operations: [...rows] })

const inNamespace = (namespace: string, locator: Parameters<typeof Locator.inside>[1]) => Locator.inside(Locator.attr('data-namespace', namespace), locator)

describe('the Operations panel is an island', () => {
  it('declares an island panel kind, not a frame', () => {
    assert.deepStrictEqual(operationsPanel.source, { _tag: 'Island', module: '@notrecode/compositions/ui/operations' })
    assert.strictEqual(Island.component, Operations)
    assert.strictEqual(operationsUrl.nameOf({ instance: 'p4', name: 'view' }), 'p.compositions.p4.view')
  })
})

describe('Operations on Effect UI', () => {
  it.effect('scene: groups fold by namespace; a row opens its plan, read once, as a table', () =>
    Effect.gen(function* () {
      const s = yield* opened
      s.resolve(LoadOperations, loaded)
        .expect(Locator.attr('data-namespace'))
        .toHaveCount(3)
        .expect(Locator.attr('data-operation'))
        .toHaveCount(0)
        .click(inNamespace('threads', HtmlLocator.role('button')))
        .expect(Locator.attr('data-operation'))
        .toHaveCount(2)
        .expect(Locator.attr('data-extended', 'threads.create'))
        .toHaveText('+2')
        .click(Locator.inside(Locator.attr('data-operation', 'threads.create'), HtmlLocator.role('button')))
        .expectExact(ExplainOperation.make({ id: 'threads.create' }))
        .resolve(ExplainOperation, OperationsMessage.Explained({ id: 'threads.create', plan }))
        .expect(Locator.attr('data-plan-table', 'threads.create'))
        .toExist()
        .expect(Locator.attr('data-plan', 'threads.create'))
        .toHaveText(/Winning implementation: threads\/store/)
        .expect(Locator.attr('data-graph'))
        .toBeAbsent()
    }),
  )

  it.effect('scene: Graph draws the plan as lanes with the winner marked and the shadowed one kept', () =>
    Effect.gen(function* () {
      const s = yield* opened
      s.resolve(LoadOperations, loaded)
        .type(Locator.attr('id', 'operations-filter'), 'threads.create')
        .resolve(operationsUrl.writing, undefined)
        // A search unfolds every group it matches, so the row is there without a press on its namespace.
        .click(Locator.inside(Locator.attr('data-operation', 'threads.create'), HtmlLocator.role('button')))
        .resolve(ExplainOperation, OperationsMessage.Explained({ id: 'threads.create', plan }))
        .click(Locator.attr('data-plan-view', 'graph'))
        .resolve(operationsUrl.writing, undefined)
        .expect(Locator.attr('data-graph', 'threads.create'))
        .toExist()
        .expect(Locator.attr('data-lane'))
        .toHaveCount(3)
        .expect(Locator.attr('data-state', 'wins'))
        .toHaveText(/store/)
        .expect(Locator.attr('data-state', 'shadowed'))
        .toHaveCount(1)
    }),
  )

  it.effect('scene: a failed read says why and Retry reads again; nothing claims the registry is empty', () =>
    Effect.gen(function* () {
      const s = yield* opened
      s.resolve(LoadOperations, OperationsMessage.LoadFailed({ message: 'Disconnected' }))
        .expect(HtmlLocator.role('alert'))
        .toHaveText(/Disconnected/)
        .expect(Locator.attr('data-operations-empty'))
        .toBeAbsent()
        .click(Locator.inside(HtmlLocator.role('alert'), HtmlLocator.role('button')))
        .expectExact(LoadOperations.make())
        .resolve(LoadOperations, loaded)
        .expect(Locator.attr('data-namespace'))
        .toHaveCount(3)
    }),
  )

  it.effect('scene: a card of the graph opens its plugin beside the panel', () =>
    Effect.gen(function* () {
      const s = yield* opened
      s.resolve(LoadOperations, loaded)
        .type(Locator.attr('id', 'operations-filter'), 'threads.create')
        .resolve(operationsUrl.writing, undefined)
        .click(Locator.inside(Locator.attr('data-operation', 'threads.create'), HtmlLocator.role('button')))
        .resolve(ExplainOperation, OperationsMessage.Explained({ id: 'threads.create', plan }))
        .click(Locator.attr('data-plan-view', 'graph'))
        .resolve(operationsUrl.writing, undefined)
        .click(Locator.attr('data-node', 'titles/name-it'))
        .emitted(IslandEvents.OpenPanel({ kind: 'plugin', params: { plugin: 'titles' }, beside: true }))
    }),
  )

  // Writing-plugins rule 7: two panels of the kind keep their own open rows, filters and view.
  it.effect('two panels keep their own state: a row opened and a filter picked in one leave the other alone', () =>
    Effect.gen(function* () {
      const first = yield* opened
      const second = yield* opened
      first.resolve(LoadOperations, loaded)
      second.resolve(LoadOperations, loaded)
      first
        .click(Locator.attr('data-operations-kind', 'mutation'))
        .resolve(operationsUrl.writing, undefined)
        .expect(Locator.attr('data-namespace'))
        .toHaveCount(2)
        .click(Locator.inside(Locator.attr('data-operation', 'threads.create'), HtmlLocator.role('button')))
        .resolve(ExplainOperation, OperationsMessage.Explained({ id: 'threads.create', plan }))
        .expect(Locator.attr('data-plan', 'threads.create'))
        .toExist()
      second
        .expect(Locator.attr('data-namespace'))
        .toHaveCount(3)
        .expect(Locator.attr('data-plan'))
        .toBeAbsent()
        .expect(Locator.attr('data-operations-kind', 'mutation'))
        .toHaveAttribute('aria-pressed', 'false')
      first.expect(Locator.attr('data-plan', 'threads.create')).toExist()
    }),
  )
})
