import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect } from 'effect'
import { openSession, platform } from '@notrecode/web-testing'

/**
 * QA rerun 2026-12-12 N7: the 390 px model chip read `gpt-6.3… · Low`, the model cut while the effort stayed whole. On a
 * phone the model's name keeps the chip's room; the effort stays in the chip's tip and the picker.
 */
const meta = (page: Page, name: string) =>
  Effect.map(
    Effect.promise(() => page.locator(`meta[name="${name}"]`).getAttribute('content')),
    value => value ?? '',
  )

describe('web: the phone model chip', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'gives the model name the room before the effort suffix',
      () =>
        Effect.gen(function* () {
          const { open, pageErrors } = yield* openSession('[]')
          const page = yield* open({ name: 'phone', width: 390, height: 844, touch: true })
          const server = yield* meta(page, 'notrecode-server')
          const token = yield* meta(page, 'notrecode-token')
          yield* Effect.promise(async () => {
            const response = await fetch(`${server}/invoke/config.set`, {
              method: 'POST',
              headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
              body: JSON.stringify({ key: 'agent-loop.modelRoute', value: { model: 'scripted/default', account: null, effort: 'low' }, scope: 'installation' }),
            })
            if (response.status !== 200) throw new Error(`config.set answered ${response.status}: ${await response.text()}`)
            await page.reload()
          })
          yield* Effect.promise(() =>
            page.waitForFunction(() => document.querySelector('#model-chip')?.getAttribute('data-tip')?.includes('Low') === true, null, { timeout: 30_000 }),
          )
          const chip = yield* Effect.promise(() =>
            page.evaluate(() => {
              const label = document.querySelector('#model-chip [data-part="chip-label"]')
              if (!(label instanceof HTMLElement)) return null
              label.textContent = 'gpt-6.3-astra'
              const effort = [...document.querySelectorAll('#model-chip span')].find(span => span.textContent?.startsWith('·'))
              return {
                labelCut: label.scrollWidth > label.clientWidth + 1,
                effortShown: effort instanceof HTMLElement && effort.getBoundingClientRect().width > 0,
                tip: document.querySelector('#model-chip')?.getAttribute('data-tip') ?? '',
              }
            }),
          )
          assert.isNotNull(chip, 'the chip draws its label')
          if (chip === null) return
          assert.isFalse(chip.labelCut && chip.effortShown, 'the model is not cut while the effort stays whole')
          assert.include(chip.tip, 'Low', 'the tip still names the effort')
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // One dev process, one page and a reload.
      90_000,
    )
  })
})
