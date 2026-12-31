import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect, FileSystem, Path } from 'effect'
import { desktop, fill, openSession, phone, platform, press, seeVisible } from '@notrecode/web-plugin/testing'

/**
 * The thread's line ("Working for 12s · 1 queued") stands right on the queue over the message box, in a card as the
 * queue's, and over the messages that scroll behind it (owner 2026-12-31: "juste au dessus de la prompt input message box
 * collé … dans le meme style de container … faut que ca passe par dessus le texte derriere").
 *
 * `NOTRECODE_SCREENSHOTS=1` writes `thread-line-glued/{desktop,phone}-{newest,scrolled}.png`.
 */

const lineSelector = '[data-part="thread-lane"] [data-part="thread-line"]'

/** The line's box, the queue card's and the scroller's, and what the page draws at the line's middle. */
const placed = (page: Page) =>
  Effect.promise(() =>
    page.evaluate(selector => {
      const edges = (node: Element | null) => {
        const box = node?.getBoundingClientRect()
        return box === undefined ? null : { top: Math.round(box.top), bottom: Math.round(box.bottom), left: Math.round(box.left), right: Math.round(box.right) }
      }
      const line = document.querySelector(selector)
      const box = line?.getBoundingClientRect()
      const middle = box === undefined ? null : document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)
      return {
        line: edges(line),
        queue: edges(document.querySelector('[data-part="thread-status"] [data-part="queue"]')),
        on: line !== null && middle !== null && line.contains(middle),
        filled: line === null ? '' : getComputedStyle(line).backgroundColor,
      }
    }, lineSelector),
  )

describe('the thread line on the queue', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect.each([desktop, phone])(
      '$name: glued on the queue, over the messages, scrolled or not',
      viewport =>
        Effect.gen(function* () {
          const path = yield* Path.Path
          const fs = yield* FileSystem.FileSystem
          const project = path.resolve(import.meta.dirname, '..')
          const gate = path.join(yield* fs.makeTempDirectoryScoped({ prefix: 'thread-line-glued-' }), 'gate')
          const long = Array.from({ length: 40 }, (_, index) => `Line ${String(index + 1)} of a long answer that runs on behind the line.`)
          const script = JSON.stringify([
            { text: [long.join('\n\n')] },
            {
              toolCalls: [
                {
                  name: 'shell_run',
                  params: { command: `while [ ! -e ${gate} ] && [ -d ${path.dirname(gate)} ]; do sleep 0.05; done`, description: 'Run the test suite' },
                },
              ],
            },
            { text: ['Done.'] },
          ])
          yield* Effect.addFinalizer(() => fs.writeFileString(gate, '').pipe(Effect.ignore))
          const { invoke, open, pageErrors, paths } = yield* openSession(script, {
            devArgs: ['--project', project],
            artifacts: path.join(project, 'artifacts'),
          })
          yield* invoke('config.set', { key: 'agent-loop.agents', value: [{ id: 'default', tools: ['shell.run'] }] })
          yield* invoke('config.set', { key: 'approvals.mode', value: 'full-access' })
          yield* invoke('config.set', { key: 'tools.shellDetachAfterMs', value: 0 })
          const page = yield* open(viewport)
          yield* seeVisible(page, '#message-draft', 30_000)
          yield* fill(page, '#message-draft', 'Fill the page')
          yield* press(page, '#message-draft', 'Enter')
          yield* seeVisible(page, '#messages :text("Line 40 of a long answer")', 30_000)
          yield* fill(page, '#message-draft', 'Hold')
          yield* press(page, '#message-draft', 'Enter')
          yield* seeVisible(page, `${lineSelector} [data-part="line-working"]:visible`, 30_000)
          yield* fill(page, '#message-draft', 'then check the release notes')
          yield* press(page, '#message-draft', 'Enter')
          yield* seeVisible(page, '[data-part="thread-status"] [data-part="queue"]', 10_000)

          const newest = yield* placed(page)
          assert.isNotNull(newest.line)
          assert.isNotNull(newest.queue)
          const gap = (newest.queue?.top ?? 0) - (newest.line?.bottom ?? 0)
          assert.isTrue(gap >= 0 && gap <= 8, `the line stands on the queue: ${JSON.stringify(newest)}`)
          assert.strictEqual(newest.line?.left, newest.queue?.left, 'the line and the queue share their left edge')
          assert.strictEqual(newest.line?.right, newest.queue?.right, 'the line and the queue share their right edge')
          assert.notStrictEqual(newest.filled, 'rgba(0, 0, 0, 0)', 'the line is filled: no word behind it shows through')
          yield* paths.shoot(page, `thread-line-glued/${viewport.name}-newest.png`)

          yield* Effect.promise(() => page.locator('#messages').evaluate(node => node.closest('[id$="thread-scroll"]')?.scrollBy(0, -400)))
          yield* Effect.promise(() => page.waitForTimeout(400))
          const scrolled = yield* placed(page)
          assert.deepStrictEqual(scrolled.line, newest.line, 'the line stays on the queue while the messages scroll behind it')
          assert.isTrue(scrolled.on, 'the line is drawn over the messages, not under them')
          yield* paths.shoot(page, `thread-line-glued/${viewport.name}-scrolled.png`)

          yield* fs.writeFileString(gate, '')
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }).pipe(Effect.scoped),
      180_000,
    )
  })
})
