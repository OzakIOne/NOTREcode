// @vitest-environment happy-dom
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { IslandEvents } from '@notrecode/web-plugin'
import { Effect } from 'effect'
import type { StarterTask } from '../src/contracts.ts'
import { startersSlot } from '../src/ui-metadata.ts'
import startersIsland, { LoadStarters, Starters, StartersMessage, StartersNoDeps } from '../src/ui/starters.ts'

/**
 * The empty thread's starter tasks (VISION §2.13 and §2.14), carried from the web shell's system test into the plugin: the
 * rows wait while the first-run card is on screen (the item's `when`), a project's three tasks draw above the composer,
 * and picking one fills the composer through `page.composer.type` without sending.
 */

const tasks: ReadonlyArray<StarterTask> = [
  { id: 'run-tests', title: 'Run the test suite', prompt: 'Run pnpm test and fix the first failure.', source: 'scripts' },
  { id: 'todo-src/queue.ts:2', title: 'Fix the TODO in src/queue.ts:2', prompt: 'src/queue.ts:2: queue drains twice on restart.', source: 'todos' },
  { id: 'explain-project', title: 'Explain this project', prompt: 'Explain how Widget is built.', source: 'readme' },
]

const rows = Locator.attr('data-starter')
const list = Locator.attr('data-part', 'starters')

describe('the starter tasks', () => {
  it('fill the composer region of a new thread only once its first-run card is gone, from the plugin’s island', () => {
    assert.strictEqual(startersSlot.slot, 'thread.composer')
    assert.deepStrictEqual(startersSlot.when, [
      { param: 'threadId', equals: '' },
      { param: 'firstRun', equals: 'done' },
    ])
    assert.deepStrictEqual(startersSlot.after, ['core:notices'])
    assert.deepStrictEqual(startersSlot.before, ['core:composer'])
    assert.deepStrictEqual(startersSlot.source, { _tag: 'Island', module: '@notrecode/starters/ui/starters' })
    assert.strictEqual(startersIsland.component, Starters)
  })

  it.effect('draw the project’s three tasks, and a pick writes its prompt into the composer unsent', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(StartersNoDeps, {})
      s.expectHas(LoadStarters.make())
      s.expect(list).toHaveAttribute('hidden', '')
      s.resolve(LoadStarters, StartersMessage.Loaded({ tasks }))
      s.expect(list).toHaveAttribute('aria-label', 'Starter tasks')
      s.expect(Locator.attr('data-starter', 'run-tests')).toHaveText('Run the test suite')
      s.expect(Locator.attr('data-starter', 'explain-project')).toExist()
      s.click(Locator.attr('data-starter', 'todo-src/queue.ts:2')).emitted(
        IslandEvents.RunCommand({ command: 'composer.type', input: { text: 'src/queue.ts:2: queue drains twice on restart.' } }),
      )
    }),
  )

  it.effect('a refused or empty read draws nothing: a missing suggestion is not a failure', () =>
    Effect.gen(function* () {
      const failed = yield* HtmlScene.make(StartersNoDeps, {})
      failed.resolve(LoadStarters, StartersMessage.Failed())
      failed.expect(list).toHaveAttribute('data-starters', 'none').expect(rows).toBeAbsent()
      const empty = yield* HtmlScene.make(StartersNoDeps, {})
      empty.resolve(LoadStarters, StartersMessage.Loaded({ tasks: [] }))
      empty.expect(list).toHaveAttribute('hidden', '').expect(rows).toBeAbsent()
    }),
  )

  // Writing-plugins rule 7: two new-thread tabs draw two instances, each with its own read.
  it.effect('two instances keep their own rows: one tab’s tasks leave the other’s failed read alone', () =>
    Effect.gen(function* () {
      const first = yield* HtmlScene.make(StartersNoDeps, {})
      const second = yield* HtmlScene.make(StartersNoDeps, {})
      first.resolve(LoadStarters, StartersMessage.Loaded({ tasks }))
      second.resolve(LoadStarters, StartersMessage.Failed())
      first.expect(Locator.attr('data-starter', 'run-tests')).toExist()
      second.expect(rows).toBeAbsent().expect(list).toHaveAttribute('data-starters', 'none')
      first
        .click(Locator.attr('data-starter', 'explain-project'))
        .emitted(IslandEvents.RunCommand({ command: 'composer.type', input: { text: 'Explain how Widget is built.' } }))
      second.expect(rows).toBeAbsent()
    }),
  )
})
