// @vitest-environment happy-dom
import type { Thread } from '../src/contracts.ts'
import { HtmlCommand } from '@effect/ui/html'
import { Subscription } from '@effect/ui'
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { IslandEvents } from '@maocode/web-plugin'
import { LoadThreadsPage, ReadClock, ThreadListMessage, ThreadListNoDeps } from '../src/ui/thread-list.ts'

/**
 * The thread list is one Tab stop (Linear's lists): the row the cursor is on is the only row Tab reaches, and J/K, the
 * arrows, Home and End move the cursor and the focus over the rows in the order the list draws them.
 */

const thread = (id: string, updatedAt: number): Thread => ({
  id,
  title: id,
  project: null,
  createdBy: { id: 'web-dev', kind: 'human', installation: null },
  createdAt: 1,
  updatedAt,
  archivedAt: null,
  forkedFrom: null,
  importedFrom: null,
})

const loadedScene = Effect.gen(function* () {
  const s = yield* HtmlScene.make(ThreadListNoDeps, {})
  s.resolve(
    LoadThreadsPage,
    ThreadListMessage.ReceivedPage({ threads: [thread('a', 3), thread('b', 2), thread('c', 1)], next: null, append: false, empty: [] }),
  )
  s.resolve(ReadClock, ThreadListMessage.Ticked({ now: 10_000 }))
  s.resolve(ReadClock, ThreadListMessage.Ticked({ now: 10_000 }))
  s.subscription(Subscription.keyOf('facts', ['a,b,c', 0]), ThreadListMessage.LoadedFacts({ facts: [] }))
  return s
})

type Scene = Effect.Success<typeof loadedScene>

const row = (id: string) => Locator.attr('id', `select-${id}`)

/** Exactly one row is a Tab stop, and its other controls are the only row controls Tab reaches. */
const expectStop = (s: Scene, stop: string) => {
  for (const id of ['a', 'b', 'c']) {
    s.expect(row(id)).toHaveAttribute('tabindex', id === stop ? '0' : '-1')
    if (id === stop) s.expect(Locator.attr('id', `row-actions-${id}`)).toHaveAttribute('tabindex', false)
    else s.expect(Locator.attr('id', `row-actions-${id}`)).toHaveAttribute('tabindex', '-1')
  }
}

const press = (s: Scene, from: string, key: string, to: string) => {
  s.keydown(row(from), key)
  s.expectHas(HtmlCommand.Focus).resolve(HtmlCommand.Focus, { found: true }).resolve(HtmlCommand.ScrollIntoView, { found: true })
  expectStop(s, to)
}

describe('the thread list is one Tab stop', () => {
  it.effect('scene: the first row holds the Tab stop; J/K, the arrows, Home and End move it in drawn order', () =>
    Effect.gen(function* () {
      const s = yield* loadedScene
      s.expect(Locator.attr('id', 'threads')).toHaveAttribute('role', 'list')
      expectStop(s, 'a')
      press(s, 'a', 'ArrowDown', 'b')
      press(s, 'b', 'j', 'c')
      // Past the end the cursor stays: nothing runs.
      s.keydown(row('c'), 'j').expectIgnored()
      press(s, 'c', 'k', 'b')
      press(s, 'b', 'ArrowUp', 'a')
      press(s, 'a', 'End', 'c')
      press(s, 'c', 'Home', 'a')
    }),
  )

  it.effect('scene: ArrowDown in the search moves to the first row; a picked row keeps the Tab stop', () =>
    Effect.gen(function* () {
      const s = yield* loadedScene
      s.keydown(Locator.attr('id', 'thread-search'), 'ArrowDown')
      s.expectHas(HtmlCommand.Focus).resolve(HtmlCommand.Focus, { found: true }).resolve(HtmlCommand.ScrollIntoView, { found: true })
      expectStop(s, 'a')
      s.click(row('c'))
        .emitted(IslandEvents.PressedSource({ kind: 'thread', params: { threadId: 'c' }, title: 'c', x: 0, y: 0 }))
        .emitted(IslandEvents.RunCommand({ command: 'thread.open', input: { threadId: 'c', title: 'c' } }))
      expectStop(s, 'c')
    }),
  )
})
