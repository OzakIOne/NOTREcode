import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { fill, openSession, platform, press, seeText } from '@notrecode/web-testing'

/**
 * An agent's reply reads like DSH's (dshfiles `AssistantMarkdown.module.css` and `ui-styles/src/transcript.css`, measured
 * in apps/web/DESIGN.md): bold lead-ins at 600, not the browser's 700; headings 24 px under the
 * block above and 8 px over their own; list items 4 px apart with muted markers; inline code at 0.9 em with a 3 px
 * radius that wraps as one chip; links in the accent at 500 with no underline until hovered.
 */

const reply = [
  'Done. The upload now retries through the queue.',
  '',
  '**Change:** `src/upload.ts` pushes each attempt onto `queue`.',
  '',
  '### Verified',
  '',
  '- `pnpm exec vitest run src/upload.test.ts` → 4 passed',
  '- See [the retry docs](https://example.com/retry).',
].join('\n')

const script = JSON.stringify([{ text: [reply] }])

describe('web: chat reply typography', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'draws bold, headings, lists, inline code and links at DSH’s measures',
      () =>
        Effect.gen(function* () {
          const { open } = yield* openSession(script)
          const page = yield* open({ name: 'desktop', width: 1280, height: 800 })
          yield* fill(page, '#message-draft', 'Make the upload survive a dropped connection')
          yield* press(page, '#message-draft', 'Enter')
          yield* seeText(page, '[data-thread-panel]', 'See the retry docs')
          const measured = yield* Effect.promise(() =>
            page.evaluate(() => {
              const first = [...document.querySelectorAll('[data-thread-panel] p')].find(node => node.textContent?.startsWith('Done. The upload'))
              const prose = first?.parentElement
              if (prose === null || prose === undefined) return null
              const style = (selector: string) => {
                const node = prose.querySelector(selector)
                return node === null ? null : getComputedStyle(node)
              }
              const heading = [...prose.children].find(node => node.textContent === 'Verified')
              const list = prose.querySelector('ul')
              const items = prose.querySelectorAll('li')
              const top = (node: Element | null | undefined) => node?.getBoundingClientRect().top ?? 0
              const bottom = (node: Element | null | undefined) => node?.getBoundingClientRect().bottom ?? 0
              const code = style('p code')
              // An inline path is drawn as an `<a data-path-open>` too, so measure the written link by its address.
              const link = style('a[href="https://example.com/retry"]')
              return {
                strong: style('strong')?.fontWeight,
                aboveHeading: Math.round(top(heading) - bottom(heading?.previousElementSibling)),
                belowHeading: Math.round(top(list) - bottom(heading)),
                betweenItems: Math.round(top(items[1]) - bottom(items[0])),
                marker: getComputedStyle(items[0] ?? prose, '::marker').color === style('li')?.color ? 'same as text' : 'muted',
                codeSize: Number.parseFloat(code?.fontSize ?? '0') / Number.parseFloat(getComputedStyle(first ?? prose).fontSize),
                codeRadius: code?.borderTopLeftRadius,
                codeBreak: code?.getPropertyValue('box-decoration-break') || code?.getPropertyValue('-webkit-box-decoration-break'),
                linkWeight: link?.fontWeight,
                linkUnderline: link?.textDecorationLine,
              }
            }),
          )
          assert.deepStrictEqual(measured, {
            strong: '600',
            aboveHeading: 24,
            belowHeading: 8,
            betweenItems: 4,
            marker: 'muted',
            codeSize: 0.9,
            codeRadius: '3px',
            codeBreak: 'clone',
            linkWeight: '500',
            linkUnderline: 'none',
          })
        }).pipe(Effect.scoped),
      120_000,
    )
  })
})
