import { Html, HtmlServer } from '@effect/ui/html'
import { assert, describe, it } from '@effect/vitest'
import { Effect, Schema } from 'effect'
import type { ProviderModels } from '../src/panel-contracts.ts'
import { type ProviderRowInput, ProviderModelsRow } from '../src/ui/provider-models-row.ts'

/**
 * The Allowed models row on the Accounts page (step 4 of `plans/work/provider-models.md`): a person reads, under a
 * provider's group, which models it allows, that every account of it follows the list — the ones added later too —
 * where the list bites, and that a turn naming no model is refused while a list is set. One Change opens the checklist
 * that writes through `accounts.models.allow`. Rendered, because the words are the whole feature.
 */

const model = (id: string, allowed: boolean, offered = true): ProviderModels['models'][number] => ({ id, allowed, offered, aliasOf: null })

/** One provider as `accounts.models.allowed` answers it, before a case changes a field. */
const provider = (over: Partial<ProviderModels> = {}): ProviderModels => {
  const models = [model('claude-opus-5-6', true), model('claude-haiku-5-5', true), model('claude-sonnet-5-7', false)]
  return {
    kind: 'claude',
    accounts: ['claude-work'],
    list: ['claude-opus-5-6', 'claude-haiku-5-5'],
    models,
    counts: { allowed: 2, offered: 3, notAllowed: 1, accounts: 1 },
    enforcedBy: 'claude-profile',
    outOfSync: 0,
    leftInPlace: { accounts: [], keys: [] },
    note: null,
    ...over,
  }
}

const render = (input: Partial<ProviderRowInput<null>>) =>
  HtmlServer.renderToHtml(
    Html.component({ name: 'ProviderModelsRowProbe', model: Schema.Null, message: Schema.Null }).make({
      init: () => null,
      update: $ => $.model,
      view: h =>
        ProviderModelsRow.line(h, {
          kind: 'claude',
          provider: provider(),
          failed: '',
          editor: null,
          saving: false,
          onRead: () => null,
          onOpen: () => null,
          onClose: () => null,
          onMode: () => null,
          onTick: () => null,
          onFold: () => null,
          onSave: () => null,
          ...input,
        }),
    }),
    {},
  ).pipe(Effect.map(rendered => rendered.html))

describe('the Allowed models row reads at a glance', () => {
  it.effect('a list set: the ids, how many of how many, that every account follows it, and where it bites', () =>
    Effect.gen(function* () {
      const html = yield* render({})
      assert.include(html, 'Allowed models')
      assert.include(html, 'claude-opus-5-6, claude-haiku-5-5')
      assert.include(html, '2 of 3 models · every Claude account follows this list, and the ones added later · a turn that names no model runs one of these')
      assert.include(html, 'also in Claude Code')
      assert.include(html, 'data-provider-change="claude"', 'one way to change it')
      // The rule the page has to say, in the words a person gets: a turn that names no model, in the line itself.
      assert.include(html, 'a turn that names no model runs one of these')
    }),
  )

  it.effect('no list: every model, the ones the CLI ships later included, and no refusal to speak of', () =>
    Effect.gen(function* () {
      const html = yield* render({
        provider: provider({
          list: null,
          models: [model('claude-opus-5-6', true), model('claude-haiku-5-5', true), model('claude-sonnet-5-7', true)],
          counts: { allowed: 3, offered: 3, notAllowed: 0, accounts: 1 },
        }),
      })
      assert.include(html, 'every model, including the ones it ships later')
      assert.include(html, 'every Claude account may run them, and the ones added later')
      assert.notInclude(html, 'runs one of these', 'with no list there is nothing to point at')
      assert.notInclude(html, 'of 3 models', 'nothing to count when every model is allowed')
    }),
  )

  it.effect('a long list stays one line: three ids, then how many more there are', () =>
    Effect.gen(function* () {
      const ids = ['claude-opus-5-6', 'claude-haiku-5-5', 'claude-sonnet-5-7', 'claude-fable-5-2', 'claude-mini-5-1']
      const html = yield* render({
        provider: provider({
          list: ids,
          models: ids.map(id => model(id, true)),
          counts: { allowed: 5, offered: 5, notAllowed: 0, accounts: 1 },
        }),
      })
      assert.include(html, 'claude-opus-5-6, claude-haiku-5-5, claude-sonnet-5-7 and 2 more')
      assert.include(html, '5 of 5 models')
    }),
  )

  it.effect('a provider with no file of its own says the list bites here only, and a stale profile is counted', () =>
    Effect.gen(function* () {
      const html = yield* render({ provider: provider({ enforcedBy: 'app', outOfSync: 2 }) })
      assert.include(html, 'applies inside NOTREcode only', 'the clause follows a middot mid-line, so it reads as one sentence')
      assert.notInclude(html, 'also in Claude Code')
      assert.include(html, '2 accounts out of sync')
    }),
  )

  it.effect('a read that failed says so and offers Retry, and claims nothing about the models', () =>
    Effect.gen(function* () {
      const html = yield* render({ provider: null, failed: 'the config plugin answered nothing' })
      assert.include(html, 'Couldn’t read which models Claude allows.')
      assert.include(html, 'Retry')
      assert.notInclude(html, 'data-provider-words')
    }),
  )
})

describe('the opened checklist writes one list', () => {
  it.effect('only selected: one box per model, ticked as the list stands, and Save says how many', () =>
    Effect.gen(function* () {
      const html = yield* render({ editor: { mode: 'only', ids: ['claude-opus-5-6', 'claude-haiku-5-5'], expanded: false } })
      assert.include(html, 'Only selected')
      assert.include(html, 'Every model, including new ones')
      assert.include(html, 'data-provider-check="claude-opus-5-6"')
      assert.include(html, 'data-provider-check="claude-sonnet-5-7"')
      assert.include(html, '2 of 3 models allowed · a turn that names no model runs one of these')
      assert.include(html, 'data-provider-save="claude"')
      assert.notInclude(html, 'data-provider-save="claude" disabled', 'a list with a model is savable')
    }),
  )

  it.effect('no model ticked refuses to save, and says why instead of letting every turn be refused', () =>
    Effect.gen(function* () {
      const html = yield* render({ editor: { mode: 'only', ids: [], expanded: false } })
      assert.include(html, 'A list with no model would refuse every turn: tick one model, or turn this provider’s accounts off instead.')
      assert.match(html, /data-provider-save="claude"[^>]*disabled/u)
    }),
  )

  it.effect('every model: no checklist, the list taken away, and Save writes that', () =>
    Effect.gen(function* () {
      const html = yield* render({ editor: { mode: 'every', ids: [], expanded: false } })
      assert.include(html, 'Every model the Claude CLI offers, and the ones Claude ships later.')
      assert.notInclude(html, 'data-provider-checklist')
      assert.notInclude(html, 'data-provider-save="claude" disabled')
    }),
  )

  it.effect('a long checklist folds after five ids and says how many it keeps back', () =>
    Effect.gen(function* () {
      const ids = ['claude-opus-5-6', 'claude-haiku-5-5', 'claude-sonnet-5-7', 'claude-fable-5-2', 'claude-mini-5-1', 'claude-nano-4-9']
      const html = yield* render({
        provider: provider({ models: ids.map(id => model(id, true)), list: ids.slice(0, 2), counts: { allowed: 2, offered: 6, notAllowed: 4, accounts: 1 } }),
        editor: { mode: 'only', ids: ['claude-opus-5-6', 'claude-haiku-5-5'], expanded: false },
      })
      assert.include(html, 'data-provider-check="claude-mini-5-1"')
      assert.notInclude(html, 'data-provider-check="claude-nano-4-9"')
      assert.include(html, '▸ Show 1 more models')
      const opened = yield* render({
        provider: provider({ models: ids.map(id => model(id, true)), list: ids.slice(0, 2), counts: { allowed: 2, offered: 6, notAllowed: 4, accounts: 1 } }),
        editor: { mode: 'only', ids: ['claude-opus-5-6'], expanded: true },
      })
      assert.include(opened, 'data-provider-check="claude-nano-4-9"')
      assert.include(opened, '▾ Show fewer models')
    }),
  )

  it.effect('an id the CLI no longer offers is listed under its own caption, and an alias says what it names', () =>
    Effect.gen(function* () {
      const html = yield* render({
        provider: provider({
          models: [
            model('claude-opus-5-6', true),
            { id: 'opus', allowed: false, offered: true, aliasOf: 'claude-opus-5-6' },
            model('claude-old-4-1', false, false),
          ],
          list: ['claude-opus-5-6'],
          counts: { allowed: 1, offered: 2, notAllowed: 1, accounts: 1 },
        }),
        editor: { mode: 'only', ids: ['claude-opus-5-6'], expanded: true },
      })
      // An alias is a second name beside its model, never a box of its own: one tick covers both names.
      assert.include(html, 'also opus')
      assert.notInclude(html, 'data-provider-check="opus"', 'an alias gets no box of its own')
      assert.include(html, 'No longer offered by the Claude CLI')
      assert.include(html, 'no longer offered')
    }),
  )
})
