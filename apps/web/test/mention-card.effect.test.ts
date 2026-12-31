// @vitest-environment happy-dom
import { assert, describe, it } from '@effect/vitest'
import { Effect, Fiber, Stream } from 'effect'
import { composerRequests } from '@notrecode/web-plugin/composer-requests'
import { bindMentionCards } from '@notrecode/threads/web/mention-card'
import { appeared } from '@notrecode/web-testing/appeared'

/**
 * Owner round 13: each reference kind has its own hover card and click (DSH's). A reference whose plugin declares a page
 * command runs it on a click, the way a palette row does; one with none pins its card, so a tap on a phone reads it.
 */

const reference = (input: { readonly kind: string; readonly label: string; readonly card: string; readonly open?: string; readonly state?: string }) => {
  const chip = document.createElement('button')
  chip.dataset.mentionChip = input.kind
  chip.dataset.state = input.state ?? 'known'
  chip.dataset.card = input.card
  chip.dataset.openCommand = input.open ?? ''
  chip.dataset.openInput = input.open === undefined ? '' : '{"threadId":"t2","newTab":true}'
  const face = chip.appendChild(document.createElement('span'))
  face.dataset.part = 'chip-face'
  face.appendChild(document.createElement('span')).textContent = input.label
  return chip
}

const hover = (chip: Element) => chip.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' }))

describe('a reference shows its card and runs its click', () => {
  it.effect('hover shows the lines its plugin declares; a click runs its page command or pins its card; Escape closes', () =>
    Effect.gen(function* () {
      const root = yield* Effect.acquireRelease(
        Effect.sync(() => document.body.appendChild(document.createElement('div'))),
        created => Effect.sync(() => created.remove()),
      )
      const skill = root.appendChild(reference({ kind: 'skill', label: '/animate', card: 'Build an animation from scratch.' }))
      const thread = root.appendChild(reference({ kind: 'thread', label: 'Fix the login flow', card: 'dev/notrecode\nUpdated 3h', open: 'page.thread.open' }))
      const gone = root.appendChild(reference({ kind: 'agent', label: 'old', card: '', state: 'gone' }))
      yield* bindMentionCards({ root }).pipe(Effect.forkScoped)
      const requests = yield* composerRequests.pipe(Stream.take(1), Stream.runCollect, Effect.forkScoped)
      yield* Effect.yieldNow

      // A pointer that rests on the skill shows its description under its own face.
      hover(skill)
      const card = yield* appeared(document.body, '[data-part="mention-card"]', /^\/animateBuild an animation from scratch\.$/u)
      assert.strictEqual(skill.getAttribute('aria-describedby'), card.id)
      // Escape closes it.
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
      assert.isFalse(card.isConnected)

      // A click on the skill pins its card (no page command declared): the tap a phone has.
      skill.click()
      assert.match(document.querySelector('[data-part="mention-card"]')?.textContent ?? '', /Build an animation/u)
      skill.click()
      assert.isNull(document.querySelector('[data-part="mention-card"]'), 'a second click unpins it')

      // A gone reference says so.
      gone.click()
      assert.match(document.querySelector('[data-part="mention-card"]')?.textContent ?? '', /Not found/u)

      // The thread's click runs the page command its plugin declares, with its target filled.
      thread.click()
      const ran = yield* Fiber.join(requests)
      assert.deepStrictEqual([...ran], [{ _tag: 'RunPage', command: { id: 'page.thread.open', input: { threadId: 't2', newTab: true } } }])
      assert.isNull(document.querySelector('[data-part="mention-card"]'))
    }).pipe(Effect.scoped),
  )

  it.effect("a file's card offers its Show in Finder: a click pins it, focuses the button, and the button runs its page command", () =>
    Effect.gen(function* () {
      const root = yield* Effect.acquireRelease(
        Effect.sync(() => document.body.appendChild(document.createElement('div'))),
        created => Effect.sync(() => created.remove()),
      )
      const file = root.appendChild(reference({ kind: 'file', label: 'notes.md', card: 'docs/notes.md' }))
      file.dataset.actions = JSON.stringify([{ label: 'Show in Finder', command: 'page.toolscore.reveal', input: { path: 'docs/notes.md' } }])
      yield* bindMentionCards({ root }).pipe(Effect.forkScoped)
      const requests = yield* composerRequests.pipe(Stream.take(1), Stream.runCollect, Effect.forkScoped)
      yield* Effect.yieldNow

      file.click()
      const card = document.querySelector('[data-part="mention-card"]')
      assert.strictEqual(card?.getAttribute('role'), 'dialog', 'a card with a button is something to act in')
      const button = card?.querySelector('button')
      assert.strictEqual(button?.textContent, 'Show in Finder')
      assert.strictEqual(document.activeElement, button, 'the keyboard lands on the button')

      button?.click()
      const ran = yield* Fiber.join(requests)
      assert.deepStrictEqual([...ran], [{ _tag: 'RunPage', command: { id: 'page.toolscore.reveal', input: { path: 'docs/notes.md' } } }])
      assert.isNull(document.querySelector('[data-part="mention-card"]'))
      assert.strictEqual(document.activeElement, file, 'the focus goes back to the reference')
    }).pipe(Effect.scoped),
  )
})
