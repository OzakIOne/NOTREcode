import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect, FileSystem, Path } from 'effect'
import { fill, openSession, platform, press, seeAttached, seeText, type Viewport } from '@notrecode/web-plugin/testing'
import { tappableHeight } from '@notrecode/web-testing/targets'

/**
 * The timeline's process list as dense as DSH's transcript (owner round 52): "›_ Bash · Check stuck process 2s", one
 * 24 px line per Thought, tool or group row, 2 px apart (a 26 px pitch) at 1280 and on a phone, whose 44 px touch
 * target comes from the hit area, not the drawn height. A scripted turn thinks before each of four
 * real shell commands and one more turn thinks once and runs one: the first is one group with its thoughts
 * inside, straight under the fold (a turn's only group has no second header to open), the second a Thought row and a
 * one-line tool row with its duration.
 *
 * Screenshots under `apps/web/artifacts/r52-timeline/` with `NOTRECODE_SCREENSHOTS=1`.
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 900 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

const commands = ['git status --short', 'ls src', 'rg -n TODO src', 'cat package.json']
const thoughts = ['Check what changed first.', 'List the sources.', 'Look for leftover TODOs.', 'Read the scripts.']

const script = JSON.stringify(
  viewports.flatMap(viewport => [
    ...commands.map((command, index) => ({
      match: `Check the repo on ${viewport.name}`,
      reasoning: [thoughts[index] ?? ''],
      toolCalls: [{ id: `${viewport.name}-${index}`, name: 'shell_run', params: { command: `echo ${command}` } }],
    })),
    { match: `Check the repo on ${viewport.name}`, text: ['Ran the checks. Everything is in place.'] },
    {
      match: `Check the repo on ${viewport.name}`,
      reasoning: ['Only the lockfile is left.'],
      toolCalls: [{ id: `${viewport.name}-x`, name: 'shell_run', params: { command: 'echo lockfile' } }],
    },
    { match: `Check the repo on ${viewport.name}`, text: ['The lockfile is fine.'] },
  ]),
)

/**
 * The process lines in document order: their drawn height, their pitch and their hit area. Not sorted by position: an
 * open turn's sticky header stuck at the top would sit between rows it scrolled past.
 */
const processLines = (page: Page) =>
  Effect.promise(async () => {
    const measured = await page.evaluate(() => {
      const selector = [
        '#messages [data-part="fold"]',
        '#messages [data-part="tool-head"]',
        '#messages [data-part="thought"] > button',
        '#messages [data-part="calls-head"]',
        '#messages [data-part="call-line"]',
        '#messages [data-part="call-thought"]',
      ].join(', ')
      return [...document.querySelectorAll<HTMLElement>(selector)]
        .filter(element => element.getClientRects().length > 0)
        .map(element => {
          const box = element.getBoundingClientRect()
          const after = getComputedStyle(element, '::after')
          return { part: element.dataset.part ?? '', top: box.top, height: box.height, after: { content: after.content, top: after.top, bottom: after.bottom } }
        })
    })
    return measured.map(line => ({ ...line, hit: tappableHeight(line.height, line.after) }))
  })

const pitches = (lines: ReadonlyArray<{ readonly top: number }>) => lines.slice(1).map((line, index) => Math.round(line.top - (lines[index]?.top ?? 0)))

const clickOn = (page: Page, selector: string) => Effect.promise(() => page.locator(selector).first().click())

describe('web: the process list is as dense as DSH’s transcript', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'Thought, tool and group rows are 24 px lines on a 26 px pitch, with 44 px hit areas on a phone, and thoughts collapse into the group of their four commands',
      () =>
        Effect.gen(function* () {
          const path = yield* Path.Path
          const project = path.resolve(import.meta.dirname, '..')
          const fs = yield* FileSystem.FileSystem
          yield* fs.makeDirectory(path.join(path.resolve(import.meta.dirname, '..', 'artifacts'), 'r52-timeline'), { recursive: true })
          const { open, paths, pageErrors, invoke } = yield* openSession(script, {
            devArgs: ['--project', project],
            artifacts: new URL('../artifacts', import.meta.url).pathname,
          })
          yield* invoke('config.set', { key: 'agent-loop.agents', value: [{ id: 'default', tools: ['shell.run'] }] })
          yield* invoke('config.set', { key: 'approvals.mode', value: 'full-access' })
          // The numbers the change description quotes, read from the run rather than written by hand.
          const measured: Record<
            string,
            { readonly heights: ReadonlyArray<number>; readonly hits: ReadonlyArray<number>; readonly pitches: ReadonlyArray<number> }
          > = {}
          for (const viewport of viewports) {
            const page = yield* open(viewport)
            const shoot = (when: string) => paths.shoot(page, `r52-timeline/density-${when}-${viewport.width}.png`)
            const pitchCap = 26

            yield* fill(page, '#message-draft', `Check the repo on ${viewport.name}`)
            yield* press(page, '#message-draft', 'Enter')
            yield* seeText(page, '#messages', 'Everything is in place.')
            yield* seeAttached(page, '#run-state[data-state="completed"]')
            yield* fill(page, '#message-draft', `One more on ${viewport.name}`)
            yield* press(page, '#message-draft', 'Enter')
            yield* seeText(page, '#messages', 'The lockfile is fine.')
            yield* seeAttached(page, '#run-state[data-state="completed"]')
            // Both turns' folds open, each pressed and seen open before the next.
            for (const index of [0, 1]) {
              const fold = page.locator('[data-part="fold"]').nth(index)
              yield* Effect.promise(() => fold.click())
              yield* Effect.promise(() => page.locator('[data-part="fold"][aria-expanded="true"]').nth(index).waitFor({ timeout: 15_000 }))
            }
            if (viewport.touch !== true) yield* Effect.promise(() => page.mouse.move(1200, 880))
            // Measured before anything is asserted, so the same run reads main's numbers too.
            const closed = yield* processLines(page)
            yield* shoot('closed')
            const groups = yield* Effect.promise(() => page.locator('[data-part="calls-head"]').count())
            if (groups > 0) yield* clickOn(page, '[data-part="calls-head"]')
            if (groups > 0) yield* Effect.promise(() => page.locator('[data-part="call-line"]').nth(3).waitFor())
            const opened = yield* processLines(page)
            yield* shoot('open')
            const steps = [...pitches(closed), ...pitches(opened)].filter(step => step > 0 && step < 60)
            const all = [...closed, ...opened]
            measured[viewport.name] = {
              heights: [...new Set(all.map(line => Math.round(line.height)))],
              hits: [...new Set(all.map(line => Math.round(line.hit)))],
              pitches: [...new Set(steps)].sort((left, right) => left - right),
            }
            // Kept beside the screenshots, refreshed with them: a plain run rewrites no committed file.
            if (globalThis.process?.env.NOTRECODE_SCREENSHOTS === '1')
              yield* fs.writeFileString(
                path.join(path.resolve(import.meta.dirname, '..', 'artifacts'), 'r52-timeline', 'density-measured.json'),
                `${JSON.stringify(measured, null, 2)}\n`,
              )

            // The first turn: its four thoughts collapsed into the run of its four calls, one group under the fold.
            // It is all the fold holds, so its lines stand straight under it: no second header to open (owner 2026-12-16).
            yield* seeAttached(page, '[data-part="calls"][data-calls="4"][data-sole="true"]')
            assert.strictEqual(groups, 0, 'a turn’s only group draws no header of its own')
            assert.strictEqual(
              // An open turn's rows sit in its fold group, not directly under #messages; a grouped thought is a call-thought.
              yield* Effect.promise(() => page.locator('#messages [data-part="thought"]').count()),
              1,
              'only the lone call’s thought keeps a row',
            )
            // Open, the group is one line per thought and per command, in the order they came, on the same pitch.
            const lines = yield* Effect.promise(() =>
              page.locator('[data-part="calls-body"] [data-part="call-text"], [data-part="calls-body"] [data-part="call-thought-text"]').allInnerTexts(),
            )
            assert.deepStrictEqual(
              lines,
              commands.flatMap((command, index) => [thoughts[index], `echo ${command}`]),
            )
            for (const line of all) {
              assert.isAtMost(Math.round(line.height), 24, `${line.part} draws a compact line (${line.height}px)`)
              if (viewport.touch === true) assert.isAtLeast(Math.round(line.hit), 44, `${line.part} keeps a 44 px hit area (${line.hit}px)`)
            }
            for (const step of steps) assert.isAtMost(step, pitchCap, `consecutive process rows sit ${step}px apart`)
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Boots the dev server and Chromium, then per viewport two scripted turns of real shell calls.
      240_000,
    )
  })
})
