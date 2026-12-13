import { assert, describe, it } from '@effect/vitest'
import { counts, group, type OperationRow, unprovided } from '../src/operations-view.ts'

/**
 * The Operations panel's reading of `operations.list` (owner round 28, item 16: "a raw list of 900 ids"), replicating
 * an API reference (Swagger UI, Stripe's API docs): operations grouped by namespace with a count, a kind filter, an
 * Extended / Unresolved filter and a search over the id and the description. The island draws what `group` answers.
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

const rows = [
  row('threads.list'),
  row('threads.create', { kind: 'mutation', contributions: 4, direct: false }),
  row('accounts.add', { kind: 'mutation', description: 'Add an AI account' }),
  row('runs.watch', { kind: 'stream' }),
  row('ghost.op', { implementedBy: null, unresolved: 'no implementation' }),
  // A seam nobody provides, and one another plugin does: neither is an operation a caller can hit and fail.
  row('secrets.backend.get', {
    implementedBy: null,
    contributions: 0,
    direct: false,
    unresolved: 'no implementation of secrets.backend.get applies',
    seam: true,
  }),
  row('runs.body', { kind: 'mutation', implementedBy: 'runs/agent', seam: true }),
]

describe('Operations panel view', () => {
  it('operations group by namespace, alphabetically, each row named without its namespace', () => {
    const grouped = group(rows, { query: '', kind: '', only: '' })
    assert.deepStrictEqual(
      grouped.map(each => [each.namespace, each.rows.map(one => one.name)]),
      [
        ['accounts', ['add']],
        ['ghost', ['op']],
        ['runs', ['body', 'watch']],
        ['secrets', ['backend.get']],
        ['threads', ['create', 'list']],
      ],
    )
  })

  it('the kind, Extended and Unresolved filters and the search narrow the groups; empty groups disappear', () => {
    assert.deepStrictEqual(
      group(rows, { query: '', kind: 'mutation', only: '' }).map(each => each.namespace),
      ['accounts', 'runs', 'threads'],
    )
    assert.deepStrictEqual(
      group(rows, { query: '', kind: '', only: 'extended' }).flatMap(each => each.rows.map(one => one.id)),
      ['threads.create'],
    )
    assert.deepStrictEqual(
      group(rows, { query: '', kind: '', only: 'unresolved' }).flatMap(each => each.rows.map(one => one.id)),
      ['ghost.op'],
      'a seam with no provider enabled is not unresolved: no caller reaches it',
    )
    assert.deepStrictEqual(
      group(rows, { query: 'AI ACCOUNT', kind: '', only: '' }).flatMap(each => each.rows.map(one => one.id)),
      ['accounts.add'],
      'the search reads the description too, case-insensitively',
    )
    assert.deepStrictEqual(counts(rows), { all: 7, query: 3, mutation: 3, stream: 1, subscription: 0, extended: 1, unresolved: 1 })
  })

  it('a seam with no provider enabled is unprovided, not unresolved; a provided seam is an ordinary row', () => {
    const rowOf = (id: string): OperationRow => rows.find(one => one.id === id) ?? row(id)
    assert.isTrue(unprovided(rowOf('secrets.backend.get')), 'a seam whose provider is not enabled is unprovided')
    assert.isFalse(unprovided(rowOf('runs.body')), 'a seam another plugin provides is not unprovided')
    assert.isFalse(unprovided(rowOf('ghost.op')), 'an operation that is no seam is never read as unprovided')
    assert.strictEqual(counts(rows).unresolved, 1, 'only the operation a caller can hit and fail is unresolved')
    // The seam stays listed, so an operator sees it: muted text, not a red error.
    assert.deepStrictEqual(
      group(rows, { query: 'secrets', kind: '', only: '' }).flatMap(each => each.rows.map(one => one.id)),
      ['secrets.backend.get'],
    )
  })
})
