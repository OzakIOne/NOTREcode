import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect } from 'effect'
import { notreCli, openSession, platform, seeVisible, stubCli } from '@notrecode/web-testing'

const viewport = { name: 'desktop', width: 1280, height: 800 }

const walk = async (input: { readonly page: Page; readonly field: string; readonly list: string; readonly key: string }) => {
  const field = input.page.locator(input.field)
  const before = await field.getAttribute('aria-activedescendant')
  await field.press(input.key)
  await input.page.waitForFunction(
    ({ field, before }) => {
      const active = document.querySelector(field)?.getAttribute('aria-activedescendant')
      return active && active !== before
    },
    { field: input.field, before },
  )
  return input.page.evaluate(
    async ({ field, list }) => {
      await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
      const active = document.querySelector(field)?.getAttribute('aria-activedescendant') ?? ''
      const row = document.getElementById(active)?.getBoundingClientRect()
      const scroller = document.querySelector(list)
      if (row === undefined || !(scroller instanceof HTMLElement)) throw new Error('Missing active row or list')
      const top = scroller.getBoundingClientRect().top + scroller.clientTop
      return { active, visible: row.top >= top - 1 && row.bottom <= top + scroller.clientHeight + 1 }
    },
    { field: input.field, list: input.list },
  )
}

const hiddenDuringWalk = async (input: { readonly page: Page; readonly field: string; readonly list: string }) => {
  const hidden: Array<string> = []
  for (const key of ['ArrowDown', 'ArrowUp']) {
    for (let step = 0; step < 14; step += 1) {
      const row = await walk({ ...input, key })
      if (!row.visible) hidden.push(`${key}: ${row.active}`)
    }
  }
  return hidden
}

describe('web: keyboard list scrolling', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'keeps the active row visible in the command palette and model picker',
      () =>
        Effect.gen(function* () {
          const { open, home, paths } = yield* openSession(JSON.stringify([{ text: ['Done.'] }]))
          const models = Array.from({ length: 30 }, (_, index) => `model-${String(index).padStart(2, '0')}`)
          // The plain list is the one long enough to scroll before a query.
          yield* notreCli(home, ['config', 'set', 'web.searchOpensIn', '"palette"'])
          yield* notreCli(home, ['config', 'set', 'ai-accounts.enabled', 'true'])
          yield* notreCli(home, ['config', 'set', 'agent-runtimes.enabled', 'true'])
          // A stub as Copilot's configured binary: the picker lists only the CLIs this host has, and opening it runs none.
          yield* notreCli(home, ['config', 'set', 'ai-accounts.cli', JSON.stringify({ copilot: { binary: yield* stubCli('copilot'), models } })])
          yield* notreCli(home, ['ops', 'run', 'accounts.add', JSON.stringify({ id: 'copilot-1', kind: 'copilot' })])
          const page = yield* open(viewport)
          yield* seeVisible(page, '#model-chip', 20_000)
          yield* Effect.promise(() => page.keyboard.press(process.platform === 'darwin' ? 'Meta+k' : 'Control+k'))
          yield* seeVisible(page, '#palette-input', 20_000)
          const palette = yield* Effect.promise(() => hiddenDuringWalk({ page, field: '#palette-input', list: '#palette-list' }))
          yield* paths.shoot(page, 'keyboard-list-scroll-palette-desktop.png')
          yield* Effect.promise(() => page.keyboard.press('Escape'))
          yield* Effect.promise(() => page.locator('#model-chip').click())
          yield* Effect.promise(() => page.locator('#picker-list [data-value="choice:copilot:model-29"]').waitFor({ state: 'attached', timeout: 30_000 }))
          const picker = yield* Effect.promise(() => hiddenDuringWalk({ page, field: '#picker-search', list: '#picker-list' }))
          yield* paths.shoot(page, 'keyboard-list-scroll-model-picker-desktop.png')
          assert.deepStrictEqual({ palette, picker }, { palette: [], picker: [] })
        }).pipe(Effect.scoped),
      120_000,
    )
  })
})
