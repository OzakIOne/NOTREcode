import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { notreCli, openSession, openThreads, platform, seeVisible, type Viewport } from '@notrecode/web-plugin/testing'

/**
 * Compact rows with subagents at work, in the real app at 1280 and 390 px (owner 2026-12-26: "our compact rows used to be
 * .. actually compact"): each running subagent is one line under its parent, and folding the parent puts them away
 * instead of drawing each again under Running, two or three lines high.
 *
 * Screenshots under `plugins/threads/artifacts/` with `NOTRECODE_SCREENSHOTS=1`.
 */
const Created = Schema.Struct({ id: Schema.String })

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

const tasks = ['Write the packing list', 'Compare three ferry routes', 'Book a table for six', 'Check the tide tables']

describe('web: compact rows with subagents at work', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'draws each running subagent on one line under its parent, and none of its own once the parent is folded',
      () =>
        Effect.gen(function* () {
          const path = yield* Path.Path
          const fs = yield* FileSystem.FileSystem
          const gates = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-compact-rows-' })
          const gate = path.join(gates, 'all.open')
          const script = JSON.stringify(
            tasks.flatMap(task => [
              {
                match: task,
                toolCalls: [
                  { name: 'shell_run', params: { command: `while [ ! -e ${gate} ] && [ -d ${path.dirname(gate)} ]; do sleep 0.05; done; echo released` } },
                ],
              },
              { match: task, text: ['Done.'] },
            ]),
          )
          const { open, paths, pageErrors, home, invoke } = yield* openSession(script, {
            devArgs: ['--project', path.resolve(import.meta.dirname, '..')],
            artifacts: new URL('../artifacts', import.meta.url).pathname,
          })
          yield* invoke('config.set', { key: 'agent-loop.agents', value: [{ id: 'default', tools: ['shell.run'], model: 'scripted/default' }] })
          yield* invoke('config.set', { key: 'approvals.mode', value: 'full-access' })
          const thread = Effect.fn('test thread create')(function* (title: string, parent?: string) {
            const { id } = yield* Schema.decodeUnknownEffect(Created)(yield* invoke('threads.create', { title }))
            yield* invoke('messages.send', { thread: id, parts: [{ _tag: 'Text', text: title }] })
            // A page may not link threads, so this goes through the CLI.
            if (parent !== undefined)
              yield* notreCli(home, ['ops', 'run', 'threads.link', JSON.stringify({ threadId: id, parentId: parent, kind: 'delegation' })])

            return id
          })
          const lead = yield* thread('Plan the island trip')
          const running = yield* Effect.forEach(tasks, task => thread(task, lead))
          // One of them has finished subagents of its own: no line for them under a row that only runs.
          yield* thread('Weigh the tent', running[0])
          yield* thread('Count the socks', running[0])
          yield* Effect.forEach(running, id => invoke('agent.run', { threadId: id, agent: 'default', wait: false }))

          const measured: Array<{
            readonly at: string
            readonly opened: ReadonlyArray<number>
            readonly alone: number
            readonly finished: number
            readonly under: boolean
          }> = []
          for (const viewport of viewports) {
            const page = yield* open(viewport)
            yield* openThreads(page, viewport)
            const row = (id: string) => page.locator(`#threads [data-thread="${id}"]`)
            for (const id of running) yield* seeVisible(page, `#threads [data-thread="${id}"]`, 30_000)
            const title = page.locator('#thread-filters > span:first-child')
            assert.equal(yield* Effect.promise(() => title.textContent()), 'All threads')
            assert.isTrue(yield* Effect.promise(() => title.evaluate(el => el.scrollWidth <= el.clientWidth)), viewport.name)
            const toggle = page.locator(`[data-row-children="${lead}"]`)
            if ((yield* Effect.promise(() => toggle.getAttribute('aria-expanded'))) === 'false') yield* Effect.promise(() => toggle.click())
            for (const id of running) yield* seeVisible(page, `#threads [data-child-of="${lead}"][data-thread="${id}"]`, 30_000)
            yield* Effect.promise(() => page.mouse.move(viewport.width - 5, 5))
            yield* paths.shoot(page, `thread-list-compact-${viewport.name}-opened.png`)
            const opened = yield* Effect.forEach(running, id => Effect.promise(async () => (await row(id).boundingBox())?.height ?? Number.NaN))
            // A phone's list grows up from its bar, and still a subagent stands under the thread that started it.
            const leadTop = yield* Effect.promise(async () => (await row(lead).boundingBox())?.y ?? Number.NaN)
            const tops = yield* Effect.forEach(running, id => Effect.promise(async () => (await row(id).boundingBox())?.y ?? Number.NaN))
            const finished = yield* Effect.promise(() => page.locator(`[data-row-children-finished="${running[0]}"]`).count())
            yield* Effect.promise(() => toggle.click())
            yield* seeVisible(page, `[data-row-children="${lead}"][aria-expanded="false"]`)
            yield* Effect.promise(() => page.mouse.move(viewport.width - 5, 5))
            yield* paths.shoot(page, `thread-list-compact-${viewport.name}-folded.png`)
            const alone = yield* Effect.forEach(running, id => Effect.promise(() => row(id).count()))
            measured.push({ at: viewport.name, opened, under: tops.every(top => top > leadTop), finished, alone: alone.reduce((sum, count) => sum + count, 0) })
            yield* Effect.promise(() => page.close())
          }
          yield* fs.writeFileString(gate, '')

          for (const { at, opened, alone, finished, under } of measured) {
            assert.isTrue(under, `the running subagents stand under their parent (${at})`)
            const line = at === 'phone' ? 44 : 32
            assert.deepStrictEqual(
              opened.map(height => Math.round(height) <= line),
              opened.map(() => true),
              `each running subagent is one ${line} px line (${at}: ${opened.join(', ')})`,
            )
            assert.strictEqual(finished, 0, `a running subagent draws no line for its finished ones (${at})`)
            assert.strictEqual(alone, 0, `a folded parent's running subagents are not rows of their own (${at})`)
          }
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Justified: one dev process and Chromium, a dozen calls, four agents at work, the list opened at 1280 and 390 px.
      180_000,
    )
  })
})
