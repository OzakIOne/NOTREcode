import type { Page } from '@playwright/test'
import { assert, describe, it } from '@effect/vitest'
import { jj } from '@notrecode/kernel-test/child'
import { foldContextColumn, openSession, platform, seeVisible } from '@notrecode/web-plugin/testing'
import { Effect, FileSystem, Path, Schema } from 'effect'

/**
 * Owner 2026-12-30: the thread's Workstream banner unfolded three times (Status, then Workstream, then each stage) before
 * it showed a row. It now stands in the dock above the composer, never folded: what waits on the person first, two rows
 * at most, each with its reason and its action, then one line that counts the rest and opens the Workstreams panel.
 *
 * Screenshots under `plugins/workstream/artifacts/thread-work-dock/` with `NOTRECODE_SCREENSHOTS=1`.
 */

const viewports = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844 },
] as const

const Created = Schema.Struct({ id: Schema.String })
const dock = '[data-part="composer-dock"] [data-part="thread-work"]'
const ids = ['ak000001', 'ak000002', 'ak000003', 'tm000001', 'tm000002', 'tm000003']

/** A plan with an ask that needs the person's decision, two captures nobody confirmed, and three tasks the thread works on. */
const seedWork = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const project = yield* fs.makeTempDirectoryScoped({ prefix: 'notre-thread-work-dock-' })
  const work = path.join(project, 'plans', 'work')
  yield* fs.makeDirectory(work, { recursive: true })
  yield* fs.writeFileString(path.join(work, 'basket.md'), '---\nwork: workstream\nid: ws000001\n---\n# Basket\n')
  const lines = [
    '- [ ] Which terminal gets the command ^ak000001 state:open owner:person',
    '- [ ] Skip the plums ^ak000002 state:open',
    '- [ ] Weigh the plums separately ^ak000003 state:open',
    '- [ ] Count the pears ^tm000001',
    '- [ ] Count the oranges ^tm000002',
    '- [ ] Weigh the basket ^tm000003',
  ]
  yield* fs.writeFileString(path.join(work, 'fruit.md'), `---\nwork: plan\nid: pn000001\nworkstream: ws000001\n---\n# Fruit\n\n${lines.join('\n')}\n`)
  yield* jj({ args: ['git', 'init'], cwd: project })
  yield* jj({ args: ['commit', '-m', 'docs: seed the work files'], cwd: project })
  yield* jj({ args: ['bookmark', 'create', 'main', '-r', '@-'], cwd: project })

  return project
})

const shown = (page: Page) =>
  Effect.promise(() =>
    page.evaluate(selector => {
      const visible = (element: Element | null) => element?.checkVisibility({ visibilityProperty: true }) === true
      return {
        dock: visible(document.querySelector(selector)),
        needs: [...document.querySelectorAll(`${selector} [data-thread-work-need]`)].filter(visible).length,
        count: document.querySelector(`${selector} [data-part="thread-work-count"]`)?.textContent ?? '',
        status: document.querySelector('[data-part="thread-status"] [data-part="thread-work"]') !== null,
        line: document.body.innerText.includes('Workstream:'),
      }
    }, dock),
  )

describe('web: the thread work stands in the dock above the composer', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'shows what waits on the person with its action, and one line that opens the Workstreams panel, at 1280 and 390 px',
      () =>
        Effect.gen(function* () {
          const path = yield* Path.Path
          const fs = yield* FileSystem.FileSystem
          const project = yield* seedWork
          const artifacts = path.resolve(import.meta.dirname, '..', 'artifacts')
          yield* fs.makeDirectory(path.join(artifacts, 'thread-work-dock'), { recursive: true })
          const { open, paths, invoke, pageErrors } = yield* openSession('[]', { devArgs: ['--project', project], artifacts })
          const { id: threadId } = yield* Schema.decodeUnknownEffect(Created)(yield* invoke('threads.create', { title: 'Count the fruit' }))
          yield* invoke('messages.send', { thread: threadId, parts: [{ _tag: 'Text', text: 'Count the fruit in the basket' }] })
          yield* invoke('workstream.link', { threadId, nodes: ids, root: project })

          const page = yield* open(viewports[0])
          yield* Effect.promise(() => page.goto(`${new URL(page.url()).origin}/?thread=${threadId}`))
          yield* foldContextColumn(page)
          for (const viewport of viewports) {
            yield* Effect.promise(() => page.setViewportSize({ width: viewport.width, height: viewport.height }))
            yield* seeVisible(page, `${dock} [data-thread-work-need="${project}:ak000001"]`, 30_000)
            const now = yield* shown(page)
            assert.isTrue(now.dock, `${viewport.name}: the work stands in the dock`)
            assert.isFalse(now.status, `${viewport.name}: Status does not hold it again`)
            assert.isFalse(now.line, `${viewport.name}: the thread's line does not say it a second time`)
            assert.strictEqual(now.needs, 2, `${viewport.name}: two rows wait on the person, the third is counted`)
            assert.strictEqual(now.count, '+1 need you · 3 in progress', `${viewport.name}: the line counts the rest`)
            yield* paths.shoot(page, `thread-work-dock/${viewport.name}-01-dock.png`)
          }

          yield* Effect.promise(() => page.locator(`${dock} [data-thread-work-action="open"]`).click())
          yield* seeVisible(page, '[id^="work-panel"] [data-work-list]', 30_000)
          yield* paths.shoot(page, 'thread-work-dock/phone-02-panel.png')
          assert.deepStrictEqual(pageErrors, [])
        }),
      { timeout: 180_000 },
    )
  })
})
