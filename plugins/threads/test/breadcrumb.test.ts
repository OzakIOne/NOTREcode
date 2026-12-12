import { assert, describe, it } from '@effect/vitest'
import { Lineage } from '../src/ui/breadcrumb.ts'

/**
 * Owner 2026-12-12: the thread header had no breadcrumb (dshfiles shows `Parent / Sub-thread ⌄`), so a sub-thread did not
 * say where it sits and its siblings were out of reach.
 */
const node = (id: string, parent: string | null) => ({
  id,
  title: `T ${id}`,
  parent,
  forkSeq: null,
  archived: false,
  model: null,
  state: 'idle' as const,
  host: '',
})
const family = [node('root', null), node('a', 'root'), node('b', 'root'), node('a1', 'a'), node('a1x', 'a1'), node('a1y', 'a1')]

describe('the thread breadcrumb lineage', () => {
  it('names a sub-thread’s parent, its siblings and its own sub-threads', () => {
    const lineage = Lineage.of(family, 'a')
    assert.deepStrictEqual(
      lineage?.ancestors.map(each => each.id),
      ['root'],
    )
    assert.deepStrictEqual(
      lineage?.siblings.map(each => each.id),
      ['a', 'b'],
    )
    assert.deepStrictEqual(
      lineage?.children.map(each => each.id),
      ['a1'],
    )
  })

  it('keeps the root and the parent of a deep thread and folds the generations between them', () => {
    const lineage = Lineage.of(family, 'a1x')
    assert.deepStrictEqual(
      lineage?.crumbs.map(each => each.id),
      ['root', 'a1'],
    )
    assert.strictEqual(lineage?.folded, 1)
  })

  it('gives a root its sub-threads and no parent', () => {
    const lineage = Lineage.of(family, 'root')
    assert.lengthOf(lineage?.ancestors ?? [1], 0)
    assert.deepStrictEqual(
      lineage?.children.map(each => each.id),
      ['a', 'b'],
    )
  })

  // Council 2026-12-12: the same model name on every row read as noise.
  it('names the models only when the family runs on more than one', () => {
    const on = (model: string) => ({ model, provider: 'anthropic' })
    const one = family.map(each => ({ ...each, model: on('claude-opus-5-5') }))
    assert.isFalse(Lineage.of(one, 'a')?.modelsDiffer)
    const mixed = one.map(each => (each.id === 'b' ? { ...each, model: on('claude-haiku-4-5') } : each))
    assert.isTrue(Lineage.of(mixed, 'a')?.modelsDiffer)
  })

  it('is nothing for a thread outside the tree', () => {
    assert.isNull(Lineage.of(family, 'elsewhere'))
  })
})
