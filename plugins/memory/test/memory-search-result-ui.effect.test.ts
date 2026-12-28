// @vitest-environment happy-dom
import { HtmlLocator, HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { LoadNotes, LoadProposals, MemoryMessage, MemoryNoDeps, memoryUrl, Search } from '../src/ui/memory.ts'

const at = (search: string) => globalThis.history.replaceState(null, '', search === '' ? '/' : `/${search}`)

describe('Memory search answers follow the query asked', () => {
  it.effect('typing after an empty answer never says "No note matches" the new words', () =>
    Effect.gen(function* () {
      at('')
      const scene = yield* HtmlScene.make(MemoryNoDeps, {}).pipe(Effect.map(s => s.resolve(memoryUrl.reading, memoryUrl.defaults)))
      scene
        .resolve(LoadNotes, MemoryMessage.Loaded({ notes: [] }))
        .resolve(LoadProposals, MemoryMessage.LoadedProposals({ proposals: [] }))
        .type(Locator.attr('id', 'memory-search'), 'alpha')
        .resolve(memoryUrl.writing, undefined)
        .click(HtmlLocator.role('button', { name: 'Search' }))
        .resolve(Search, MemoryMessage.Searched({ query: 'alpha', hits: [] }))
        .type(Locator.attr('id', 'memory-search'), 'beta')
        .resolve(memoryUrl.writing, undefined)
        .expect(Locator.text('No note matches beta.'))
        .toBeAbsent()
    }),
  )

  it.effect('a blank Back drops the answer it no longer waits for', () =>
    Effect.gen(function* () {
      at('')
      const note = {
        id: 'n1',
        scope: 'project' as const,
        kind: 'project' as const,
        text: 'A stored note',
        tags: [],
        project: '/work',
        thread: null,
        redactions: 0,
        createdAt: 1,
      }
      const scene = yield* HtmlScene.make(MemoryNoDeps, {}).pipe(Effect.map(s => s.resolve(memoryUrl.reading, memoryUrl.defaults)))
      scene
        .resolve(LoadNotes, MemoryMessage.Loaded({ notes: [note] }))
        .resolve(LoadProposals, MemoryMessage.LoadedProposals({ proposals: [] }))
        .type(Locator.attr('id', 'memory-search'), 'alpha')
        .resolve(memoryUrl.writing, undefined)
        .click(HtmlLocator.role('button', { name: 'Search' }))
        .keepPending(Search)
      at('')
      scene
        .subscription('memoryUrl', MemoryMessage.ReadUrl({ kind: '', q: '', view: 'notes' }))
        .resolve(Search, MemoryMessage.Searched({ query: 'alpha', hits: [{ note, score: 1 }] }))
        .expect(Locator.attr('data-search-list'))
        .toBeAbsent()
        .expect(Locator.attr('data-note-list'))
        .toExist()
    }),
  )
})
