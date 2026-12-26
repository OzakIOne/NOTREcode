import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { describe, it } from '@effect/vitest'
import { IslandEvents } from '@notrecode/web-plugin'
import { Effect } from 'effect'
import { LoadModelCatalog, StartModelMessage, StartModelNoDeps } from '../src/ui/start-model.ts'

describe('Zen StartModel picker', () => {
  it.effect('lists CLI and API models with provider marks, searches Gemini 4 Neon, and emits the runnable id', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(StartModelNoDeps, undefined)
      s.expectExact(LoadModelCatalog.make({ readModels: false })).resolve(
        LoadModelCatalog,
        StartModelMessage.Loaded({
          models: [
            {
              id: 'antigravity/gemini-4-neon',
              name: 'gemini-4-neon',
              provider: 'antigravity',
              agentId: 'antigravity',
              group: 'Antigravity CLI',
              resolves: '',
              accountIds: ['antigravity-main'],
              listModels: false,
            },
            {
              id: 'openrouter/anthropic/claude-sonnet-4.5',
              name: 'anthropic/claude-sonnet-4.5',
              provider: 'openrouter',
              agentId: '',
              group: 'openrouter',
              resolves: '',
              accountIds: [],
              listModels: false,
            },
          ],
          accounts: [
            {
              id: 'antigravity-main',
              displayName: 'Antigravity CLI',
              kind: 'antigravity',
              plan: null,
              leftPercent: 26,
              exhausted: false,
            },
          ],
        }),
      )

      s.click(Locator.attr('id', 'zen-model-btn'))
        .expect(Locator.attr('id', 'zen-model-sheet'))
        .toExist()
        .expect(Locator.attr('data-zen-model-chip', 'antigravity/gemini-4-neon'))
        .toExist()
        .expect(Locator.inside(Locator.attr('data-zen-model-chip', 'antigravity/gemini-4-neon'), Locator.attr('data-maker', 'google')))
        .toExist()
        .expect(Locator.attr('data-zen-model-chip', 'openrouter/anthropic/claude-sonnet-4.5'))
        .toExist()

      s.type(Locator.attr('id', 'zen-model-search'), 'Neon')
        .expect(Locator.attr('data-zen-model-chip', 'antigravity/gemini-4-neon'))
        .toExist()
        .expect(Locator.attr('data-zen-model-chip', 'openrouter/anthropic/claude-sonnet-4.5'))
        .toBeAbsent()

      s.type(Locator.attr('id', 'zen-model-search'), 'gemini 4 neon').expect(Locator.attr('data-zen-model-chip', 'antigravity/gemini-4-neon')).toExist()

      s.click(Locator.attr('data-zen-model-chip', 'antigravity/gemini-4-neon'))
        .emitted(IslandEvents.Answered({ value: { _zen: 'model', model: 'antigravity/gemini-4-neon', account: '', effort: 'auto' } }))
        .expect(Locator.attr('id', 'zen-model-btn'))
        .toHaveText(/gemini-4-neon/u)

      s.click(Locator.attr('id', 'zen-model-close')).expect(Locator.attr('id', 'zen-model-sheet')).toBeAbsent()
    }),
  )

  it.effect('loads unread CLI models on demand when List models is pressed', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(StartModelNoDeps, undefined)
      s.expectExact(LoadModelCatalog.make({ readModels: false })).resolve(
        LoadModelCatalog,
        StartModelMessage.Loaded({
          models: [
            {
              id: 'list:antigravity',
              name: 'List models…',
              provider: 'antigravity',
              agentId: 'antigravity',
              group: 'Antigravity CLI',
              resolves: '',
              accountIds: [],
              listModels: true,
            },
          ],
          accounts: [],
        }),
      )

      s.click(Locator.attr('id', 'zen-model-btn'))
        .expect(Locator.attr('data-zen-list-models', 'antigravity'))
        .toExist()
        .click(Locator.attr('data-zen-list-models', 'antigravity'))
        .expectExact(LoadModelCatalog.make({ readModels: true }))
        .resolve(
          LoadModelCatalog,
          StartModelMessage.Loaded({
            models: [
              {
                id: 'antigravity/gemini-4-neon',
                name: 'gemini-4-neon',
                provider: 'antigravity',
                agentId: 'antigravity',
                group: 'Antigravity CLI',
                resolves: '',
                accountIds: [],
                listModels: false,
              },
            ],
            accounts: [],
          }),
        )
        .expect(Locator.attr('data-zen-model-chip', 'antigravity/gemini-4-neon'))
        .toExist()
    }),
  )
})
