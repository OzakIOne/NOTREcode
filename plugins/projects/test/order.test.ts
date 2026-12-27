import { assert, describe, it } from '@effect/vitest'
import type { PartValue } from '../src/contracts.ts'
import { needsYouFirst, type OrderedProject, type ProjectPartValues } from '../src/order.ts'

const emptyThreads: PartValue = { _tag: 'Threads', working: 0, waiting: 0, failed: 0, waitingIds: [], items: [] }

const threads = (counts: { readonly working?: number; readonly waiting?: number; readonly failed?: number }): PartValue => ({
  _tag: 'Threads',
  working: counts.working ?? 0,
  waiting: counts.waiting ?? 0,
  failed: counts.failed ?? 0,
  waitingIds: [],
  items: [],
})

const reviews = (waiting: number): PartValue => ({ _tag: 'Reviews', waiting, newest: null, capped: false, threadIds: [] })

const pullRequests = (failing: number): PartValue => ({ _tag: 'PullRequests', open: failing, failing, newest: [], capped: false })

const project = (name: string, position: number | null = null): OrderedProject => ({
  name,
  path: `/projects/${name.toLowerCase()}`,
  position,
})

describe('the project list order', () => {
  it("puts waiting reviews, stopped threads, failing pull requests and working threads ahead of the rail's placement", () => {
    const projects = [project('Doop', 1), project('Notrecode', 2), project('Potager', 3), project('Calm', 4), project('Failing', 5), project('Working', 6)]
    const parts = new Map<string, ProjectPartValues>([
      ['/projects/potager', { reviews: reviews(2), threads: threads({ working: 1 }), pullRequests: pullRequests(0) }],
      ['/projects/notrecode', { reviews: reviews(0), threads: threads({ working: 1, failed: 1 }), pullRequests: pullRequests(1) }],
      ['/projects/doop', { threads: emptyThreads }],
      ['/projects/calm', { threads: threads({ working: 0 }) }],
      ['/projects/failing', { pullRequests: pullRequests(2) }],
      ['/projects/working', { threads: threads({ working: 3 }) }],
    ])
    assert.deepStrictEqual(
      needsYouFirst(projects, parts).map(each => each.name),
      ['Potager', 'Notrecode', 'Failing', 'Working', 'Doop', 'Calm'],
    )
  })

  it('ranks an unknown part like nothing and keeps placement among equals', () => {
    const projects = [project('Beta', 2), project('Alpha', null), project('Gamma', 1)]
    const unknown: PartValue = {
      _tag: 'Unknown',
      reason: 'off',
      message: 'The threads plugin is off, so threads cannot be read.',
      hint: 'Turn it on, then retry.',
    }
    const parts = new Map<string, ProjectPartValues>([['/projects/beta', { threads: unknown, reviews: unknown, pullRequests: unknown }]])
    assert.deepStrictEqual(
      needsYouFirst(projects, parts).map(each => each.name),
      ['Gamma', 'Beta', 'Alpha'],
    )
  })
})
